use crate::midi_reconciliation::{
    allows_single_device_fallback, opening_existing_assignment, publish_profile,
    reconciled_profile, safe_routes, same_connection,
};
use crate::run_logger;
use crate::{
    midi::MidiConnectionHealth,
    model::{DeviceInfo, MidiDeviceRoute, Profile},
    AppState,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiRouteApplyFailure {
    route: MidiDeviceRoute,
    reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiRouteApplyResult {
    connected_routes: Vec<MidiDeviceRoute>,
    failed_routes: Vec<MidiRouteApplyFailure>,
    complete: bool,
    profile: Option<Profile>,
}

fn forget_device_control_state<T>(
    values: &std::sync::Mutex<HashMap<crate::bindings::BindingKey, T>>,
    devices: &std::collections::HashSet<String>,
) {
    if let Ok(mut values) = values.lock() {
        values.retain(|key, _| !devices.contains(&key.device_id));
    }
}

fn emit_midi_connection_status(
    app: &AppHandle,
    input_device_id: &str,
    output_device_id: &str,
    state: &str,
    reason: &str,
) {
    let _ = app.emit(
        "midi_connection_status",
        serde_json::json!({
            "inputDeviceId": input_device_id,
            "outputDeviceId": output_device_id,
            "state": state,
            "reason": reason,
        }),
    );
}

fn route_status_json(routes: &[MidiDeviceRoute]) -> Vec<serde_json::Value> {
    routes
        .iter()
        .filter_map(|route| route.normalized())
        .map(|route| {
            serde_json::json!({
                "inputDeviceId": route.input_id().unwrap_or_default(),
                "outputDeviceId": route.output_id().unwrap_or_default(),
                "inputDeviceName": route.input_device_name.as_deref().unwrap_or_default(),
                "outputDeviceName": route.output_device_name.as_deref().unwrap_or_default(),
                "enabled": route.enabled,
                "periodicFeedback": route.periodic_feedback,
            })
        })
        .collect()
}

fn routes_from_pairs(pairs: Vec<(String, String)>) -> Vec<MidiDeviceRoute> {
    pairs
        .into_iter()
        .map(|(input_device_id, output_device_id)| MidiDeviceRoute {
            input_device_id: Some(input_device_id),
            output_device_id: Some(output_device_id),
            input_device_name: None,
            output_device_name: None,
            enabled: true,
            periodic_feedback: false,
        })
        .collect()
}

fn emit_midi_routes_connection_status(
    app: &AppHandle,
    routes: &[MidiDeviceRoute],
    state: &str,
    reason: &str,
) {
    let normalized_routes = route_status_json(routes);
    let route_count = normalized_routes.len();
    let first = normalized_routes.first();
    let _ = app.emit(
        "midi_connection_status",
        serde_json::json!({
            "inputDeviceId": first
                .and_then(|route| route.get("inputDeviceId"))
                .and_then(|value| value.as_str())
                .unwrap_or_default(),
            "outputDeviceId": first
                .and_then(|route| route.get("outputDeviceId"))
                .and_then(|value| value.as_str())
                .unwrap_or_default(),
            "routes": normalized_routes,
            "routeCount": route_count,
            "state": state,
            "reason": reason,
        }),
    );
}

fn midi_event_callback(
    app_handle: AppHandle,
) -> Arc<dyn Fn(crate::model::MidiEvent) + Send + Sync + 'static> {
    Arc::new(move |event| {
        let state = app_handle.state::<AppState>();
        let enqueue_result = state.midi_event_queue.lock();
        match enqueue_result {
            Ok(mut queue) => {
                queue.enqueue(event);
                crate::background_tasks::notify_midi_event_queued();
            }
            Err(_) => run_logger::error("midi_queue", "enqueue_failed", "queue lock poisoned"),
        };
    })
}

#[tauri::command]
pub fn list_midi_devices(state: State<AppState>) -> Result<Vec<DeviceInfo>, String> {
    state
        .midi
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?
        .list_devices()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn list_midi_output_devices(state: State<AppState>) -> Result<Vec<DeviceInfo>, String> {
    state
        .midi
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?
        .list_output_devices()
        .map_err(|err| err.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MidiOutputTestPacket {
    first: Vec<u8>,
    second: Option<Vec<u8>>,
    delay_ms: Option<u16>,
}

fn parse_test_sysex(hex_text: &str) -> Result<Vec<u8>, String> {
    if hex_text.len() > 4096 {
        return Err("SysEx test data is too long; the maximum packet size is 1024 bytes.".into());
    }
    let tokens = hex_text
        .split(|character: char| character.is_ascii_whitespace() || matches!(character, ',' | ';'))
        .filter(|token| !token.is_empty())
        .collect::<Vec<_>>();
    if !(2..=1024).contains(&tokens.len()) {
        return Err(
            "Enter a complete SysEx packet, for example F0 7D 01 F7 (maximum 1024 bytes).".into(),
        );
    }
    let mut bytes = Vec::with_capacity(tokens.len());
    for token in tokens {
        let token = token
            .strip_prefix("0x")
            .or_else(|| token.strip_prefix("0X"))
            .unwrap_or(token);
        if token.len() != 2 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("SysEx data must contain two-digit hexadecimal bytes.".into());
        }
        bytes.push(
            u8::from_str_radix(token, 16)
                .map_err(|_| "Invalid SysEx hexadecimal byte.".to_string())?,
        );
    }
    if bytes.first() != Some(&0xF0) || bytes.last() != Some(&0xF7) {
        return Err("A complete SysEx packet must start with F0 and end with F7.".into());
    }
    if bytes[1..bytes.len() - 1].iter().any(|byte| *byte > 0x7F) {
        return Err("SysEx payload bytes between F0 and F7 must be 7-bit values.".into());
    }
    Ok(bytes)
}

fn build_midi_output_test_packet(
    message_type: &str,
    channel: u8,
    data1: u16,
    data2: u16,
    duration_ms: u16,
    sysex_hex: &str,
) -> Result<MidiOutputTestPacket, String> {
    let packet = match message_type {
        "controlChange" => {
            if channel > 15 || data1 > 127 || data2 > 127 {
                return Err(
                    "Control Change requires channel 0–15, controller 0–127, and value 0–127."
                        .into(),
                );
            }
            MidiOutputTestPacket {
                first: vec![0xB0 | channel, data1 as u8, data2 as u8],
                second: None,
                delay_ms: None,
            }
        }
        "pitchBend" => {
            if channel > 15 || data2 > 16_383 {
                return Err(
                    "Pitch Bend requires channel 0–15 and a 14-bit value from 0–16383.".into(),
                );
            }
            MidiOutputTestPacket {
                first: vec![
                    0xE0 | channel,
                    (data2 & 0x7F) as u8,
                    ((data2 >> 7) & 0x7F) as u8,
                ],
                second: None,
                delay_ms: None,
            }
        }
        "programChange" => {
            if channel > 15 || data1 > 127 {
                return Err("Program Change requires channel 0–15 and program 0–127.".into());
            }
            MidiOutputTestPacket {
                first: vec![0xC0 | channel, data1 as u8],
                second: None,
                delay_ms: None,
            }
        }
        "note" => {
            if channel > 15 || data1 > 127 || !(1..=127).contains(&data2) {
                return Err(
                    "Note test requires channel 0–15, note 0–127, and velocity 1–127.".into(),
                );
            }
            if !(50..=2_000).contains(&duration_ms) {
                return Err("Test note duration must be between 50 and 2000 milliseconds.".into());
            }
            MidiOutputTestPacket {
                first: vec![0x90 | channel, data1 as u8, data2 as u8],
                second: Some(vec![0x80 | channel, data1 as u8, 0]),
                delay_ms: Some(duration_ms),
            }
        }
        "systemExclusive" => MidiOutputTestPacket {
            first: parse_test_sysex(sysex_hex)?,
            second: None,
            delay_ms: None,
        },
        _ => return Err("Unsupported MIDI test message type.".into()),
    };
    Ok(packet)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiOutputTestRequest {
    device_id: String,
    message_type: String,
    channel: u8,
    data1: u16,
    data2: u16,
    duration_ms: u16,
    sysex_hex: String,
}

/// Send an explicitly requested test message to a freshly verified MIDI output port.
/// Note tests always send a matching Note Off after the configured short hold.
#[tauri::command]
pub async fn test_midi_output(
    state: State<'_, AppState>,
    request: MidiOutputTestRequest,
) -> Result<String, String> {
    let MidiOutputTestRequest {
        device_id,
        message_type,
        channel,
        data1,
        data2,
        duration_ms,
        sysex_hex,
    } = request;

    if device_id.trim().is_empty() || device_id.len() > 512 {
        return Err("Select a MIDI output device first.".into());
    }
    let packet = build_midi_output_test_packet(
        &message_type,
        channel,
        data1,
        data2,
        duration_ms,
        &sysex_hex,
    )?;

    let device_name = {
        let midi = state
            .midi
            .lock()
            .map_err(|_| "MIDI manager lock is unavailable.".to_string())?;
        midi.list_output_devices()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|device| device.id == device_id)
            .map(|device| device.name)
            .ok_or_else(|| {
                "The selected MIDI output is no longer available. Refresh the device list and try again."
                    .to_string()
            })?
    };

    {
        let mut midi = state
            .midi
            .lock()
            .map_err(|_| "MIDI manager lock is unavailable.".to_string())?;
        midi.begin_test_output(&device_id);
    }

    let send_result: Result<(), String> = async {
        {
            let mut midi = state
                .midi
                .lock()
                .map_err(|_| "MIDI manager lock is unavailable.".to_string())?;
            midi.send_test_message(&device_id, &device_name, &packet.first)
                .map_err(|error| error.to_string())?;
        }

        if let (Some(note_off), Some(delay_ms)) = (packet.second.as_deref(), packet.delay_ms) {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms as u64)).await;
            let mut midi = state
                .midi
                .lock()
                .map_err(|_| "MIDI manager lock is unavailable.".to_string())?;
            midi.send_test_message(&device_id, &device_name, note_off)
                .map_err(|error| {
                    format!(
                        "The test Note On was sent, but its Note Off could not be sent: {error}"
                    )
                })?;
        }

        Ok(())
    }
    .await;

    // Always clean up test-only routes, including when a send fails. The Note On
    // and Note Off above deliberately share the same managed connection.
    let cleanup_result = state
        .midi
        .lock()
        .map_err(|_| "MIDI manager lock is unavailable.".to_string())
        .map(|mut midi| midi.end_test_output(&device_id));

    send_result?;
    cleanup_result?;

    run_logger::info(
        "midi_test",
        "output_message_sent",
        &format!(
            "device_id={} message_type={} bytes={}",
            device_id,
            message_type,
            packet.first.len()
        ),
    );
    Ok(device_name)
}

#[cfg(test)]
mod midi_output_test_tests {
    use super::*;

    #[test]
    fn control_change_test_packet_is_encoded_correctly() {
        let packet = build_midi_output_test_packet("controlChange", 2, 74, 99, 180, "")
            .expect("valid Control Change");
        assert_eq!(packet.first, [0xB2, 74, 99]);
        assert_eq!(packet.second, None);
        assert_eq!(packet.delay_ms, None);
    }

    #[test]
    fn pitch_bend_test_packet_preserves_the_full_fourteen_bit_value() {
        let packet = build_midi_output_test_packet("pitchBend", 0, 0, 16_383, 180, "")
            .expect("valid Pitch Bend");
        assert_eq!(packet.first, [0xE0, 0x7F, 0x7F]);
    }

    #[test]
    fn program_change_test_packet_is_encoded_correctly() {
        let packet = build_midi_output_test_packet("programChange", 15, 42, 0, 180, "")
            .expect("valid Program Change");
        assert_eq!(packet.first, [0xCF, 42]);
    }

    #[test]
    fn note_test_packet_always_has_a_matching_note_off_and_bounded_duration() {
        let packet =
            build_midi_output_test_packet("note", 3, 60, 100, 250, "").expect("valid note");
        assert_eq!(packet.first, [0x93, 60, 100]);
        assert_eq!(packet.second, Some(vec![0x83, 60, 0]));
        assert_eq!(packet.delay_ms, Some(250));
        assert!(build_midi_output_test_packet("note", 3, 60, 100, 49, "").is_err());
        assert!(build_midi_output_test_packet("note", 3, 60, 100, 2_001, "").is_err());
    }

    #[test]
    fn sysex_test_packet_accepts_complete_seven_bit_payloads() {
        let packet = build_midi_output_test_packet("systemExclusive", 0, 0, 0, 180, "F0, 7D;01 F7")
            .expect("valid SysEx");
        assert_eq!(packet.first, [0xF0, 0x7D, 0x01, 0xF7]);
    }

    #[test]
    fn sysex_test_packet_rejects_invalid_framing_hex_and_eight_bit_payload() {
        assert!(parse_test_sysex("7D 01 F7").is_err());
        assert!(parse_test_sysex("F0 7D 01").is_err());
        assert!(parse_test_sysex("F0 7G F7").is_err());
        assert!(parse_test_sysex("F0 80 F7").is_err());
    }

    #[test]
    fn test_message_builder_rejects_out_of_range_fields_and_unknown_types() {
        assert!(build_midi_output_test_packet("controlChange", 16, 1, 1, 180, "").is_err());
        assert!(build_midi_output_test_packet("controlChange", 0, 128, 1, 180, "").is_err());
        assert!(build_midi_output_test_packet("pitchBend", 0, 0, 16_384, 180, "").is_err());
        assert!(build_midi_output_test_packet("programChange", 0, 128, 0, 180, "").is_err());
        assert!(build_midi_output_test_packet("note", 0, 60, 0, 180, "").is_err());
        assert!(build_midi_output_test_packet("unknown", 0, 0, 0, 180, "").is_err());
    }
}

#[tauri::command]
pub fn get_midi_connection_health(state: State<AppState>) -> Result<MidiConnectionHealth, String> {
    let mut midi = state.midi.lock().map_err(|_| "Lock poisoned".to_string())?;
    Ok(midi.connection_health())
}

#[tauri::command]
pub fn get_midi_route_health(state: State<AppState>) -> Result<Vec<MidiConnectionHealth>, String> {
    let mut midi = state.midi.lock().map_err(|_| "Lock poisoned".to_string())?;
    Ok(midi.route_health())
}

#[tauri::command]
pub fn start_midi_device(
    app: AppHandle,
    state: State<AppState>,
    input_device_id: String,
    output_device_id: String,
) -> Result<MidiRouteApplyResult, String> {
    run_logger::info(
        "midi_cmd",
        "start_requested",
        &format!(
            "input_device_id={} output_device_id={}",
            input_device_id, output_device_id
        ),
    );
    let route = MidiDeviceRoute {
        input_device_id: Some(input_device_id.clone()),
        output_device_id: Some(output_device_id.clone()),
        input_device_name: None,
        output_device_name: None,
        enabled: true,
        periodic_feedback: false,
    };
    start_midi_device_routes(app, state, vec![route], None, None, None)
}

#[tauri::command]
pub fn start_midi_device_routes(
    app: AppHandle,
    state: State<AppState>,
    routes: Vec<MidiDeviceRoute>,
    force: Option<bool>,
    desired_routes: Option<Vec<MidiDeviceRoute>>,
    expected_profile_name: Option<String>,
) -> Result<MidiRouteApplyResult, String> {
    // Dispatch holds this same gate before draining a batch. No drained old-port
    // events can cross the durable profile/connection transition.
    let _dispatch_gate = state
        .midi_dispatch_lock
        .lock()
        .map_err(|_| "Lock poisoned")?;
    let mut dispatch = state.midi_dispatch.lock().map_err(|_| "Lock poisoned")?;
    let mut profile_guard = state.active_profile.lock().map_err(|_| "Lock poisoned")?;
    let original = profile_guard.as_ref().map(|p| p.profile().clone());
    if let Some(expected) = expected_profile_name.as_deref() {
        if original.as_ref().map(|p| p.name.as_str()) != Some(expected) {
            return Err("Active profile changed before MIDI reconciliation".into());
        }
    }
    let desired = desired_routes.unwrap_or_else(|| routes.clone());
    let desired = desired
        .iter()
        .filter_map(MidiDeviceRoute::normalized)
        .collect::<Vec<_>>();
    let requested = routes
        .iter()
        .filter_map(MidiDeviceRoute::normalized)
        .filter(|r| r.enabled)
        .collect::<Vec<_>>();
    let permitted = original
        .as_ref()
        .map(|p| safe_routes(p, &requested))
        .unwrap_or_else(|| requested.clone());
    emit_midi_routes_connection_status(&app, &requested, "reconnecting", "start_requested");

    let mut midi = state.midi.lock().map_err(|_| "Lock poisoned")?;
    let before = midi.active_route_details();
    let saved = original
        .as_ref()
        .map(|p| p.midi_device_preference.normalized_routes())
        .unwrap_or_default();
    let affected = saved
        .iter()
        .chain(before.iter())
        .chain(requested.iter())
        .filter(|r| {
            force.unwrap_or(false)
                || !before.iter().any(|old| same_connection(old, r))
                || !permitted.iter().any(|next| same_connection(next, r))
        })
        .filter_map(|r| r.input_id().map(str::to_string))
        .collect::<std::collections::HashSet<_>>();
    let mut retired = std::collections::HashSet::new();
    for id in &affected {
        // A first open for the same saved assignment is not a retirement:
        // plugins may already have published their initial feedback sample.
        if midi.stop_route(id).is_some()
            || force.unwrap_or(false)
            || !opening_existing_assignment(id, &saved, &desired)
        {
            retired.insert(id.clone());
        }
    }
    midi.allow_single_route_fallback =
        original.as_ref().is_some_and(allows_single_device_fallback) && desired.len() <= 1;
    let apply_result = midi.set_device_routes(
        &permitted,
        midi_event_callback(app.clone()),
        force.unwrap_or(false),
    );
    let opened = midi.active_route_details();
    let requested_opened = opened
        .iter()
        .filter(|r| permitted.iter().any(|p| same_connection(p, r)))
        .cloned()
        .collect::<Vec<_>>();
    let accepted = original
        .as_ref()
        .map(|p| safe_routes(p, &requested_opened))
        .unwrap_or(requested_opened);
    // If one member of a swap failed to open, close the other members too.
    for route in &opened {
        if !accepted.iter().any(|r| same_connection(r, route)) {
            if let Some(id) = route.input_id() {
                midi.stop_route(id);
            }
        }
    }
    let candidate = original
        .as_ref()
        .map(|p| reconciled_profile(p, &desired, &accepted));
    let save_result = if let Some(updated) = candidate.as_ref() {
        publish_profile(&mut profile_guard, updated, |p| {
            state
                .profile_store
                .save_configuration(p.clone())
                .map_err(|e| e.to_string())
        })
    } else {
        Ok(())
    };
    if let Err(error) = save_result {
        // A failed durable write must never leave migrated handles dispatching
        // against the old assignments. Healthy, unchanged routes stay open.
        for route in &accepted {
            if !before.iter().any(|r| same_connection(r, route))
                || affected.contains(route.input_id().unwrap_or_default())
            {
                if let Some(id) = route.input_id() {
                    midi.stop_route(id);
                }
            }
        }
        if let Ok(mut queue) = state.midi_event_queue.lock() {
            // The route write failed; no queued event for an affected port may
            // be replayed against the previous durable assignment.
            queue.discard_devices(&affected);
        }
        dispatch.forget(|key| retired.contains(&key.device_id));
        return Err(error);
    }
    if let Some(updated) = candidate.as_ref() {
        midi.allow_single_route_fallback = allows_single_device_fallback(updated);
    }
    // Publish the exact snapshot used by route reconciliation to the event
    // queue while the active-profile lock is still held.
    state.set_midi_queue_profile(profile_guard.clone());
    let active_snapshot = profile_guard.clone();
    let connected_routes = midi.active_route_details();
    let failed_routes = desired
        .iter()
        .filter(|r| r.enabled)
        .filter(|r| !connected_routes.iter().any(|c| same_connection(c, r)))
        .cloned()
        .map(|route| {
            let reason = match &apply_result {
                Ok(failures) => route
                    .input_id()
                    .and_then(|id| failures.get(id))
                    .cloned()
                    .unwrap_or_else(|| {
                        "MIDI route unavailable or awaiting an unambiguous device group".into()
                    }),
                Err(error) => error.to_string(),
            };
            MidiRouteApplyFailure { route, reason }
        })
        .collect::<Vec<_>>();
    let complete = apply_result.is_ok() && failed_routes.is_empty();
    if let Ok(mut queue) = state.midi_event_queue.lock() {
        // Preserve first-open samples and queued input for unchanged saved
        // assignments. Only retired input routes lose their queued events.
        queue.discard_devices(&retired);
    }
    // A retry for a busy port must not clear state on already connected routes.
    let connections_changed = force.unwrap_or(false) || before != connected_routes;
    if !retired.is_empty() {
        dispatch.forget(|key| retired.contains(&key.device_id));
        forget_device_control_state(&state.binding_state, &retired);
        forget_device_control_state(&state.feedback_values, &retired);
        forget_device_control_state(&state.binding_action_values, &retired);
        forget_device_control_state(&state.mute_transition_until, &retired);
        forget_device_control_state(&state.last_target_mute_state, &retired);
    }
    drop(midi);
    drop(profile_guard);
    if let Some(profile) = active_snapshot.as_ref().filter(|_| connections_changed) {
        state.sync_feedback_values(profile);
        state.send_idle_button_light_feedback_values(profile);
    }
    run_logger::info(
        "midi_cmd",
        if complete {
            "start_routes_succeeded"
        } else {
            "start_routes_partial"
        },
        &format!(
            "requested={} connected={} failed={}",
            desired.len(),
            connected_routes.len(),
            failed_routes.len()
        ),
    );
    emit_midi_routes_connection_status(
        &app,
        &connected_routes,
        if connected_routes.is_empty() {
            "failed"
        } else {
            "connected"
        },
        if complete {
            "start_succeeded"
        } else {
            "start_partial"
        },
    );
    Ok(MidiRouteApplyResult {
        connected_routes,
        failed_routes,
        complete,
        profile: candidate,
    })
}

#[tauri::command]
pub fn resync_midi_feedback(state: State<AppState>, input_device_id: String) -> Result<(), String> {
    state
        .midi
        .lock()
        .map_err(|_| "Lock poisoned".to_owned())?
        .request_feedback_resync(&input_device_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stop_midi_route(
    app: AppHandle,
    state: State<AppState>,
    input_device_id: String,
) -> Result<(), String> {
    // Serialize explicit stops with event dispatch and route reconciliation. A
    // queued press from the closing port must not run after the route is stopped.
    let _dispatch_gate = state
        .midi_dispatch_lock
        .lock()
        .map_err(|_| "Lock poisoned")?;
    let mut dispatch = state.midi_dispatch.lock().map_err(|_| "Lock poisoned")?;
    let retired = std::collections::HashSet::from([input_device_id.clone()]);
    let (output_device_id, remaining_routes) = {
        let mut midi = state.midi.lock().map_err(|_| "Lock poisoned".to_string())?;
        let output_device_id = midi.stop_route(&input_device_id);
        let remaining_routes = routes_from_pairs(midi.active_routes());
        (output_device_id, remaining_routes)
    };

    // Treat an explicit stop as a real retirement even when the subsequent
    // reconnect is for the same saved assignment. Reset held edges, debounce,
    // feedback and queued input so the next opening starts from a clean state.
    dispatch.forget(|key| retired.contains(&key.device_id));
    if let Ok(mut queue) = state.midi_event_queue.lock() {
        queue.discard_devices(&retired);
    }
    forget_device_control_state(&state.binding_state, &retired);
    forget_device_control_state(&state.feedback_values, &retired);
    forget_device_control_state(&state.binding_action_values, &retired);
    forget_device_control_state(&state.mute_transition_until, &retired);
    forget_device_control_state(&state.last_target_mute_state, &retired);

    if let Some(output_device_id) = output_device_id {
        let state = if remaining_routes.is_empty() {
            "disconnected"
        } else {
            "connected"
        };
        let reason = if remaining_routes.is_empty() {
            "stop_route_requested"
        } else {
            "route_stopped_remaining_connected"
        };
        if remaining_routes.is_empty() {
            emit_midi_connection_status(&app, &input_device_id, &output_device_id, state, reason);
        } else {
            emit_midi_routes_connection_status(&app, &remaining_routes, state, reason);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn stop_midi_device(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    run_logger::info("midi_cmd", "stop_requested", "");
    let _dispatch_gate = state
        .midi_dispatch_lock
        .lock()
        .map_err(|_| "Lock poisoned")?;
    let mut dispatch = state.midi_dispatch.lock().map_err(|_| "Lock poisoned")?;
    let had_active = {
        let mut midi = state.midi.lock().map_err(|_| "Lock poisoned".to_string())?;
        let had_active = !midi.active_routes().is_empty();
        midi.stop();
        had_active
    };

    dispatch.forget(|_| true);
    if let Ok(mut queue) = state.midi_event_queue.lock() {
        queue.discard(|_| true);
    }
    if let Ok(mut values) = state.binding_state.lock() {
        values.clear();
    }
    if let Ok(mut values) = state.feedback_values.lock() {
        values.clear();
    }
    if let Ok(mut values) = state.binding_action_values.lock() {
        values.clear();
    }
    if let Ok(mut values) = state.mute_transition_until.lock() {
        values.clear();
    }
    if let Ok(mut values) = state.last_target_mute_state.lock() {
        values.clear();
    }

    if had_active {
        emit_midi_routes_connection_status(&app, &[], "disconnected", "stop_requested");
    }
    Ok(())
}

#[tauri::command]
pub fn start_midi_learn(state: State<AppState>) -> Result<u64, String> {
    run_logger::info("learn", "start_requested", "");
    Ok(state
        .midi_learning
        .lock()
        .map_err(|_| "Lock poisoned")?
        .start())
}

#[tauri::command]
pub fn cancel_midi_learn(state: State<AppState>, session_id: Option<u64>) -> Result<(), String> {
    state
        .midi_learning
        .lock()
        .map_err(|_| "Lock poisoned")?
        .cancel(session_id);
    Ok(())
}

#[tauri::command]
pub fn consume_learned_control(
    state: State<AppState>,
    session_id: Option<u64>,
) -> Result<Option<crate::model::LearnedControl>, String> {
    let mut guard = state
        .midi_learning
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let next = guard.consume(session_id);
    if let Some(control) = next.as_ref() {
        run_logger::info(
            "learn",
            "control_consumed",
            &format!(
                "device_id={} channel={} controller={} msg_type={:?} control_kind={:?}",
                control.device_id,
                control.channel,
                control.controller,
                control.msg_type,
                control.control_kind
            ),
        );
    }
    Ok(next)
}
