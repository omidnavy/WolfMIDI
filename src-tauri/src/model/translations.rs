use super::midi_types::{MidiEvent, MidiMessageType};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct MidiTranslationFolder {
    pub id: String,
    pub name: String,
    /// Folder-level activation is independent of each action's own enabled flag.
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub translation_ids: Vec<String>,
}

impl Default for MidiTranslationFolder {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            enabled: true,
            translation_ids: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct MidiTranslation {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub input: TranslationInput,
    pub scope: TranslationScope,
    pub action: TranslationAction,
    /// Optional inclusive input range. Values are normalized to 0..1 before mapping.
    pub input_min: u16,
    pub input_max: u16,
    pub output_min: f32,
    pub output_max: f32,
    pub curve: TranslationCurve,
    pub deadzone: f32,
    /// Optional raw-value filter. This is independent of the continuous value curve.
    #[serde(default)]
    pub value_match: MidiValueMatch,
    /// Stop later translations and the legacy audio binding path after this rule matches.
    #[serde(default)]
    pub consume_event: bool,
    /// Minimum time between executions of this translation, in milliseconds.
    /// Zero disables cooldown and preserves every matching event.
    #[serde(default)]
    pub cooldown_ms: u32,
}

impl Default for MidiTranslation {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "New translation".into(),
            enabled: true,
            input: TranslationInput::default(),
            scope: TranslationScope::Global,
            action: TranslationAction::default(),
            input_min: 0,
            input_max: 127,
            output_min: 0.0,
            output_max: 1.0,
            curve: TranslationCurve::Linear,
            deadzone: 0.0,
            value_match: MidiValueMatch::Any,
            consume_event: false,
            cooldown_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct TranslationInput {
    pub device_id: Option<String>,
    pub channel: Option<u8>,
    pub controller: Option<u8>,
    pub message_type: MidiMessageType,
    /// Optional direction filter for continuous controls.
    #[serde(default)]
    pub direction: MidiDirection,
}
impl Default for TranslationInput {
    fn default() -> Self {
        Self {
            device_id: None,
            channel: None,
            controller: None,
            message_type: MidiMessageType::ControlChange,
            direction: MidiDirection::Any,
        }
    }
}

/// Raw MIDI value filter applied before an action. Any preserves the full
/// continuous fader signal; the other variants are useful for discrete triggers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum MidiValueMatch {
    #[default]
    Any,
    Exact {
        value: u16,
    },
    /// Matches any one of the listed raw MIDI values. Consecutive repeated
    /// incoming MIDI events still count as separate matches.
    OneOf {
        values: Vec<u16>,
    },
    Range {
        min: u16,
        max: u16,
    },
    GreaterThan {
        value: u16,
    },
    LessThan {
        value: u16,
    },
}

impl MidiValueMatch {
    pub fn matches(&self, value: u16) -> bool {
        match self {
            Self::Any => true,
            Self::Exact { value: expected } => value == *expected,
            Self::OneOf { values } => values.contains(&value),
            Self::Range { min, max } => (*min..=*max).contains(&value),
            Self::GreaterThan { value: boundary } => value > *boundary,
            Self::LessThan { value: boundary } => value < *boundary,
        }
    }

    pub fn is_any(&self) -> bool {
        matches!(self, Self::Any)
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        match self {
            Self::Any => Ok(()),
            Self::Exact { value } | Self::GreaterThan { value } | Self::LessThan { value }
                if *value > 16383 =>
            {
                Err("raw MIDI value condition must be within 0–16383.")
            }
            Self::OneOf { values }
                if values.is_empty()
                    || values.len() > 256
                    || values.iter().any(|value| *value > 16383) =>
            {
                Err("raw MIDI value set must contain 1–256 values within 0–16383.")
            }
            Self::OneOf { values } => {
                let mut unique = std::collections::HashSet::with_capacity(values.len());
                if values.iter().any(|value| !unique.insert(*value)) {
                    Err("raw MIDI value set cannot contain duplicate values.")
                } else {
                    Ok(())
                }
            }
            Self::Range { min, max } if *min > 16383 || *max > 16383 || min > max => {
                Err("raw MIDI value range must be ordered within 0–16383.")
            }
            _ => Ok(()),
        }
    }
}

/// A profile-level input mute blocks the matching original hardware signal
/// from translations, regular bindings, and auxiliary controls.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct MidiInputMute {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub device_id: Option<String>,
    pub channel: Option<u8>,
    pub controller: Option<u8>,
    pub message_type: Option<MidiMessageType>,
}

impl Default for MidiInputMute {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "Muted MIDI input".into(),
            enabled: true,
            device_id: None,
            channel: None,
            controller: None,
            message_type: None,
        }
    }
}

impl MidiInputMute {
    pub fn matches_event(&self, event: &MidiEvent) -> bool {
        self.enabled
            && self
                .device_id
                .as_ref()
                .map(|id| id == &event.device_id)
                .unwrap_or(true)
            && self
                .channel
                .map(|channel| channel == event.channel)
                .unwrap_or(true)
            && self
                .controller
                .map(|controller| controller == event.controller)
                .unwrap_or(true)
            && self
                .message_type
                .as_ref()
                .map(|message_type| message_type == &event.msg_type)
                .unwrap_or(true)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.id.trim().is_empty() {
            return Err("MIDI input mute ID cannot be empty.".into());
        }
        if self.name.trim().is_empty() {
            return Err("MIDI input mute name cannot be empty.".into());
        }
        if self.channel.map(|channel| channel > 15).unwrap_or(false) {
            return Err(format!(
                "Muted input '{}': channel must be 0–15.",
                self.name
            ));
        }
        if self
            .controller
            .map(|controller| controller > 127)
            .unwrap_or(false)
        {
            return Err(format!(
                "Muted input '{}': controller/note must be 0–127.",
                self.name
            ));
        }
        if self
            .device_id
            .as_ref()
            .map(|id| id.len() > 256 || id.contains('\0'))
            .unwrap_or(false)
        {
            return Err(format!(
                "Muted input '{}': device ID is invalid.",
                self.name
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum MidiDirection {
    #[default]
    Any,
    Increase,
    Decrease,
    Change,
}

impl MidiDirection {
    /// Whether the current raw MIDI value is eligible given the previous value.
    /// The first event is accepted for Any/Change, but cannot be classified as
    /// an increase or decrease until a baseline has been observed.
    pub fn matches(self, previous: Option<u16>, current: u16) -> bool {
        match self {
            Self::Any => true,
            Self::Change => previous.map(|value| value != current).unwrap_or(true),
            Self::Increase => previous.map(|value| current > value).unwrap_or(false),
            Self::Decrease => previous.map(|value| current < value).unwrap_or(false),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TranslationScope {
    #[default]
    Global,
    Application {
        executable: String,
        condition: AppCondition,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum AppCondition {
    #[default]
    Focused,
    Running,
    NotRunning,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum TranslationCurve {
    #[default]
    Linear,
    Exponential,
    Logarithmic,
    SCurve,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TranslationAction {
    KeyChord {
        keys: Vec<String>,
        /// How the configured keyboard chord is emitted.
        #[serde(default)]
        stroke_type: KeyStrokeType,
        /// Only used when stroke_type is Hold.
        #[serde(default)]
        hold_mode: KeyHoldMode,
        /// Duration used by Hold + Duration, in milliseconds.
        #[serde(default = "default_key_hold_duration_ms")]
        hold_duration_ms: u32,
    },
    /// Holds a key chord while the normalized MIDI value remains above threshold.
    KeyHold {
        keys: Vec<String>,
        threshold: f32,
    },
    KeySequence {
        steps: Vec<KeySequenceStep>,
    },
    ValueKeyBands {
        bands: Vec<ValueKeyBand>,
    },
    MouseWheel {
        axis: MouseAxis,
        scale: f32,
    },
    MouseMove {
        /// Continuous follows fader deltas; Step nudges on every matching MIDI event;
        /// Trigger nudges once when an unfiltered input crosses its activation threshold.
        #[serde(default)]
        mode: MouseMoveMode,
        axis: MouseAxis,
        scale: f32,
        /// Used only by Trigger mode. Older profiles retain the 0.5 default.
        #[serde(default = "default_mouse_move_trigger_threshold")]
        threshold: f32,
    },
    /// Maps the normalized input directly to the virtual desktop X/Y coordinate.
    MousePosition {
        axis: MouseAxis,
    },
    /// Holds a mouse button while the normalized input is at/above threshold.
    MouseButton {
        button: MouseButton,
        threshold: f32,
    },
    /// Emits a press/release pair on the upward threshold crossing.
    MouseClick {
        button: MouseButton,
        threshold: f32,
    },
    OscFloat {
        host: String,
        port: u16,
        address: String,
    },
    MidiControlChange {
        device_id: String,
        channel: u8,
        controller: u8,
    },
    MidiPitchBend {
        device_id: String,
        channel: u8,
    },
    /// Sends a Program Change once when the normalized input crosses threshold upward.
    MidiProgramChange {
        device_id: String,
        channel: u8,
        program: u8,
        threshold: f32,
    },
    /// Sends a complete SysEx packet (including F0/F7) once on an upward threshold crossing.
    MidiSysEx {
        device_id: String,
        bytes: Vec<u8>,
        threshold: f32,
    },
    MidiNote {
        device_id: String,
        channel: u8,
        note: u8,
        threshold: f32,
    },
    Macro {
        binding_id: String,
        threshold: f32,
    },
    AutoHotkey {
        path: String,
    },
    /// Runs user-authored Rhai code inside Wolf with a restricted MIDI/keyboard/mouse API.
    Script {
        source: String,
    },
    /// Launch an explicitly configured executable/script and optionally append the normalized value.
    ScriptCommand {
        executable: String,
        arguments: Vec<String>,
        pass_value: bool,
        #[serde(default)]
        pass_raw_value: bool,
    },
}
impl Default for TranslationAction {
    fn default() -> Self {
        Self::KeyChord {
            keys: vec!["SPACE".into()],
            stroke_type: KeyStrokeType::Stroke,
            hold_mode: KeyHoldMode::Match,
            hold_duration_ms: default_key_hold_duration_ms(),
        }
    }
}

/// Keyboard output behavior matching CoyoteMIDI's stroke types.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum KeyStrokeType {
    /// Press and release the chord as a quick tap.
    #[default]
    Stroke,
    /// Press the chord and leave it down until another rule releases it.
    Down,
    /// Release the chord, including one pressed by another rule.
    Up,
    /// Keep the chord held according to the selected hold mode.
    Hold,
}

/// Release policy for KeyStrokeType::Hold.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum KeyHoldMode {
    /// Follow the incoming signal's active/inactive state.
    #[default]
    Match,
    /// Keep the chord down until this rule is triggered again.
    Toggle,
    /// Release automatically after hold_duration_ms.
    Duration,
}

const fn default_key_hold_duration_ms() -> u32 {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct KeySequenceStep {
    pub keys: Vec<String>,
    #[serde(default = "default_step_delay")]
    pub delay_ms: u16,
}
fn default_step_delay() -> u16 {
    0
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ValueKeyBand {
    pub min: f32,
    pub max: f32,
    pub keys: Vec<String>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MouseAxis {
    Vertical,
    Horizontal,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum MouseMoveMode {
    #[default]
    Continuous,
    Step,
    Trigger,
}

const fn default_mouse_move_trigger_threshold() -> f32 {
    0.5
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum MouseButton {
    Left,
    Right,
    Middle,
    X1,
    X2,
}

impl MidiTranslation {
    /// Validate user-authored translation configuration before it is persisted or activated.
    pub fn validate(&self) -> Result<(), String> {
        let fail = |message: &str| Err(format!("Translation '{}': {}", self.name, message));
        if self.id.trim().is_empty() {
            return fail("ID cannot be empty.");
        }
        if self.name.trim().is_empty() {
            return fail("name cannot be empty.");
        }
        if self.input.channel.map(|v| v > 15).unwrap_or(false) {
            return fail("MIDI input channel must be 0–15.");
        }
        if self.input.controller.map(|v| v > 127).unwrap_or(false) {
            return fail("MIDI input controller/note must be 0–127.");
        }
        if let Err(message) = self.value_match.validate() {
            return fail(message);
        }
        if self.cooldown_ms > 3_600_000 {
            return fail("cooldown must be between 0 and 3600 seconds.");
        }
        if self.input_min > 16383 || self.input_max > 16383 {
            return fail("input range must be 0–16383.");
        }
        if !self.output_min.is_finite()
            || !self.output_max.is_finite()
            || !(0.0..=1.0).contains(&self.output_min)
            || !(0.0..=1.0).contains(&self.output_max)
        {
            return fail("output range must contain finite values between 0 and 1.");
        }
        if !self.deadzone.is_finite() || !(0.0..=0.99).contains(&self.deadzone) {
            return fail("deadzone must be between 0 and 0.99.");
        }
        if let TranslationScope::Application { executable, .. } = &self.scope {
            if executable.trim().is_empty() {
                return fail("application scope needs an executable name.");
            }
        }
        let valid_threshold = |v: f32| v.is_finite() && (0.0..=1.0).contains(&v);
        let valid_keys =
            |keys: &[String]| !keys.is_empty() && keys.iter().all(|key| !key.trim().is_empty());
        match &self.action {
            TranslationAction::KeyChord {
                keys,
                stroke_type,
                hold_mode,
                hold_duration_ms,
            } => {
                if !valid_keys(keys) {
                    return fail("keyboard action needs at least one non-empty key.");
                }
                if *stroke_type == KeyStrokeType::Hold
                    && *hold_mode == KeyHoldMode::Duration
                    && (*hold_duration_ms == 0 || *hold_duration_ms > 3_600_000)
                {
                    return fail("keyboard hold duration must be between 0.001 and 3600 seconds.");
                }
            }
            TranslationAction::KeyHold { keys, .. } if !valid_keys(keys) => {
                return fail("keyboard action needs at least one non-empty key.")
            }
            TranslationAction::KeyHold { threshold, .. }
            | TranslationAction::MouseButton { threshold, .. }
            | TranslationAction::MouseClick { threshold, .. }
            | TranslationAction::MidiNote { threshold, .. }
            | TranslationAction::MidiProgramChange { threshold, .. }
            | TranslationAction::MidiSysEx { threshold, .. }
            | TranslationAction::Macro { threshold, .. }
                if !valid_threshold(*threshold) =>
            {
                return fail("action threshold must be between 0 and 1.")
            }
            TranslationAction::KeySequence { steps } => {
                if steps.is_empty()
                    || steps.len() > 128
                    || steps
                        .iter()
                        .any(|step| !valid_keys(&step.keys) || step.delay_ms > 5000)
                {
                    return fail("key sequence must contain 1–128 valid steps, each with a delay no greater than 5000 ms.");
                }
            }
            TranslationAction::ValueKeyBands { bands } => {
                if bands.is_empty()
                    || bands.len() > 128
                    || bands.iter().any(|band| {
                        !band.min.is_finite()
                            || !band.max.is_finite()
                            || band.min < 0.0
                            || band.max > 1.0
                            || band.min > band.max
                            || !valid_keys(&band.keys)
                    })
                {
                    return fail("value bands must contain 1–128 valid ranges within 0–1 and non-empty key lists.");
                }
            }
            TranslationAction::MouseMove {
                mode: MouseMoveMode::Step,
                ..
            } if self.value_match.is_any() => {
                return fail("step mouse movement requires a raw MIDI value condition such as exact, oneOf, or range.");
            }
            TranslationAction::MouseMove {
                mode: MouseMoveMode::Trigger,
                threshold,
                ..
            } if !valid_threshold(*threshold) => {
                return fail("mouse movement trigger threshold must be between 0 and 1.");
            }
            TranslationAction::MouseWheel { scale, .. }
            | TranslationAction::MouseMove { scale, .. }
                if !scale.is_finite() || scale.abs() > 100_000.0 =>
            {
                return fail("mouse scale must be finite and within ±100000.")
            }
            TranslationAction::OscFloat {
                host,
                port,
                address,
            } => {
                if host.trim().is_empty()
                    || *port == 0
                    || !address.starts_with('/')
                    || address.len() > 1024
                    || address.contains('\0')
                {
                    return fail("OSC output needs a host, non-zero port, and a valid slash-prefixed address.");
                }
            }
            TranslationAction::MidiControlChange {
                device_id,
                channel,
                controller,
            } => {
                if device_id.trim().is_empty() || *channel > 15 || *controller > 127 {
                    return fail(
                        "MIDI CC output needs a device, channel 0–15, and controller 0–127.",
                    );
                }
            }
            TranslationAction::MidiPitchBend { device_id, channel } => {
                if device_id.trim().is_empty() || *channel > 15 {
                    return fail("MIDI pitch-bend output needs a device and channel 0–15.");
                }
            }
            TranslationAction::MidiProgramChange {
                device_id,
                channel,
                program,
                ..
            } => {
                if device_id.trim().is_empty() || *channel > 15 || *program > 127 {
                    return fail(
                        "MIDI Program Change needs a device, channel 0–15, and program 0–127.",
                    );
                }
            }
            TranslationAction::MidiSysEx {
                device_id, bytes, ..
            } => {
                if device_id.trim().is_empty()
                    || bytes.len() < 2
                    || bytes.len() > 1024
                    || bytes.first() != Some(&0xF0)
                    || bytes.last() != Some(&0xF7)
                    || bytes[1..bytes.len() - 1].iter().any(|byte| *byte > 0x7F)
                {
                    return fail("MIDI SysEx needs a device and a 2–1024 byte packet framed by F0/F7 with 7-bit data bytes.");
                }
            }
            TranslationAction::MidiNote {
                device_id,
                channel,
                note,
                ..
            } => {
                if device_id.trim().is_empty() || *channel > 15 || *note > 127 {
                    return fail("MIDI note output needs a device, channel 0–15, and note 0–127.");
                }
            }
            TranslationAction::Macro { binding_id, .. } if binding_id.trim().is_empty() => {
                return fail("macro action needs a binding ID.")
            }
            TranslationAction::AutoHotkey { path } if path.trim().is_empty() => {
                return fail("AutoHotkey action needs a script path.")
            }
            TranslationAction::Script { source } => {
                if source.trim().is_empty() || source.len() > 16 * 1024 || source.contains('\0') {
                    return fail("embedded script must contain 1–16384 bytes of valid text.");
                }
                // Reject malformed Rhai before a profile is persisted or activated.
                // Runtime execution still applies its own operation and side-effect limits.
                crate::script_engine::validate_translation_script(source).map_err(|error| {
                    format!(
                        "Translation '{}': embedded script is invalid: {}",
                        self.name, error
                    )
                })?;
            }
            TranslationAction::ScriptCommand {
                executable,
                arguments,
                ..
            } => {
                if executable.trim().is_empty() {
                    return fail("script action needs an executable.");
                }
                if arguments.len() > 128 || arguments.iter().any(|arg| arg.len() > 8192) {
                    return fail("script arguments exceed the supported size limits.");
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub fn matches_event(&self, event: &MidiEvent) -> bool {
        self.enabled
            && self
                .input
                .device_id
                .as_ref()
                .map(|v| v == &event.device_id)
                .unwrap_or(true)
            && self
                .input
                .channel
                .map(|v| v == event.channel)
                .unwrap_or(true)
            && self
                .input
                .controller
                .map(|v| v == event.controller)
                .unwrap_or(true)
            && self.input.message_type == event.msg_type
    }
    pub fn normalized_value(&self, event: &MidiEvent) -> f32 {
        let raw = event
            .value_14
            .map(|v| v as f32)
            .unwrap_or(event.value as f32);
        let auto_14_bit = event.value_14.is_some() && self.input_max <= 127;
        let configured_min = if auto_14_bit {
            self.input_min as f32 * (16383.0 / 127.0)
        } else {
            self.input_min as f32
        };
        let configured_max = if auto_14_bit {
            self.input_max as f32 * (16383.0 / 127.0)
        } else {
            self.input_max as f32
        };
        let lo = configured_min.min(configured_max);
        let hi = configured_max.max(configured_min);
        if hi <= lo {
            return 0.0;
        }
        let x = ((raw - lo) / (hi - lo)).clamp(0.0, 1.0);
        if x <= self.deadzone.clamp(0.0, 0.99) {
            return 0.0;
        }
        let x = ((x - self.deadzone.clamp(0.0, 0.99)) / (1.0 - self.deadzone.clamp(0.0, 0.99)))
            .clamp(0.0, 1.0);
        let curved = match self.curve {
            TranslationCurve::Linear => x,
            TranslationCurve::Exponential => x * x,
            TranslationCurve::Logarithmic => (1.0 + 9.0 * x).ln() / 10.0_f32.ln(),
            TranslationCurve::SCurve => x * x * (3.0 - 2.0 * x),
        };
        (self.output_min + (self.output_max - self.output_min) * curved).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::field_reassign_with_default)]

    use super::*;
    fn event(value: u8) -> MidiEvent {
        MidiEvent {
            device_id: "dev".into(),
            channel: 0,
            controller: 7,
            value,
            value_14: None,
            msg_type: MidiMessageType::ControlChange,
        }
    }
    #[test]
    fn legacy_translation_folders_default_to_enabled_and_preserve_explicit_state() {
        let legacy: MidiTranslationFolder = serde_json::from_value(serde_json::json!({
            "id": "legacy-folder",
            "name": "Legacy"
        }))
        .expect("legacy folder should deserialize");
        assert!(legacy.enabled, "folders from older profiles stay enabled");

        let disabled: MidiTranslationFolder = serde_json::from_value(serde_json::json!({
            "id": "disabled-folder",
            "name": "Disabled",
            "enabled": false,
            "translation_ids": ["one", "two"]
        }))
        .expect("disabled folder should deserialize");
        assert!(!disabled.enabled);
        let encoded = serde_json::to_value(&disabled).expect("serialize folder state");
        let decoded: MidiTranslationFolder =
            serde_json::from_value(encoded).expect("round-trip folder state");
        assert_eq!(decoded, disabled);
    }

    #[test]
    fn legacy_translation_json_defaults_cooldown_to_disabled() {
        let mut json = serde_json::to_value(MidiTranslation::default())
            .expect("serialize default translation");
        json.as_object_mut()
            .expect("translation object")
            .remove("cooldown_ms");
        let decoded: MidiTranslation =
            serde_json::from_value(json).expect("deserialize legacy translation");
        assert_eq!(decoded.cooldown_ms, 0);
    }

    #[test]
    fn legacy_key_chord_defaults_to_stroke_and_round_trips_new_modes() {
        let legacy = serde_json::json!({"type":"keyChord", "keys":["ALT", "TAB"]});
        let decoded: TranslationAction =
            serde_json::from_value(legacy).expect("legacy key chord should load");
        assert_eq!(
            decoded,
            TranslationAction::KeyChord {
                keys: vec!["ALT".into(), "TAB".into()],
                stroke_type: KeyStrokeType::Stroke,
                hold_mode: KeyHoldMode::Match,
                hold_duration_ms: 100,
            }
        );

        let hold = TranslationAction::KeyChord {
            keys: vec!["ALT".into(), "TAB".into()],
            stroke_type: KeyStrokeType::Hold,
            hold_mode: KeyHoldMode::Toggle,
            hold_duration_ms: 100,
        };
        let encoded = serde_json::to_value(&hold).expect("serialize toggle hold");
        let decoded: TranslationAction =
            serde_json::from_value(encoded).expect("deserialize toggle hold");
        assert_eq!(decoded, hold);
    }

    #[test]
    fn duration_hold_requires_a_positive_duration_within_one_hour() {
        let mut translation = MidiTranslation::default();
        translation.id = "key-duration-hold".into();
        translation.action = TranslationAction::KeyChord {
            keys: vec!["CTRL".into(), "A".into()],
            stroke_type: KeyStrokeType::Hold,
            hold_mode: KeyHoldMode::Duration,
            hold_duration_ms: 1,
        };
        assert!(translation.validate().is_ok());
        if let TranslationAction::KeyChord {
            hold_duration_ms, ..
        } = &mut translation.action
        {
            *hold_duration_ms = 0;
        }
        assert!(translation.validate().is_err());
        if let TranslationAction::KeyChord {
            hold_duration_ms, ..
        } = &mut translation.action
        {
            *hold_duration_ms = 3_600_001;
        }
        assert!(translation.validate().is_err());
    }

    #[test]
    fn cooldown_validation_is_bounded_to_one_hour() {
        let mut translation = MidiTranslation::default();
        // Validation also requires a persisted rule ID; keep this fixture valid
        // so the assertions exercise only the cooldown boundary.
        translation.id = "cooldown-validation-test".into();
        translation.cooldown_ms = 3_600_000;
        assert!(
            translation.validate().is_ok(),
            "one-hour cooldown should be valid: {:?}",
            translation.validate()
        );
        translation.cooldown_ms = 3_600_001;
        assert!(translation.validate().is_err());
    }

    #[test]
    fn omitted_key_sequence_delay_defaults_to_instant() {
        let step: KeySequenceStep =
            serde_json::from_str(r#"{"keys":["LEFT"]}"#).expect("decode legacy key sequence step");
        assert_eq!(step.delay_ms, 0);
    }

    #[test]
    fn continuous_mapping_preserves_all_128_steps() {
        let t = MidiTranslation::default();
        let values: Vec<_> = (0..=127).map(|v| t.normalized_value(&event(v))).collect();
        assert_eq!(values.len(), 128);
        assert!((values[0]).abs() < 0.0001);
        assert!((values[127] - 1.0).abs() < 0.0001);
        assert!(values.windows(2).all(|w| w[1] > w[0]));
    }
    #[test]
    fn matcher_checks_message_and_controller() {
        // A missing controller filter is intentionally a wildcard, so configure
        // the controller explicitly when testing controller matching.
        let t = MidiTranslation {
            input: TranslationInput {
                controller: Some(7),
                ..TranslationInput::default()
            },
            ..MidiTranslation::default()
        };
        assert!(t.matches_event(&event(42)));

        let mut wrong_controller = event(42);
        wrong_controller.controller = 8;
        assert!(!t.matches_event(&wrong_controller));

        let mut wrong_message = event(42);
        wrong_message.msg_type = MidiMessageType::Note;
        assert!(!t.matches_event(&wrong_message));
    }
    #[test]
    fn fourteen_bit_values_keep_full_range() {
        let t = MidiTranslation::default();
        let mut low = event(0);
        low.value_14 = Some(0);
        let mut high = event(127);
        high.value_14 = Some(16383);
        assert!((t.normalized_value(&low)).abs() < 0.0001);
        assert!((t.normalized_value(&high) - 1.0).abs() < 0.0001);
    }
    #[test]
    fn deadzone_and_curves_are_bounded() {
        let mut t = MidiTranslation::default();
        t.deadzone = 0.1;
        assert_eq!(t.normalized_value(&event(0)), 0.0);
        t.curve = TranslationCurve::SCurve;
        let values: Vec<_> = (0..=127).map(|v| t.normalized_value(&event(v))).collect();
        assert!(values.iter().all(|v| (0.0..=1.0).contains(v)));
        assert!(values.windows(2).all(|w| w[1] >= w[0]));
    }
    #[test]
    fn held_key_action_round_trips_with_threshold() {
        let translation = MidiTranslation {
            id: "held-chord".into(),
            action: TranslationAction::KeyHold {
                keys: vec!["CTRL".into(), "SPACE".into()],
                threshold: 0.42,
            },
            ..MidiTranslation::default()
        };
        let json = serde_json::to_value(&translation).expect("serialize held key");
        let decoded: MidiTranslation = serde_json::from_value(json).expect("deserialize held key");
        assert_eq!(decoded, translation);
    }

    #[test]
    fn new_actions_and_app_scope_round_trip_as_profile_json() {
        let mut translation = MidiTranslation::default();
        translation.id = "round-trip".into();
        translation.scope = TranslationScope::Application {
            executable: "editor.exe".into(),
            condition: AppCondition::Running,
        };
        translation.action = TranslationAction::ScriptCommand {
            executable: "powershell.exe".into(),
            arguments: vec!["-File".into(), "script.ps1".into()],
            pass_value: true,
            pass_raw_value: true,
        };
        let json = serde_json::to_value(&translation).expect("serialize translation");
        let decoded: MidiTranslation =
            serde_json::from_value(json).expect("deserialize translation");
        assert_eq!(decoded, translation);
    }
    #[test]
    fn embedded_script_round_trips_and_validates_source_limits() {
        let mut translation = MidiTranslation::default();
        translation.id = "embedded-script".into();
        translation.action = TranslationAction::Script {
            source: "if value > 0.5 { key_tap(\"SPACE\"); }".into(),
        };
        assert!(translation.validate().is_ok());
        let json = serde_json::to_value(&translation).expect("serialize embedded script");
        let decoded: MidiTranslation =
            serde_json::from_value(json).expect("deserialize embedded script");
        assert_eq!(decoded, translation);

        translation.action = TranslationAction::Script { source: " ".into() };
        assert!(translation.validate().is_err());
        translation.action = TranslationAction::Script {
            source: "x".repeat(16 * 1024 + 1),
        };
        assert!(translation.validate().is_err());
    }

    #[test]
    fn translation_validation_rejects_invalid_embedded_script_syntax() {
        let mut translation = MidiTranslation::default();
        translation.id = "invalid-embedded-script".into();
        translation.name = "Invalid embedded script".into();
        translation.action = TranslationAction::Script {
            source: "if value > { key_tap(\"SPACE\"); }".into(),
        };
        let error = translation
            .validate()
            .expect_err("invalid Rhai must not be saved");
        assert!(error.contains("embedded script is invalid"), "{error}");
    }

    #[test]
    fn validation_rejects_invalid_threshold_and_accepts_valid_fader() {
        let mut translation = MidiTranslation::default();
        translation.id = "validated".into();
        assert!(translation.validate().is_ok());
        translation.action = TranslationAction::KeyHold {
            keys: vec!["CTRL".into()],
            threshold: f32::NAN,
        };
        assert!(translation.validate().is_err());
    }

    #[test]
    fn validation_rejects_empty_app_scope_and_invalid_midi_output() {
        let mut translation = MidiTranslation::default();
        translation.id = "invalid-app".into();
        translation.scope = TranslationScope::Application {
            executable: " ".into(),
            condition: AppCondition::Focused,
        };
        assert!(translation.validate().is_err());
        translation.scope = TranslationScope::Global;
        translation.action = TranslationAction::MidiControlChange {
            device_id: "".into(),
            channel: 0,
            controller: 1,
        };
        assert!(translation.validate().is_err());
    }

    #[test]
    fn program_change_and_sysex_actions_validate_and_round_trip() {
        let mut translation = MidiTranslation::default();
        translation.id = "program-change".into();
        translation.action = TranslationAction::MidiProgramChange {
            device_id: "midi:0".into(),
            channel: 2,
            program: 41,
            threshold: 0.5,
        };
        assert!(translation.validate().is_ok());
        let json = serde_json::to_value(&translation).expect("serialize Program Change");
        let decoded: MidiTranslation =
            serde_json::from_value(json).expect("deserialize Program Change");
        assert_eq!(decoded, translation);

        translation.action = TranslationAction::MidiSysEx {
            device_id: "midi:0".into(),
            bytes: vec![0xF0, 0x7D, 0x01, 0xF7],
            threshold: 0.5,
        };
        assert!(translation.validate().is_ok());
        if let TranslationAction::MidiSysEx { bytes, .. } = &mut translation.action {
            bytes[1] = 0x80;
        }
        assert!(translation.validate().is_err());
    }

    #[test]
    fn older_translation_json_defaults_direction_to_any() {
        let json = serde_json::json!({
            "id": "legacy", "name": "Legacy mapping", "enabled": true,
            "input": { "device_id": null, "channel": null, "controller": 7, "message_type": "ControlChange" },
            "scope": { "mode": "global" },
            "action": { "type": "keyChord", "keys": ["SPACE"] },
            "input_min": 0, "input_max": 127, "output_min": 0.0,
            "output_max": 1.0, "curve": "linear", "deadzone": 0.0
        });
        let decoded: MidiTranslation =
            serde_json::from_value(json).expect("legacy translation remains readable");
        assert_eq!(decoded.input.direction, MidiDirection::Any);
    }

    #[test]
    fn raw_value_conditions_match_exact_sets_ranges_and_boundaries() {
        assert!(MidiValueMatch::Any.matches(42));
        assert!(MidiValueMatch::Exact { value: 1 }.matches(1));
        assert!(!MidiValueMatch::Exact { value: 1 }.matches(2));
        let edge_values = MidiValueMatch::OneOf {
            values: vec![0, 1, 126, 127],
        };
        assert!(edge_values.matches(0));
        assert!(edge_values.matches(1));
        assert!(edge_values.matches(126));
        assert!(edge_values.matches(127));
        assert!(!edge_values.matches(2));
        assert!(!edge_values.matches(125));
        assert!(edge_values.validate().is_ok());
        assert!(MidiValueMatch::OneOf { values: vec![] }.validate().is_err());
        assert!(MidiValueMatch::OneOf { values: vec![1, 1] }
            .validate()
            .is_err());
        assert!(MidiValueMatch::Range { min: 10, max: 20 }.matches(10));
        assert!(MidiValueMatch::Range { min: 10, max: 20 }.matches(20));
        assert!(!MidiValueMatch::Range { min: 10, max: 20 }.matches(21));
        assert!(MidiValueMatch::GreaterThan { value: 126 }.matches(127));
        assert!(!MidiValueMatch::GreaterThan { value: 127 }.matches(127));
        assert!(MidiValueMatch::LessThan { value: 1 }.matches(0));
        assert!(!MidiValueMatch::LessThan { value: 1 }.matches(1));
        assert!(MidiValueMatch::Range {
            min: 128,
            max: 16383
        }
        .validate()
        .is_ok());
        assert!(MidiValueMatch::Range { min: 8, max: 7 }.validate().is_err());
        assert!(MidiValueMatch::Exact { value: 16384 }.validate().is_err());
    }

    #[test]
    fn multiple_exact_values_round_trip_with_repeated_trigger_semantics() {
        let mut translation = MidiTranslation::default();
        translation.id = "cc48-left-values".into();
        translation.input.message_type = MidiMessageType::ControlChange;
        translation.input.controller = Some(48);
        translation.input.direction = MidiDirection::Any;
        translation.value_match = MidiValueMatch::OneOf {
            values: vec![0, 1, 126, 127],
        };
        translation.action = TranslationAction::KeyChord {
            keys: vec!["LEFT".into()],
            stroke_type: KeyStrokeType::Stroke,
            hold_mode: KeyHoldMode::Match,
            hold_duration_ms: 100,
        };
        let serialized = serde_json::to_value(&translation).expect("serialize value-list rule");
        assert_eq!(serialized["value_match"]["mode"], "oneOf");
        assert_eq!(
            serialized["value_match"]["values"],
            serde_json::json!([0, 1, 126, 127])
        );
        let decoded: MidiTranslation =
            serde_json::from_value(serialized).expect("deserialize value-list rule");
        assert_eq!(decoded, translation);
    }

    #[test]
    fn exact_value_and_event_consumption_round_trip() {
        let mut translation = MidiTranslation::default();
        translation.id = "cc1-low-trigger".into();
        translation.value_match = MidiValueMatch::Exact { value: 1 };
        translation.consume_event = true;
        translation.action = TranslationAction::KeyChord {
            keys: vec!["LEFT".into()],
            stroke_type: KeyStrokeType::Stroke,
            hold_mode: KeyHoldMode::Match,
            hold_duration_ms: 100,
        };
        assert!(translation.validate().is_ok());
        let serialized = serde_json::to_value(&translation).expect("serialize exact-value rule");
        assert_eq!(serialized["value_match"]["mode"], "exact");
        assert_eq!(serialized["value_match"]["value"], 1);
        assert_eq!(serialized["consume_event"], true);
        let decoded: MidiTranslation =
            serde_json::from_value(serialized).expect("deserialize exact-value rule");
        assert_eq!(decoded, translation);
    }

    #[test]
    fn input_mutes_support_specific_and_wildcard_filters() {
        let midi_event = event(1);
        let mut mute = MidiInputMute {
            id: "mute-cc-1".into(),
            name: "Mute CC 1".into(),
            enabled: true,
            device_id: None,
            channel: Some(0),
            controller: Some(7),
            message_type: Some(MidiMessageType::ControlChange),
        };
        assert!(mute.matches_event(&midi_event));
        mute.controller = Some(8);
        assert!(!mute.matches_event(&midi_event));
        mute.controller = None;
        assert!(mute.matches_event(&midi_event));
        mute.enabled = false;
        assert!(!mute.matches_event(&midi_event));
    }

    #[test]
    fn legacy_translation_json_defaults_new_routing_fields() {
        let json = serde_json::json!({
            "id": "legacy", "name": "Legacy mapping", "enabled": true,
            "input": { "device_id": null, "channel": null, "controller": 7, "message_type": "ControlChange" },
            "scope": { "mode": "global" },
            "action": { "type": "keyChord", "keys": ["SPACE"] }
        });
        let decoded: MidiTranslation =
            serde_json::from_value(json).expect("legacy translation remains readable");
        assert_eq!(decoded.value_match, MidiValueMatch::Any);
        assert!(!decoded.consume_event);
    }

    #[test]
    fn direction_filters_use_raw_values_and_handle_first_event() {
        use super::MidiDirection;
        assert!(MidiDirection::Any.matches(None, 64));
        assert!(MidiDirection::Change.matches(None, 64));
        assert!(!MidiDirection::Increase.matches(None, 64));
        assert!(!MidiDirection::Decrease.matches(None, 64));
        assert!(MidiDirection::Increase.matches(Some(64), 65));
        assert!(!MidiDirection::Increase.matches(Some(65), 64));
        assert!(MidiDirection::Decrease.matches(Some(65), 64));
        assert!(!MidiDirection::Decrease.matches(Some(64), 64));
        assert!(!MidiDirection::Change.matches(Some(64), 64));
        assert!(MidiDirection::Change.matches(Some(64), 63));
    }

    #[test]
    fn legacy_mouse_move_json_defaults_to_continuous_mode() {
        let action: TranslationAction = serde_json::from_value(serde_json::json!({
            "type": "mouseMove",
            "axis": "horizontal",
            "scale": 120.0
        }))
        .expect("legacy mouseMove action should deserialize");
        assert_eq!(
            action,
            TranslationAction::MouseMove {
                mode: MouseMoveMode::Continuous,
                axis: MouseAxis::Horizontal,
                scale: 120.0,
                threshold: 0.5
            }
        );
    }

    #[test]
    fn trigger_mouse_move_uses_a_valid_threshold_and_round_trips() {
        let mut translation = MidiTranslation::default();
        translation.id = "button-nudge".into();
        translation.name = "Button mouse nudge".into();
        translation.action = TranslationAction::MouseMove {
            mode: MouseMoveMode::Trigger,
            axis: MouseAxis::Horizontal,
            scale: -64.0,
            threshold: 0.75,
        };
        assert!(translation.validate().is_ok());

        let serialized = serde_json::to_value(&translation).expect("serialize trigger mouse move");
        assert_eq!(serialized["action"]["mode"], "trigger");
        assert_eq!(serialized["action"]["scale"], -64.0);
        assert_eq!(serialized["action"]["threshold"], 0.75);
        let decoded: MidiTranslation =
            serde_json::from_value(serialized).expect("deserialize trigger mouse move");
        assert_eq!(decoded, translation);

        if let TranslationAction::MouseMove { threshold, .. } = &mut translation.action {
            *threshold = 1.1;
        }
        assert!(translation
            .validate()
            .unwrap_err()
            .contains("trigger threshold"));
    }

    #[test]
    fn step_mouse_move_requires_a_raw_value_condition() {
        let mut translation = MidiTranslation::default();
        translation.id = "jog-step".into();
        translation.name = "Jog wheel left nudge".into();
        translation.action = TranslationAction::MouseMove {
            mode: MouseMoveMode::Step,
            axis: MouseAxis::Horizontal,
            scale: -8.0,
            threshold: 0.5,
        };

        let error = translation
            .validate()
            .expect_err("step mode must not consume every fader event");
        assert!(error.contains("raw MIDI value condition"));

        translation.value_match = MidiValueMatch::OneOf {
            values: vec![126, 127],
        };
        assert!(translation.validate().is_ok());

        let serialized = serde_json::to_value(&translation).expect("serialize step mouse action");
        assert_eq!(serialized["action"]["mode"], "step");
        assert_eq!(serialized["action"]["scale"], -8.0);
        let decoded: MidiTranslation =
            serde_json::from_value(serialized).expect("deserialize step mouse action");
        assert_eq!(decoded, translation);
    }
}
