use crate::model::{
    AuxiliaryControl, Binding, BindingAction, MidiEvent, MidiMessageType, MidiMode,
};

#[derive(Debug, Clone, PartialEq)]
pub(super) struct FeedbackMessage {
    pub(super) logical_bytes: Vec<u8>,
    pub(super) logical_raw_midi_value: u16,
    pub(super) physical_bytes: Vec<u8>,
    pub(super) physical_messages: Vec<Vec<u8>>,
    pub(super) physical_channel: u8,
    pub(super) physical_controller: u8,
    pub(super) physical_msg_type: MidiMessageType,
    pub(super) physical_raw_midi_value: u16,
    pub(super) normalized_value: f32,
    pub(super) protocol: &'static str,
}

pub(super) struct BindingLightFeedbackSend {
    pub(super) device_id: String,
    pub(super) channel: u8,
    pub(super) controller: u8,
    pub(super) value: f32,
    pub(super) msg_type: MidiMessageType,
    pub(super) use_binding_protocol: bool,
}

fn primary_light_feedback_send(
    binding: &Binding,
    value: f32,
    use_binding_protocol: bool,
) -> BindingLightFeedbackSend {
    BindingLightFeedbackSend {
        device_id: binding.device_id.clone(),
        channel: binding.control.channel,
        controller: binding.control.controller,
        value,
        msg_type: binding.control.msg_type.clone(),
        use_binding_protocol,
    }
}

fn indicator_light_feedback_send(
    indicator: &AuxiliaryControl,
    value: f32,
) -> BindingLightFeedbackSend {
    BindingLightFeedbackSend {
        device_id: indicator.device_id.clone(),
        channel: indicator.channel,
        controller: indicator.controller,
        value,
        msg_type: indicator.msg_type.clone(),
        use_binding_protocol: false,
    }
}

fn light_feedback_send_matches_primary(send: &BindingLightFeedbackSend, binding: &Binding) -> bool {
    send.device_id == binding.device_id
        && send.channel == binding.control.channel
        && send.controller == binding.control.controller
        && send.msg_type == binding.control.msg_type
}

pub(super) fn binding_light_feedback_sends(
    binding: &Binding,
    value: f32,
) -> Vec<BindingLightFeedbackSend> {
    if !binding.feedback_enabled {
        return Vec::new();
    }
    let Some(indicator) = binding.indicator_feedback_control() else {
        return vec![primary_light_feedback_send(binding, value, true)];
    };
    let indicator_send = indicator_light_feedback_send(indicator, value);
    let should_suppress_primary = !light_feedback_send_matches_primary(&indicator_send, binding);
    let mut sends = vec![indicator_send];
    if should_suppress_primary {
        sends.push(primary_light_feedback_send(binding, 0.0, false));
    }
    sends
}

pub(super) fn binding_led_feedback_send(
    binding: &Binding,
    level: f32,
    output_name: &str,
) -> Option<BindingLightFeedbackSend> {
    if !binding.has_led_feedback() {
        return None;
    }
    if !binding.led_enabled {
        // Reuse the configured Note/CC output without applying the value curve.
        return binding_feedback_position_send(binding, level);
    }
    if let Some(control) = binding.led_feedback_control() {
        if control.msg_type == MidiMessageType::ChannelPressure {
            return Some(mackie_meter_send(
                binding,
                &control.device_id,
                control.controller,
                level,
            ));
        }
        return Some(indicator_light_feedback_send(control, level));
    }
    let control = automatic_led_control(binding, output_name)?;
    if control.msg_type == MidiMessageType::ChannelPressure {
        return Some(mackie_meter_send(
            binding,
            &binding.device_id,
            control.controller,
            level,
        ));
    }
    Some(primary_light_feedback_send(binding, level, true))
}

fn mackie_meter_send(
    binding: &Binding,
    device_id: &str,
    strip: u8,
    level: f32,
) -> BindingLightFeedbackSend {
    let level = crate::audio_feedback::clamp_level(level);
    let segment = if binding.feedback_mode == crate::model::FeedbackMode::AudioReactive {
        // MCU meter divisions are dB, not a 7-bit CC scale. Zero is off, 12 is
        // 0 dBFS; 14/15 are overload commands and must never be sent as levels.
        let db = 20.0 * level.log10();
        [
            -60.0, -50.0, -40.0, -30.0, -20.0, -14.0, -10.0, -8.0, -6.0, -4.0, -2.0, 0.0,
        ]
        .iter()
        .filter(|threshold| db >= **threshold)
        .count() as u8
    } else {
        (level * 12.0).round() as u8
    };
    // MCU packs the strip and segment into the pressure byte. Convert that byte
    // to the normal transport's 0–1 range so routing/reconnect stay shared.
    BindingLightFeedbackSend {
        device_id: device_id.to_owned(),
        channel: 0,
        controller: strip,
        value: ((strip << 4) | segment) as f32 / 127.0,
        msg_type: MidiMessageType::ChannelPressure,
        use_binding_protocol: false,
    }
}

pub(super) fn automatic_led_control(
    binding: &Binding,
    output_name: &str,
) -> Option<crate::model::MidiControl> {
    let name = output_name.to_ascii_uppercase();
    // Eight strip faders use Pitch Bend channels 0–7 in MC mode. Do not infer
    // meters for the master fader, unrelated hardware, or models without them.
    if name.contains("X-TOUCH")
        && !["MINI", "COMPACT", "ONE"]
            .iter()
            .any(|model| name.contains(model))
        && !binding.is_button_binding()
        && binding.control.msg_type == MidiMessageType::PitchBend
        && binding.control.channel < 8
    {
        return Some(crate::model::MidiControl {
            channel: 0,
            controller: binding.control.channel,
            msg_type: MidiMessageType::ChannelPressure,
        });
    }
    // Generic CC does not tell us that an associated LED exists.
    let ring = build_xtouch_mini_standard_feedback(binding, 0.0, output_name)
        .or_else(|| build_xtouch_mc_vpot_feedback(binding, 0.0, output_name))?;
    Some(crate::model::MidiControl {
        channel: ring.channel,
        controller: ring.controller,
        msg_type: ring.msg_type,
    })
}

pub(super) fn binding_feedback_position_send(
    binding: &Binding,
    physical_position: f32,
) -> Option<BindingLightFeedbackSend> {
    if !binding.feedback_enabled {
        return None;
    }
    if !binding.is_button_binding() {
        if let Some(output) = binding.custom_feedback_output_control() {
            return Some(indicator_light_feedback_send(output, physical_position));
        }
    }
    Some(primary_light_feedback_send(
        binding,
        physical_position,
        true,
    ))
}

#[derive(Debug, Clone, PartialEq)]
struct FeedbackBytes {
    bytes: Vec<u8>,
    messages: Vec<Vec<u8>>,
    channel: u8,
    controller: u8,
    msg_type: MidiMessageType,
    normalized_value: f32,
    raw_midi_value: u16,
}

pub(super) fn build_feedback_message(
    channel: u8,
    controller: u8,
    value: f32,
    msg_type: &MidiMessageType,
    binding: Option<&Binding>,
    output_device_name: &str,
) -> FeedbackMessage {
    let logical = build_direct_feedback_bytes(channel, controller, value, msg_type);
    if let Some(binding) = binding {
        if let Some(physical) =
            build_xtouch_mini_standard_feedback(binding, value, output_device_name)
        {
            return feedback_message(logical, physical, "xtouch_mini_standard_fan");
        }
        if let Some(physical) = build_xtouch_mc_vpot_feedback(binding, value, output_device_name) {
            return feedback_message(logical, physical, "xtouch_mc_vpot_fan");
        }
    }
    FeedbackMessage {
        logical_bytes: logical.bytes.clone(),
        logical_raw_midi_value: logical.raw_midi_value,
        physical_bytes: logical.bytes.clone(),
        physical_messages: logical.messages,
        physical_channel: logical.channel,
        physical_controller: logical.controller,
        physical_msg_type: logical.msg_type,
        physical_raw_midi_value: logical.raw_midi_value,
        normalized_value: logical.normalized_value,
        protocol: "direct",
    }
}

fn feedback_message(
    logical: FeedbackBytes,
    physical: FeedbackBytes,
    protocol: &'static str,
) -> FeedbackMessage {
    FeedbackMessage {
        logical_bytes: logical.bytes,
        logical_raw_midi_value: logical.raw_midi_value,
        physical_bytes: physical.bytes,
        physical_messages: physical.messages,
        physical_channel: physical.channel,
        physical_controller: physical.controller,
        physical_msg_type: physical.msg_type,
        physical_raw_midi_value: physical.raw_midi_value,
        normalized_value: logical.normalized_value,
        protocol,
    }
}

fn build_direct_feedback_bytes(
    channel: u8,
    controller: u8,
    value: f32,
    msg_type: &MidiMessageType,
) -> FeedbackBytes {
    let normalized_value = value.clamp(0.0, 1.0);
    let (bytes, physical_controller, raw_midi_value) = match msg_type {
        MidiMessageType::Note => {
            let raw = (normalized_value * 127.0).round() as u8;
            (
                vec![0x90 | (channel & 0x0F), controller, raw],
                controller,
                raw as u16,
            )
        }
        MidiMessageType::PitchBend => {
            let raw = (normalized_value * 16383.0).round() as u16;
            (
                vec![
                    0xE0 | (channel & 0x0F),
                    (raw & 0x7F) as u8,
                    ((raw >> 7) & 0x7F) as u8,
                ],
                0xE0,
                raw,
            )
        }
        MidiMessageType::ControlChange => {
            let raw = (normalized_value * 127.0).round() as u8;
            (
                vec![0xB0 | (channel & 0x0F), controller, raw],
                controller,
                raw as u16,
            )
        }
        MidiMessageType::ProgramChange => {
            let controller = controller & 0x7F;
            (
                vec![0xC0 | (channel & 0x0F), controller],
                controller,
                controller as u16,
            )
        }
        MidiMessageType::ChannelPressure => {
            let raw = (normalized_value * 127.0).round() as u8;
            (vec![0xD0 | (channel & 0x0F), raw], 0, raw as u16)
        }
    };
    FeedbackBytes {
        messages: vec![bytes.clone()],
        bytes,
        channel: channel & 0x0F,
        controller: physical_controller,
        msg_type: msg_type.clone(),
        normalized_value,
        raw_midi_value,
    }
}

fn build_xtouch_mini_standard_feedback(
    binding: &Binding,
    value: f32,
    output_device_name: &str,
) -> Option<FeedbackBytes> {
    if !output_device_name
        .to_ascii_uppercase()
        .contains("X-TOUCH MINI")
        || binding.action != BindingAction::Volume
        || binding.is_button_binding()
        || binding.control.msg_type != MidiMessageType::ControlChange
        || !(1..=8).contains(&binding.control.controller)
    {
        return None;
    }
    let normalized_value = value.clamp(0.0, 1.0);
    let channel = binding.control.channel & 0x0F;
    let status = 0xB0 | channel;
    let behavior_controller = binding.control.controller;
    let value_controller = behavior_controller + 8;
    let raw_midi_value = xtouch_mini_standard_ring_value(normalized_value);
    let value_message = vec![status, value_controller, raw_midi_value as u8];
    Some(FeedbackBytes {
        bytes: value_message.clone(),
        messages: vec![vec![status, behavior_controller, 2], value_message],
        channel,
        controller: value_controller,
        msg_type: MidiMessageType::ControlChange,
        normalized_value,
        raw_midi_value,
    })
}

fn build_xtouch_mc_vpot_feedback(
    binding: &Binding,
    value: f32,
    output_device_name: &str,
) -> Option<FeedbackBytes> {
    let normalized_name = output_device_name.to_ascii_uppercase();
    let is_xtouch = normalized_name.contains("X-TOUCH MINI")
        || normalized_name.contains("X-TOUCH-EXT")
        || normalized_name.contains("X-TOUCH EXTENDER");
    if !is_xtouch
        || binding.action != BindingAction::Volume
        || binding.mode != MidiMode::Relative
        || binding.control.msg_type != MidiMessageType::ControlChange
        || binding.control.channel != 0
        || !(16..=23).contains(&binding.control.controller)
    {
        return None;
    }
    let normalized_value = value.clamp(0.0, 1.0);
    let physical_controller = 48 + (binding.control.controller - 16);
    let raw_midi_value = xtouch_mc_vpot_fan_value(normalized_value);
    let bytes = vec![0xB0, physical_controller, raw_midi_value as u8];
    Some(FeedbackBytes {
        messages: vec![bytes.clone()],
        bytes,
        channel: 0,
        controller: physical_controller,
        msg_type: MidiMessageType::ControlChange,
        normalized_value,
        raw_midi_value,
    })
}

fn xtouch_mc_vpot_fan_value(normalized_value: f32) -> u16 {
    let value = normalized_value.clamp(0.0, 1.0);
    if value <= 0.0 {
        return 0;
    }
    0x20 | (value * 11.0).ceil().clamp(1.0, 11.0) as u16
}

fn xtouch_mini_standard_ring_value(normalized_value: f32) -> u16 {
    let value = normalized_value.clamp(0.0, 1.0);
    if value <= 0.0 {
        return 0;
    }
    (value * 13.0).ceil().clamp(1.0, 13.0) as u16
}

pub(super) fn send_feedback_messages<F, E>(
    messages: &[Vec<u8>],
    mut send: F,
) -> std::result::Result<(), E>
where
    F: FnMut(&[u8]) -> std::result::Result<(), E>,
{
    for message in messages {
        send(message)?;
    }
    Ok(())
}

/// Per-input-route state for standard MIDI 14-bit CC pairs (0–31 MSB,
/// 32–63 LSB). Legacy 7-bit events are still emitted for both controller
/// numbers; the MSB event additionally carries `value_14` once both halves
/// have been observed. An LSB update also refreshes the paired MSB event.
#[derive(Debug, Clone)]
pub(super) struct Cc14InputState {
    msb: [u8; 16 * 32],
    lsb: [u8; 16 * 32],
    seen_msb: [bool; 16 * 32],
    seen_lsb: [bool; 16 * 32],
}

impl Default for Cc14InputState {
    fn default() -> Self {
        Self {
            msb: [0; 16 * 32],
            lsb: [0; 16 * 32],
            seen_msb: [false; 16 * 32],
            seen_lsb: [false; 16 * 32],
        }
    }
}

impl Cc14InputState {
    pub(super) fn parse(&mut self, device_id: &str, message: &[u8]) -> Vec<MidiEvent> {
        let Some(mut event) = parse_midi_message(device_id, message) else { return Vec::new(); };
        if event.msg_type != MidiMessageType::ControlChange || event.controller > 63 {
            return vec![event];
        }
        let controller = event.controller;
        let base_controller = controller % 32;
        let index = event.channel as usize * 32 + base_controller as usize;
        if controller < 32 {
            self.msb[index] = event.value;
            self.seen_msb[index] = true;
            if self.seen_lsb[index] {
                event.value_14 = Some(((self.msb[index] as u16) << 7) | self.lsb[index] as u16);
            }
            vec![event]
        } else {
            self.lsb[index] = event.value;
            self.seen_lsb[index] = true;
            let mut events = Vec::with_capacity(2);
            if self.seen_msb[index] {
                events.push(MidiEvent {
                    device_id: device_id.to_owned(),
                    channel: event.channel,
                    controller: base_controller,
                    value: self.msb[index],
                    value_14: Some(
                        ((self.msb[index] as u16) << 7) | self.lsb[index] as u16,
                    ),
                    msg_type: MidiMessageType::ControlChange,
                });
            }
            // Preserve the original LSB controller event for existing bindings.
            events.push(event);
            events
        }
    }
}

pub(super) fn parse_midi_message(device_id: &str, message: &[u8]) -> Option<MidiEvent> {
    if message.is_empty() {
        return None;
    }
    let command = message[0] & 0xF0;
    let channel = message[0] & 0x0F;
    match command {
        0xB0 if message.len() >= 3 => Some(MidiEvent {
            device_id: device_id.to_string(),
            channel,
            controller: message[1],
            value: message[2],
            value_14: None,
            msg_type: MidiMessageType::ControlChange,
        }),
        0x90 | 0x80 if message.len() >= 3 => Some(MidiEvent {
            device_id: device_id.to_string(),
            channel,
            controller: message[1],
            value: if command == 0x80 { 0 } else { message[2] },
            value_14: None,
            msg_type: MidiMessageType::Note,
        }),
        0xC0 if message.len() >= 2 => Some(MidiEvent {
            device_id: device_id.to_string(),
            channel,
            controller: message[1],
            value: 127,
            value_14: None,
            msg_type: MidiMessageType::ProgramChange,
        }),
        // Channel Pressure (Aftertouch) is a two-byte channel message.
        0xD0 if message.len() >= 2 => Some(MidiEvent {
            device_id: device_id.to_string(),
            channel,
            controller: 0xD0,
            value: message[1],
            value_14: None,
            msg_type: MidiMessageType::ChannelPressure,
        }),
        0xE0 if message.len() >= 3 => {
            let value_14 = ((message[2] as u16) << 7) | message[1] as u16;
            Some(MidiEvent {
                device_id: device_id.to_string(),
                channel,
                controller: 0xE0,
                value: message[2],
                value_14: Some(value_14),
                msg_type: MidiMessageType::PitchBend,
            })
        }
        _ => None,
    }
}


#[cfg(test)]
mod midi_input_parser_tests {
    use super::parse_midi_message;
    use crate::model::MidiMessageType;

    #[test]
    fn parses_channel_pressure_as_a_two_byte_message() {
        let event = parse_midi_message("keyboard-in", &[0xD3, 91]).expect("channel pressure");
        assert_eq!(event.device_id, "keyboard-in");
        assert_eq!(event.channel, 3);
        assert_eq!(event.controller, 0xD0);
        assert_eq!(event.value, 91);
        assert_eq!(event.value_14, None);
        assert_eq!(event.msg_type, MidiMessageType::ChannelPressure);
    }

    #[test]
    fn rejects_truncated_channel_pressure_message() {
        assert!(parse_midi_message("keyboard-in", &[0xD3]).is_none());
    }

    #[test]
    fn combines_cc_msb_and_lsb_without_losing_legacy_events() {
        let mut state = super::Cc14InputState::default();
        // Before both halves are seen, the MSB remains a normal 7-bit event.
        let first = state.parse("fader", &[0xB2, 7, 64]);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].controller, 7);
        assert_eq!(first[0].value_14, None);

        // An LSB update emits a high-resolution refresh for CC 7 and also
        // preserves the original CC 39 event for legacy mappings.
        let second = state.parse("fader", &[0xB2, 39, 5]);
        assert_eq!(second.len(), 2);
        assert_eq!(second[0].controller, 7);
        assert_eq!(second[0].value, 64);
        assert_eq!(second[0].value_14, Some((64 << 7) | 5));
        assert_eq!(second[1].controller, 39);
        assert_eq!(second[1].value_14, None);

        // Later MSB changes carry the latest LSB value.
        let third = state.parse("fader", &[0xB2, 7, 65]);
        assert_eq!(third[0].value_14, Some((65 << 7) | 5));
    }

    #[test]
    fn cc14_state_is_isolated_by_channel_and_controller() {
        let mut state = super::Cc14InputState::default();
        state.parse("fader", &[0xB0, 1, 10]);
        let lsb = state.parse("fader", &[0xB1, 33, 20]);
        assert_eq!(lsb.len(), 1);
        assert_eq!(lsb[0].controller, 33);
        assert_eq!(lsb[0].value_14, None);
    }
}
