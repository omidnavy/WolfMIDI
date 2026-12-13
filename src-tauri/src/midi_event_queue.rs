use crate::bindings::BindingKey;
use crate::model::{MidiEvent, MidiMessageType, MidiMode};
use crate::profile_snapshot::ProfileSnapshot;
use std::sync::Arc;
use crate::run_logger;
use std::collections::{HashMap, VecDeque};

const DEFAULT_MAX_PENDING_KEYS: usize = 256;
const DEFAULT_MAX_PRESERVED_EVENTS: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct MidiEventKey {
    device_id: String,
    channel: u8,
    controller: u8,
    msg_type: MidiMessageType,
}

impl From<&MidiEvent> for MidiEventKey {
    fn from(event: &MidiEvent) -> Self {
        Self {
            device_id: event.device_id.clone(),
            channel: event.channel,
            controller: event.controller,
            msg_type: event.msg_type.clone(),
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MidiEventQueueStats {
    pub(crate) coalesced: u64,
    pub(crate) dropped: u64,
}

#[derive(Debug)]
struct QueuedMidiEvent {
    sequence: u64,
    event: MidiEvent,
    #[cfg(feature = "perf-audit")]
    audit: crate::perf_audit::MidiEnqueueToken,
}

pub(crate) struct MidiEventQueue {
    profile: Option<Arc<ProfileSnapshot>>,
    pending_latest: HashMap<MidiEventKey, QueuedMidiEvent>,
    preserved: VecDeque<QueuedMidiEvent>,
    max_pending_keys: usize,
    max_preserved_events: usize,
    next_sequence: u64,
    coalesced_since_log: u64,
    dropped_since_log: u64,
    #[cfg(feature = "perf-audit")]
    audit_enqueued: u64,
    #[cfg(feature = "perf-audit")]
    audit_drained: u64,
    #[cfg(feature = "perf-audit")]
    audit_coalesced: u64,
    #[cfg(feature = "perf-audit")]
    audit_dropped: u64,
}

#[cfg(feature = "perf-audit")]
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub(crate) struct MidiEventQueueAuditSnapshot {
    pub(crate) pending_continuous: usize,
    pub(crate) pending_preserved: usize,
    pub(crate) enqueued: u64,
    pub(crate) drained: u64,
    pub(crate) coalesced: u64,
    pub(crate) dropped: u64,
}

impl Default for MidiEventQueue {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_PENDING_KEYS, DEFAULT_MAX_PRESERVED_EVENTS)
    }
}

impl MidiEventQueue {
    /// Keep the active profile snapshot beside the queue so device callbacks
    /// never need to lock AppState while classifying an incoming MIDI message.
    pub(crate) fn set_profile(&mut self, profile: Option<Arc<ProfileSnapshot>>) {
        self.profile = profile;
    }

    /// Enqueue using the profile's actual control semantics. Relative controls,
    /// buttons, modifiers, and discrete translation rules retain every edge;
    /// absolute positions continue to coalesce to the latest value.
    pub(crate) fn enqueue(&mut self, event: MidiEvent) {
        let preserve_individual = self.profile.as_ref().is_some_and(|profile| {
            let key = BindingKey::from_event(&event);
            profile.requires_ordered_input(&key)
                || profile_requires_individual_delivery(profile.profile(), &event)
        });
        self.enqueue_with_preserve(event, preserve_individual);
    }

    pub(crate) fn discard_devices(&mut self, devices: &std::collections::HashSet<String>) {
        self.pending_latest
            .retain(|key, _| !devices.contains(&key.device_id));
        self.preserved
            .retain(|queued| !devices.contains(&queued.event.device_id));
    }

    pub(crate) fn new(max_pending_keys: usize, max_preserved_events: usize) -> Self {
        Self {
            profile: None,
            pending_latest: HashMap::new(),
            preserved: VecDeque::new(),
            max_pending_keys,
            max_preserved_events,
            next_sequence: 0,
            coalesced_since_log: 0,
            dropped_since_log: 0,
            #[cfg(feature = "perf-audit")]
            audit_enqueued: 0,
            #[cfg(feature = "perf-audit")]
            audit_drained: 0,
            #[cfg(feature = "perf-audit")]
            audit_coalesced: 0,
            #[cfg(feature = "perf-audit")]
            audit_dropped: 0,
        }
    }

    fn queued_event(
        &mut self,
        event: MidiEvent,
        #[cfg(feature = "perf-audit")] audit: crate::perf_audit::MidiEnqueueToken,
    ) -> QueuedMidiEvent {
        let queued = QueuedMidiEvent {
            sequence: self.next_sequence,
            event,
            #[cfg(feature = "perf-audit")]
            audit,
        };
        self.next_sequence = self.next_sequence.saturating_add(1);
        queued
    }

    /// Queue the event without coalescing when an active translation needs to
    /// observe every individual MIDI message (for example exact-value key
    /// triggers). Continuous, unfiltered controls still use latest-value
    /// coalescing to protect the UI/runtime from unnecessary MIDI traffic.
    pub(crate) fn enqueue_with_preserve(&mut self, event: MidiEvent, preserve_individual: bool) {
        #[cfg(feature = "perf-audit")]
        let audit = crate::perf_audit::record_midi_enqueue(&event);
        #[cfg(feature = "perf-audit")]
        {
            self.audit_enqueued = self.audit_enqueued.saturating_add(1);
        }
        if preserve_individual || should_preserve_event(&event) {
            if self.preserved.len() >= self.max_preserved_events {
                self.dropped_since_log += 1;
                #[cfg(feature = "perf-audit")]
                {
                    self.audit_dropped = self.audit_dropped.saturating_add(1);
                }
                return;
            }
            let queued = self.queued_event(
                event,
                #[cfg(feature = "perf-audit")]
                audit,
            );
            self.preserved.push_back(queued);
            return;
        }

        let key = MidiEventKey::from(&event);
        if self.pending_latest.contains_key(&key) {
            self.coalesced_since_log += 1;
            #[cfg(feature = "perf-audit")]
            {
                self.audit_coalesced = self.audit_coalesced.saturating_add(1);
            }
            let queued = self.queued_event(
                event,
                #[cfg(feature = "perf-audit")]
                audit,
            );
            self.pending_latest.insert(key, queued);
            return;
        }
        if self.pending_latest.len() >= self.max_pending_keys {
            self.dropped_since_log += 1;
            #[cfg(feature = "perf-audit")]
            {
                self.audit_dropped = self.audit_dropped.saturating_add(1);
            }
            return;
        }
        let queued = self.queued_event(
            event,
            #[cfg(feature = "perf-audit")]
            audit,
        );
        self.pending_latest.insert(key, queued);
    }

    pub(crate) fn drain(&mut self) -> Vec<MidiEvent> {
        self.drain_queued()
            .into_iter()
            .map(|queued| queued.event)
            .collect()
    }

    #[cfg(feature = "perf-audit")]
    pub(crate) fn drain_audited(
        &mut self,
    ) -> Vec<(MidiEvent, crate::perf_audit::MidiEnqueueToken)> {
        self.drain_queued()
            .into_iter()
            .map(|queued| (queued.event, queued.audit))
            .collect()
    }

    fn drain_queued(&mut self) -> Vec<QueuedMidiEvent> {
        let mut events = Vec::with_capacity(self.preserved.len() + self.pending_latest.len());
        events.extend(self.preserved.drain(..));
        events.extend(self.pending_latest.drain().map(|(_, event)| event));
        events.sort_by_key(|event| event.sequence);
        #[cfg(feature = "perf-audit")]
        {
            self.audit_drained = self.audit_drained.saturating_add(events.len() as u64);
        }
        events
    }

    pub(crate) fn take_stats(&mut self) -> MidiEventQueueStats {
        let stats = MidiEventQueueStats {
            coalesced: self.coalesced_since_log,
            dropped: self.dropped_since_log,
        };
        self.coalesced_since_log = 0;
        self.dropped_since_log = 0;
        stats
    }

    #[cfg(feature = "perf-audit")]
    pub(crate) fn audit_snapshot(&self) -> MidiEventQueueAuditSnapshot {
        MidiEventQueueAuditSnapshot {
            pending_continuous: self.pending_latest.len(),
            pending_preserved: self.preserved.len(),
            enqueued: self.audit_enqueued,
            drained: self.audit_drained,
            coalesced: self.audit_coalesced,
            dropped: self.audit_dropped,
        }
    }

    #[cfg(feature = "perf-audit")]
    pub(crate) fn audit_reset(&mut self) {
        self.pending_latest.clear();
        self.preserved.clear();
        self.coalesced_since_log = 0;
        self.dropped_since_log = 0;
        self.audit_enqueued = 0;
        self.audit_drained = 0;
        self.audit_coalesced = 0;
        self.audit_dropped = 0;
    }
}

/// Whether the active profile has an enabled raw-value-filtered rule for
/// this exact signal. When true, preserve every event in FIFO order, including
/// repeated values, so the translation engine can fire once per message.
pub(crate) fn translation_requires_individual_delivery(
    profile: &crate::model::Profile,
    event: &MidiEvent,
) -> bool {
    if profile
        .midi_input_mutes
        .iter()
        .any(|mute| mute.matches_event(event))
    {
        return false;
    }
    // Mirror the translation-side preprocessing pipeline: modifiers operate
    // before rule selectors, so queue preservation must inspect the same
    // transformed signal that the rules will eventually receive.
    let mut translated_event = event.clone();
    for modifier in &profile.midi_modifiers {
        if !modifier.apply(&mut translated_event) {
            return false;
        }
    }
    profile.translations.iter().any(|translation| {
        translation.enabled
            && !translation.value_match.is_any()
            && translation.matches_event(&translated_event)
    })
}

/// Preserve every physical input step consumed by a relative binding. Unlike
/// ordinary absolute controls, encoder deltas are not interchangeable: queue
/// coalescing would silently discard rotation steps under a fast input burst.
pub(crate) fn profile_requires_individual_delivery(
    profile: &crate::model::Profile,
    event: &MidiEvent,
) -> bool {
    if profile
        .midi_input_mutes
        .iter()
        .any(|mute| mute.matches_event(event))
    {
        return false;
    }

    let event_key = crate::bindings::BindingKey::from_event(event);
    profile.bindings.iter().any(|binding| {
        binding.mode == MidiMode::Relative
            && crate::bindings::BindingKey::from_binding(binding) == event_key
    }) || translation_requires_individual_delivery(profile, event)
}

fn should_preserve_event(event: &MidiEvent) -> bool {
    match event.msg_type {
        MidiMessageType::Note | MidiMessageType::ProgramChange => true,
        MidiMessageType::ControlChange => event.value == 0 || event.value == 127,
        MidiMessageType::PitchBend | MidiMessageType::ChannelPressure => false,
    }
}

pub(crate) fn log_queue_stats(stats: MidiEventQueueStats) {
    if stats.coalesced > 0 {
        run_logger::debug(
            "midi_queue",
            "events_coalesced",
            &format!("count={}", stats.coalesced),
        );
    }
    if stats.dropped > 0 {
        run_logger::warn(
            "midi_queue",
            "events_dropped",
            &format!("count={}", stats.dropped),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cc_event(value: u8) -> MidiEvent {
        MidiEvent {
            device_id: "test-device".into(),
            channel: 0,
            controller: 48,
            value,
            value_14: None,
            msg_type: MidiMessageType::ControlChange,
        }
    }

    #[test]
    fn matching_discrete_translation_preserves_repeated_cc_messages_in_order() {
        let profile = crate::model::Profile {
            name: "test".into(),
            bindings: Vec::new(),
            translation_folders: Vec::new(),
            translations: vec![crate::model::MidiTranslation {
                id: "cc48-left-values".into(),
                name: "CC 48 low values".into(),
                enabled: true,
                input: crate::model::TranslationInput {
                    device_id: None,
                    channel: Some(0),
                    controller: Some(48),
                    message_type: MidiMessageType::ControlChange,
                    direction: crate::model::MidiDirection::Any,
                },
                value_match: crate::model::MidiValueMatch::OneOf { values: vec![0, 1] },
                scope: crate::model::TranslationScope::Global,
                action: crate::model::TranslationAction::KeyChord {
                    keys: vec!["LEFT".into()],
                    stroke_type: crate::model::KeyStrokeType::Stroke,
                    hold_mode: crate::model::KeyHoldMode::Match,
                    hold_duration_ms: 100,
                },
                input_min: 0,
                input_max: 127,
                output_min: 0.0,
                output_max: 1.0,
                curve: crate::model::TranslationCurve::Linear,
                deadzone: 0.0,
                consume_event: false,
                cooldown_ms: 0,
            }],
            midi_modifiers: Vec::new(),
            midi_input_mutes: Vec::new(),
            osd_settings: Default::default(),
            plugin_settings: Default::default(),
            midi_device_preference: Default::default(),
            midi_device_preference_set: false,
            target_states: Vec::new(),
        };
        let input = [0, 0, 0, 1, 1, 1, 126, 127, 126, 1, 0];
        let mut queue = MidiEventQueue::new(8, 64);
        for value in input {
            let event = cc_event(value);
            let preserve = translation_requires_individual_delivery(&profile, &event);
            queue.enqueue_with_preserve(event, preserve);
        }
        let output = queue.drain();
        assert_eq!(
            output.iter().map(|event| event.value).collect::<Vec<_>>(),
            input
        );
    }

    #[test]
    fn default_preserved_queue_keeps_large_trigger_bursts() {
        let mut queue = MidiEventQueue::default();
        for index in 0..1_000 {
            queue.enqueue_with_preserve(cc_event((index % 128) as u8), true);
        }
        let events = queue.drain();
        assert_eq!(events.len(), 1_000);
        assert_eq!(queue.take_stats().dropped, 0);
    }

    #[test]
    fn relative_binding_preserves_every_encoder_step_in_order() {
        let binding: crate::model::Binding = serde_json::from_value(serde_json::json!({
            "id": "relative-encoder",
            "device_id": "test-device",
            "control": { "channel": 0, "controller": 48 },
            "control_kind": "Continuous",
            "mode": "Relative",
            "deadzone": 0.0,
            "debounce_ms": 0,
            "feedback_enabled": false
        }))
        .expect("relative binding should deserialize");
        let profile = crate::model::Profile {
            name: "test".into(),
            bindings: vec![binding],
            translation_folders: Vec::new(),
            translations: Vec::new(),
            midi_modifiers: Vec::new(),
            midi_input_mutes: Vec::new(),
            osd_settings: Default::default(),
            plugin_settings: Default::default(),
            midi_device_preference: Default::default(),
            midi_device_preference_set: false,
            target_states: Vec::new(),
        };
        let input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        let mut queue = MidiEventQueue::new(8, 64);
        queue.set_profile(Some(std::sync::Arc::new(
            crate::profile_snapshot::ProfileSnapshot::new(profile),
        )));
        for value in input {
            queue.enqueue(cc_event(value));
        }
        let output = queue.drain();
        assert_eq!(
            output.iter().map(|event| event.value).collect::<Vec<_>>(),
            input
        );
    }

    #[test]
    fn button_binding_keeps_all_press_and_release_edges_in_order() {
        let binding: crate::model::Binding = serde_json::from_value(serde_json::json!({
            "id": "button",
            "device_id": "test-device",
            "control": { "channel": 0, "controller": 48 },
            "control_kind": "Button",
            "mode": "Absolute",
            "deadzone": 0.0,
            "debounce_ms": 0
        }))
        .expect("button binding should deserialize");
        let profile = crate::model::Profile {
            name: "test".into(),
            bindings: vec![binding],
            translation_folders: Vec::new(),
            translations: Vec::new(),
            midi_modifiers: Vec::new(),
            midi_input_mutes: Vec::new(),
            osd_settings: Default::default(),
            plugin_settings: Default::default(),
            midi_device_preference: Default::default(),
            midi_device_preference_set: false,
            target_states: Vec::new(),
        };
        let input = [1, 0, 1, 0, 32, 0, 1];
        let mut queue = MidiEventQueue::new(8, 64);
        queue.set_profile(Some(std::sync::Arc::new(
            crate::profile_snapshot::ProfileSnapshot::new(profile),
        )));
        for value in input {
            queue.enqueue(cc_event(value));
        }
        let output = queue.drain();
        assert_eq!(
            output.iter().map(|event| event.value).collect::<Vec<_>>(),
            input
        );
    }

    #[test]
    fn unfiltered_continuous_cc_events_keep_latest_value_coalescing() {
        let mut queue = MidiEventQueue::new(8, 64);
        queue.enqueue_with_preserve(cc_event(30), false);
        queue.enqueue_with_preserve(cc_event(60), false);
        queue.enqueue_with_preserve(cc_event(90), false);
        let output = queue.drain();
        assert_eq!(output.len(), 1);
        assert_eq!(output[0].value, 90);
    }
}
