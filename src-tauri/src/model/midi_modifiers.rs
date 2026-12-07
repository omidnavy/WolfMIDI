use super::midi_types::{MidiEvent, MidiMessageType};
use serde::{Deserialize, Serialize};

/// Ordered, profile-scoped MIDI preprocessing rule. Modifiers are applied to a
/// private event copy used by the translation engine; legacy audio bindings
/// continue to receive the original hardware event.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct MidiModifier {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub input_device_id: Option<String>,
    pub input_channel: Option<u8>,
    pub input_controller: Option<u8>,
    pub input_message_type: Option<MidiMessageType>,
    pub output_device_id: Option<String>,
    pub output_channel: Option<u8>,
    pub output_controller: Option<u8>,
    /// Inclusive note-number zone filter. Only applies to Note messages.
    pub note_zone_min: Option<u8>,
    pub note_zone_max: Option<u8>,
    /// Optional channel routing for a matching note zone.
    pub zone_output_channel: Option<u8>,
    /// Additional semitone offset applied only to notes inside the zone.
    pub zone_note_offset: i8,
    /// Semitones added to Note messages only.
    pub note_transpose: i8,
    /// Transform the event's velocity/continuous value in normalized 0..1 space.
    pub value_scale: f32,
    pub value_offset: f32,
    pub invert_value: bool,
    pub curve: ModifierCurve,
    /// Drop matching events from the translation pipeline after earlier modifiers.
    pub suppress_matching: bool,
}

impl Default for MidiModifier {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "New MIDI modifier".into(),
            enabled: true,
            input_device_id: None,
            input_channel: None,
            input_controller: None,
            input_message_type: None,
            output_device_id: None,
            output_channel: None,
            output_controller: None,
            note_zone_min: None,
            note_zone_max: None,
            zone_output_channel: None,
            zone_note_offset: 0,
            note_transpose: 0,
            value_scale: 1.0,
            value_offset: 0.0,
            invert_value: false,
            curve: ModifierCurve::Linear,
            suppress_matching: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ModifierCurve {
    #[default]
    Linear,
    Exponential,
    Logarithmic,
}

impl MidiModifier {
    pub fn validate(&self) -> Result<(), String> {
        let fail = |message: &str| Err(format!("MIDI modifier '{}': {}", self.name, message));
        if self.id.trim().is_empty() {
            return fail("ID cannot be empty.");
        }
        if self.name.trim().is_empty() {
            return fail("name cannot be empty.");
        }
        if self.input_channel.map(|v| v > 15).unwrap_or(false)
            || self.output_channel.map(|v| v > 15).unwrap_or(false)
        {
            return fail("MIDI channels must be 0–15.");
        }
        if self.input_controller.map(|v| v > 127).unwrap_or(false)
            || self.output_controller.map(|v| v > 127).unwrap_or(false)
        {
            return fail("MIDI controller/note numbers must be 0–127.");
        }
        if !self.value_scale.is_finite()
            || !(-16.0..=16.0).contains(&self.value_scale)
            || !self.value_offset.is_finite()
            || !(-16.0..=16.0).contains(&self.value_offset)
        {
            return fail("value scale and offset must be finite and within ±16.");
        }
        if self.zone_output_channel.map(|v| v > 15).unwrap_or(false) {
            return fail("zone output channel must be 0–15.");
        }
        if self.note_zone_min.map(|v| v > 127).unwrap_or(false)
            || self.note_zone_max.map(|v| v > 127).unwrap_or(false)
            || matches!((self.note_zone_min, self.note_zone_max), (Some(min), Some(max)) if min > max)
        {
            return fail("note zone must be an ordered range within 0–127.");
        }
        if !(-127..=127).contains(&self.zone_note_offset) {
            return fail("zone note offset must be within ±127 semitones.");
        }
        // `note_transpose` is i8, so its upper bound is already 127. Keep the
        // explicit range check for the unsupported -128 value without a
        // comparison that the compiler can prove is always false.
        if !(-127..=127).contains(&self.note_transpose) {
            return fail("note transpose must be within ±127 semitones.");
        }
        Ok(())
    }

    fn matches(&self, event: &MidiEvent) -> bool {
        let note_in_zone = event.msg_type != MidiMessageType::Note
            || (self
                .note_zone_min
                .map(|v| event.controller >= v)
                .unwrap_or(true)
                && self
                    .note_zone_max
                    .map(|v| event.controller <= v)
                    .unwrap_or(true));
        self.enabled
            && note_in_zone
            && self
                .input_device_id
                .as_ref()
                .map(|v| v == &event.device_id)
                .unwrap_or(true)
            && self
                .input_channel
                .map(|v| v == event.channel)
                .unwrap_or(true)
            && self
                .input_controller
                .map(|v| v == event.controller)
                .unwrap_or(true)
            && self
                .input_message_type
                .as_ref()
                .map(|v| v == &event.msg_type)
                .unwrap_or(true)
    }

    /// Returns false only when this enabled modifier matches and suppresses the event.
    pub fn apply(&self, event: &mut MidiEvent) -> bool {
        if !self.matches(event) {
            return true;
        }
        if self.suppress_matching {
            return false;
        }

        if let Some(device) = &self.output_device_id {
            event.device_id = device.clone();
        }
        if let Some(channel) = self.output_channel {
            event.channel = channel;
        }
        if let Some(controller) = self.output_controller {
            event.controller = controller;
        }
        if event.msg_type == MidiMessageType::Note {
            if let Some(channel) = self.zone_output_channel {
                event.channel = channel;
            }
            let offset = self.note_transpose.saturating_add(self.zone_note_offset);
            if offset != 0 {
                event.controller = (event.controller as i16 + offset as i16).clamp(0, 127) as u8;
            }
        }

        let max = if event.value_14.is_some() {
            16383.0
        } else {
            127.0
        };
        let raw = event.value_14.unwrap_or(event.value as u16) as f32;
        let mut normalized = (raw / max).clamp(0.0, 1.0);
        if self.invert_value {
            normalized = 1.0 - normalized;
        }
        normalized = match self.curve {
            ModifierCurve::Linear => normalized,
            ModifierCurve::Exponential => normalized * normalized,
            ModifierCurve::Logarithmic => (1.0 + 9.0 * normalized).ln() / 10.0_f32.ln(),
        };
        normalized = (normalized * self.value_scale + self.value_offset).clamp(0.0, 1.0);
        let mapped = (normalized * max).round().clamp(0.0, max) as u16;
        if event.value_14.is_some() {
            event.value_14 = Some(mapped);
            event.value = (mapped >> 7) as u8;
        } else {
            event.value = mapped as u8;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::field_reassign_with_default)]

    use super::*;
    fn event() -> MidiEvent {
        MidiEvent {
            device_id: "input".into(),
            channel: 0,
            controller: 60,
            value: 64,
            value_14: None,
            msg_type: MidiMessageType::Note,
        }
    }
    #[test]
    fn remaps_device_channel_and_transposes_note_without_losing_velocity() {
        let mut modifier = MidiModifier::default();
        modifier.id = "transpose".into();
        modifier.output_device_id = Some("virtual-out".into());
        modifier.output_channel = Some(2);
        modifier.note_transpose = 12;
        let mut input = event();
        assert!(modifier.apply(&mut input));
        assert_eq!(input.device_id, "virtual-out");
        assert_eq!(input.channel, 2);
        assert_eq!(input.controller, 72);
        assert_eq!(input.value, 64);
    }
    #[test]
    fn suppress_only_drops_matching_events() {
        let mut modifier = MidiModifier::default();
        modifier.id = "mute-cc7".into();
        modifier.input_message_type = Some(MidiMessageType::ControlChange);
        modifier.suppress_matching = true;
        let mut note = event();
        assert!(modifier.apply(&mut note));
        note.msg_type = MidiMessageType::ControlChange;
        assert!(!modifier.apply(&mut note));
    }
    #[test]
    fn note_zone_filters_routes_and_transposes_only_matching_notes() {
        let mut modifier = MidiModifier::default();
        modifier.id = "low-zone".into();
        modifier.note_zone_min = Some(36);
        modifier.note_zone_max = Some(60);
        modifier.zone_output_channel = Some(2);
        modifier.zone_note_offset = 12;
        let mut inside = event();
        inside.controller = 48;
        assert!(modifier.apply(&mut inside));
        assert_eq!(inside.channel, 2);
        assert_eq!(inside.controller, 60);
        let mut outside = event();
        outside.controller = 72;
        assert!(modifier.apply(&mut outside));
        assert_eq!(outside.channel, 0);
        assert_eq!(outside.controller, 72);
    }

    #[test]
    fn legacy_modifier_json_defaults_new_zone_fields() {
        let modifier: MidiModifier = serde_json::from_value(serde_json::json!({
            "id": "legacy", "name": "Legacy modifier", "enabled": true,
            "note_transpose": 0, "value_scale": 1.0, "value_offset": 0.0,
            "invert_value": false, "curve": "linear", "suppress_matching": false
        }))
        .expect("legacy modifier should deserialize");
        assert_eq!(modifier.note_zone_min, None);
        assert_eq!(modifier.note_zone_max, None);
        assert_eq!(modifier.zone_output_channel, None);
        assert_eq!(modifier.zone_note_offset, 0);
    }

    #[test]
    fn note_transpose_accepts_supported_bounds_and_rejects_i8_minimum() {
        let mut modifier = MidiModifier::default();
        modifier.id = "transpose-bounds".into();

        modifier.note_transpose = -127;
        assert!(modifier.validate().is_ok());

        modifier.note_transpose = 127;
        assert!(modifier.validate().is_ok());

        modifier.note_transpose = i8::MIN;
        assert!(modifier.validate().is_err());
    }

    #[test]
    fn fourteen_bit_mapping_preserves_full_resolution() {
        let mut modifier = MidiModifier::default();
        modifier.id = "invert".into();
        modifier.invert_value = true;
        let mut input = event();
        input.value_14 = Some(16383);
        assert!(modifier.apply(&mut input));
        assert_eq!(input.value_14, Some(0));
        assert_eq!(input.value, 0);
    }
}
