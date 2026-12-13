use crate::bindings::BindingKey;
use crate::model::MidiEvent;
use crate::AppState;
use tauri::{AppHandle, Emitter};

#[derive(serde::Serialize)]
pub(super) struct MappedMidiInput {
    pub(super) profile: String,
    pub(super) binding_id: String,
    pub(super) button: bool,
    pub(super) position: f32,
    pub(super) toggle: Option<bool>,
    #[serde(skip)]
    pub(super) logical_key: BindingKey,
    #[serde(skip)]
    pub(super) stateful: bool,
}

#[derive(serde::Serialize)]
struct MidiEventMonitor<'a> {
    #[serde(flatten)]
    event: &'a MidiEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    mapped: Option<MappedMidiInput>,
}

/// Execute every MIDI event in the native runtime, then send its resolved
/// position to the UI. The UI may batch visual frames without decoding or
/// dropping relative encoder steps a second time.
pub(crate) fn apply_midi_event(
    dispatch: &mut super::MidiDispatch,
    state: &AppState,
    app: &AppHandle,
    event: MidiEvent,
) -> Result<(), String> {
    let mut mapped = None;
    let result = super::apply_midi_event_inner(dispatch, state, app, event.clone(), &mut mapped);
    if result.is_err() {
        mapped = None;
    }
    if let Some(mapped) = mapped.as_mut() {
        if mapped.stateful {
            mapped.toggle = state
                .binding_action_value(&mapped.logical_key)
                .map(|value| value > 0.5);
        }
    }
    let _ = app.emit(
        "midi_event",
        &MidiEventMonitor {
            event: &event,
            mapped,
        },
    );
    result
}
