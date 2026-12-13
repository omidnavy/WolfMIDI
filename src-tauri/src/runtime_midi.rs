mod button_state;
use crate::binding_actions;
use crate::bindings::{apply_midi_event as apply_binding_midi_event, BindingKey, BindingState};
use crate::feedback::{self, FeedbackSendOptions};
use crate::model::{self, MidiEvent};
use crate::run_logger;
use crate::AppState;
use button_state::*;
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Bound external process starts globally so a bank of active faders cannot
/// spawn an unbounded number of helper processes.
const MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND: usize = 20;
/// Embedded scripts run in-process and can safely support a higher update rate.
/// Sixty executions per second preserves useful fader responsiveness.
const MAX_EMBEDDED_SCRIPT_RUNS_PER_SECOND: usize = 60;
const TRANSLATION_ACTION_WINDOW: Duration = Duration::from_secs(1);

fn reserve_translation_action_budget(
    launches: &mut VecDeque<Instant>,
    now: Instant,
    maximum: usize,
) -> bool {
    while launches
        .front()
        .map(|started| now.saturating_duration_since(*started) >= TRANSLATION_ACTION_WINDOW)
        .unwrap_or(false)
    {
        launches.pop_front();
    }
    if launches.len() >= maximum {
        return false;
    }
    launches.push_back(now);
    true
}

fn translation_script_launch_allowed(state: &AppState) -> bool {
    state
        .translation_script_launches
        .lock()
        .map(|mut launches| {
            reserve_translation_action_budget(
                &mut launches,
                Instant::now(),
                MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND,
            )
        })
        .unwrap_or(false)
}

fn embedded_script_run_allowed(state: &AppState) -> bool {
    state
        .embedded_script_runs
        .lock()
        .map(|mut runs| {
            reserve_translation_action_budget(
                &mut runs,
                Instant::now(),
                MAX_EMBEDDED_SCRIPT_RUNS_PER_SECOND,
            )
        })
        .unwrap_or(false)
}

#[path = "runtime_midi/actions.rs"]
mod actions;
#[path = "runtime_midi/aux_controls.rs"]
mod aux_controls;
#[path = "runtime_midi/key_actions.rs"]
mod key_actions;
#[path = "runtime_midi/learn.rs"]
mod learn;

struct TranslationSequenceGuard {
    running: std::sync::Arc<
        std::sync::Mutex<HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>>,
    >,
    id: String,
    token: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl Drop for TranslationSequenceGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.running.lock() {
            let is_current = active
                .get(&self.id)
                .map(|token| std::sync::Arc::ptr_eq(token, &self.token))
                .unwrap_or(false);
            if is_current {
                active.remove(&self.id);
            }
        }
    }
}

fn send_immediate_button_light_feedback(
    state: &AppState,
    binding: &model::Binding,
    value: f32,
    context: &'static str,
) {
    feedback::send_button_light_feedback_to_binding(
        state,
        binding,
        FeedbackSendOptions {
            value,
            silent: false,
            force_hardware_feedback: true,
            context,
        },
    );
}

fn emit_macro_button_feedback(
    state: &AppState,
    app: &AppHandle,
    binding: &model::Binding,
    key: &BindingKey,
    input_active: bool,
) {
    let input_value = if input_active { 1.0 } else { 0.0 };
    let feedback_value = state
        .button_light_feedback_value(binding, Some(input_active), None)
        .unwrap_or(input_value);

    if !input_active {
        update_activity_button_light_hold_feedback(state, binding, key.clone(), false);
    }

    state.set_binding_action_value(key, feedback_value);
    send_immediate_button_light_feedback(state, binding, feedback_value, "macro_button");

    if input_active {
        update_activity_button_light_hold_feedback(state, binding, key.clone(), true);
    } else {
        schedule_button_light_feedback_resend(state, binding, key);
    }

    let _ = app.emit(
        "volume_update",
        serde_json::json!({
            "target": model::BindingTarget::Macro,
            "volume": feedback_value,
            "binding_id": binding.id,
            "source": "macro_feedback",
        }),
    );
}

fn resolve_integration_button_event(
    state: &AppState,
    key: &BindingKey,
    binding: &model::Binding,
    event: &MidiEvent,
) -> Option<&'static str> {
    let input_active = event.value > 0;
    match binding.mute_behavior.clone() {
        model::MuteBehavior::ToggleOnPress => Some(if input_active { "press" } else { "release" }),
        model::MuteBehavior::SetFromValue => {
            let previous = state
                .last_mute_input_active
                .lock()
                .ok()
                .and_then(|inputs| inputs.get(key).copied());
            if let Ok(mut inputs) = state.last_mute_input_active.lock() {
                inputs.insert(key.clone(), input_active);
            }
            let changed = previous
                .map(|prev| prev != input_active)
                .unwrap_or(input_active);
            if changed {
                Some(if input_active { "press" } else { "release" })
            } else {
                None
            }
        }
    }
}

fn send_osc_float(host: &str, port: u16, address: &str, value: f32) -> Result<(), String> {
    use std::net::UdpSocket;
    let address = address.trim();
    if !address.starts_with('/') || address.len() > 1024 || address.contains('\0') {
        return Err("OSC address must begin with '/' and be at most 1024 bytes".into());
    }
    if host.trim().is_empty() || port == 0 {
        return Err("OSC destination host and port are required".into());
    }
    fn padded(value: &[u8], output: &mut Vec<u8>) {
        output.extend_from_slice(value);
        output.push(0);
        while !output.len().is_multiple_of(4) {
            output.push(0);
        }
    }
    let mut packet = Vec::with_capacity(address.len() + 12);
    padded(address.as_bytes(), &mut packet);
    padded(b",f", &mut packet);
    packet.extend_from_slice(&value.to_be_bytes());
    let socket = UdpSocket::bind("0.0.0.0:0").map_err(|error| error.to_string())?;
    socket
        .send_to(&packet, (host.trim(), port))
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn translation_focused_application(state: &AppState) -> Option<String> {
    if let Ok(cache) = state.translation_focus_cache.lock() {
        if let Some((name, checked_at)) = cache.as_ref() {
            if checked_at.elapsed() < Duration::from_millis(100) {
                return name.clone();
            }
        }
    }
    let name = crate::app_state::focused_application_name();
    if let Ok(mut cache) = state.translation_focus_cache.lock() {
        *cache = Some((name.clone(), Instant::now()));
    }
    name
}

fn translation_app_is_running(state: &AppState, executable: &str) -> bool {
    let key = executable.trim().to_ascii_lowercase();
    if let Ok(cache) = state.translation_app_cache.lock() {
        if let Some((running, checked_at)) = cache.get(&key) {
            if checked_at.elapsed() < Duration::from_millis(500) {
                return *running;
            }
        }
    }
    let running = crate::app_state::application_is_running(executable);
    if let Ok(mut cache) = state.translation_app_cache.lock() {
        cache.insert(key, (running, Instant::now()));
        if cache.len() > 128 {
            cache.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(5));
        }
    }
    running
}

fn reset_translation_input_baseline(translation: &model::MidiTranslation, state: &AppState) {
    if let Ok(mut values) = state.translation_last_input_values.lock() {
        values.remove(&translation.id);
    }
}

/// Cancel an in-flight key chain when its translation becomes ineligible or
/// its profile is replaced. The worker checks this flag between every keypress
/// and during waits, so cancellation does not have to wait for a long delay.
fn cancel_translation_sequence(translation_id: &str, state: &AppState) {
    let token = state
        .running_translation_sequences
        .lock()
        .ok()
        .and_then(|mut running| running.remove(translation_id));
    if let Some(token) = token {
        token.store(true, std::sync::atomic::Ordering::Release);
    }
}

fn wait_for_translation_sequence_delay(delay: Duration, cancelled: &std::sync::atomic::AtomicBool) {
    let mut remaining = delay;
    while !remaining.is_zero() && !cancelled.load(std::sync::atomic::Ordering::Acquire) {
        let slice = remaining.min(Duration::from_millis(10));
        std::thread::sleep(slice);
        remaining = remaining.saturating_sub(slice);
    }
}

/// Track each translation that currently owns a held mouse button. The OS receives
/// transitions only when ownership changes between zero and one-or-more, so one
/// fader cannot release a button that another fader is still holding.
fn update_mouse_button_owners(
    owners: &mut std::collections::HashSet<String>,
    owner: &str,
    pressed: bool,
) -> Option<bool> {
    let was_held = !owners.is_empty();
    if pressed {
        owners.insert(owner.to_string());
    } else {
        owners.remove(owner);
    }
    let is_held = !owners.is_empty();
    (was_held != is_held).then_some(is_held)
}

fn set_translation_mouse_button_hold(
    state: &AppState,
    translation_id: &str,
    button: model::MouseButton,
    pressed: bool,
) {
    let Ok(mut holds) = state.mouse_button_holds.lock() else {
        return;
    };
    let owners = holds.entry(button).or_default();
    let transition = update_mouse_button_owners(owners, translation_id, pressed);
    if owners.is_empty() {
        holds.remove(&button);
    }
    if let Some(is_held) = transition {
        crate::runtime_helpers::send_mouse_button(button, is_held);
    }
}

fn release_translation_action_holds(translation: &model::MidiTranslation, state: &AppState) {
    cancel_translation_sequence(&translation.id, state);
    let Some(mut values) = state.translation_last_bands.lock().ok() else {
        return;
    };
    match &translation.action {
        model::TranslationAction::MouseButton { button, .. } => {
            let key = format!("{}:mouse-button", translation.id);
            if values.remove(&key).unwrap_or(0) != 0 {
                set_translation_mouse_button_hold(state, &translation.id, *button, false);
            }
        }
        model::TranslationAction::KeyHold { keys, .. } => {
            let key = format!("{}:key-hold", translation.id);
            if values.remove(&key).unwrap_or(0) != 0 {
                crate::runtime_helpers::send_key_chord_state(keys, false);
            }
        }
        model::TranslationAction::KeyChord {
            keys,
            stroke_type,
            hold_mode,
            ..
        } => {
            let state_suffix = match stroke_type {
                model::KeyStrokeType::Down => Some("key-down"),
                model::KeyStrokeType::Hold if *hold_mode == model::KeyHoldMode::Match => {
                    Some("key-hold-match")
                }
                model::KeyStrokeType::Hold if *hold_mode == model::KeyHoldMode::Toggle => {
                    Some("key-hold-toggle")
                }
                _ => None,
            };
            if let Some(suffix) = state_suffix {
                let key = format!("{}:{}", translation.id, suffix);
                if values.remove(&key).unwrap_or(0) != 0 {
                    crate::translation_key_input::send_translation_key_state(keys, false);
                }
            }
        }
        model::TranslationAction::MidiNote {
            device_id,
            channel,
            note,
            ..
        } => {
            let key = format!("{}:midi-note", translation.id);
            if values.remove(&key).unwrap_or(0) != 0 && *channel < 16 && *note < 128 {
                let message = [0x80 | *channel, *note, 0];
                if let Ok(mut midi) = state.midi.lock() {
                    let _ = midi.send_translation_message(device_id, &message);
                }
            }
        }
        _ => {}
    }
    for suffix in [
        "active",
        "key-up-active",
        "macro",
        "program-change",
        "sysex",
        "wheel",
        "move",
        "move-trigger",
        "mouse-click",
    ] {
        values.remove(&format!("{}:{}", translation.id, suffix));
    }
    values.remove(&translation.id);
}

/// A MIDI value mismatch ends Match holds, but Down and Toggle intentionally
/// remain latched until an explicit Up stroke or profile/scope cleanup.
fn release_translation_action_on_input_miss(
    translation: &model::MidiTranslation,
    state: &AppState,
) {
    match &translation.action {
        model::TranslationAction::KeyChord {
            stroke_type: model::KeyStrokeType::Down,
            ..
        }
        | model::TranslationAction::KeyChord {
            stroke_type: model::KeyStrokeType::Hold,
            hold_mode: model::KeyHoldMode::Toggle | model::KeyHoldMode::Duration,
            ..
        } => {}
        _ => release_translation_action_holds(translation, state),
    }
}

fn release_translation_holds(translation: &model::MidiTranslation, state: &AppState) {
    reset_translation_input_baseline(translation, state);
    release_translation_action_holds(translation, state);
}

fn disabled_folder_translation_ids(
    folders: &[model::MidiTranslationFolder],
) -> std::collections::HashSet<&str> {
    folders
        .iter()
        .filter(|folder| !folder.enabled)
        .flat_map(|folder| folder.translation_ids.iter().map(String::as_str))
        .collect()
}

pub(crate) fn release_profile_translation_holds(profile: &model::Profile, state: &AppState) {
    for translation in &profile.translations {
        release_translation_holds(translation, state);
    }
}

/// Release stateful outputs when an application-specific translation becomes
/// ineligible, even if the MIDI device stops sending events while a control is held.
pub(crate) fn refresh_translation_scope_holds(state: &AppState) {
    use model::{AppCondition, TranslationScope};

    let snapshot = state
        .active_profile
        .lock()
        .ok()
        .and_then(|active| active.clone());
    let Some(snapshot) = snapshot else {
        return;
    };
    let profile = snapshot.profile();
    let disabled_translation_ids = disabled_folder_translation_ids(&profile.translation_folders);

    let focused = {
        let cached = state
            .translation_focus_cache
            .lock()
            .ok()
            .and_then(|cache| cache.clone());
        match cached {
            Some((name, checked_at)) if checked_at.elapsed() < Duration::from_millis(100) => name,
            _ => {
                let name = crate::app_state::focused_application_name();
                if let Ok(mut cache) = state.translation_focus_cache.lock() {
                    *cache = Some((name.clone(), Instant::now()));
                }
                name
            }
        }
    };

    for translation in &profile.translations {
        let matches_scope = match &translation.scope {
            TranslationScope::Global => true,
            TranslationScope::Application {
                executable,
                condition: AppCondition::Focused,
            } => {
                let expected = std::path::Path::new(executable.trim())
                    .file_stem()
                    .and_then(|value| value.to_str())
                    .unwrap_or(executable.trim())
                    .trim_end_matches(".exe");
                focused
                    .as_deref()
                    .map(|name| name.eq_ignore_ascii_case(expected))
                    .unwrap_or(false)
            }
            TranslationScope::Application {
                executable,
                condition,
            } => {
                let key = executable.trim().to_ascii_lowercase();
                let cached = state
                    .translation_app_cache
                    .lock()
                    .ok()
                    .and_then(|cache| cache.get(&key).copied());
                let running = match cached {
                    Some((running, checked_at))
                        if checked_at.elapsed() < Duration::from_millis(500) =>
                    {
                        running
                    }
                    _ => {
                        let running = crate::app_state::application_is_running(executable);
                        if let Ok(mut cache) = state.translation_app_cache.lock() {
                            cache.insert(key, (running, Instant::now()));
                            if cache.len() > 128 {
                                cache.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(5));
                            }
                        }
                        running
                    }
                };
                match condition {
                    AppCondition::Running => running,
                    AppCondition::NotRunning => !running,
                    AppCondition::Focused => unreachable!(),
                }
            }
        };
        if !translation.enabled
            || disabled_translation_ids.contains(translation.id.as_str())
            || !matches_scope
        {
            release_translation_holds(translation, state);
        }
    }
}

/// Event-like actions (hotkeys, clicks, macros, and one-shot MIDI messages)
/// behave differently from continuous fader mappings: when a raw-value filter
/// is configured, every matching incoming MIDI message is a trigger, including
/// repeated messages carrying the same value. Unfiltered continuous mappings
/// retain the legacy rising-edge behavior to avoid key-spam from a moving fader.
fn should_trigger_translation_event(
    value_match: &model::MidiValueMatch,
    active: bool,
    was_active: bool,
) -> bool {
    active && (!value_match.is_any() || !was_active)
}

fn cooldown_has_elapsed(last_run: Option<Instant>, now: Instant, cooldown: Duration) -> bool {
    cooldown.is_zero()
        || last_run
            .map(|last| now.saturating_duration_since(last) >= cooldown)
            .unwrap_or(true)
}

fn translation_cooldown_allows(translation: &model::MidiTranslation, state: &AppState) -> bool {
    let cooldown = Duration::from_millis(translation.cooldown_ms as u64);
    if cooldown.is_zero() {
        return true;
    }
    let now = Instant::now();
    let Ok(mut last_runs) = state.translation_cooldown_last_run.lock() else {
        return false;
    };
    if !cooldown_has_elapsed(last_runs.get(&translation.id).copied(), now, cooldown) {
        return false;
    }
    last_runs.insert(translation.id.clone(), now);
    // Bound stale rule IDs after profile edits/imports without adding work to
    // the common zero-cooldown path.
    if last_runs.len() > 4096 {
        last_runs
            .retain(|_, last| now.saturating_duration_since(*last) < Duration::from_secs(3600));
    }
    true
}

fn apply_profile_translations(
    profile: &model::Profile,
    state: &AppState,
    app: &AppHandle,
    event: &MidiEvent,
) -> bool {
    use model::{AppCondition, TranslationAction, TranslationScope};
    let focused = translation_focused_application(state);
    let disabled_translation_ids = disabled_folder_translation_ids(&profile.translation_folders);
    for translation in &profile.translations {
        if !translation.enabled || disabled_translation_ids.contains(translation.id.as_str()) {
            release_translation_holds(translation, state);
            continue;
        }
        if !translation.matches_event(event) {
            continue;
        }
        let scope_matches = match &translation.scope {
            TranslationScope::Global => true,
            TranslationScope::Application {
                executable,
                condition: AppCondition::Focused,
            } => {
                let expected = std::path::Path::new(executable.trim())
                    .file_stem()
                    .and_then(|v| v.to_str())
                    .unwrap_or(executable.trim())
                    .trim_end_matches(".exe");
                focused
                    .as_deref()
                    .map(|v| v.eq_ignore_ascii_case(expected))
                    .unwrap_or(false)
            }
            TranslationScope::Application {
                executable,
                condition: AppCondition::Running,
            } => translation_app_is_running(state, executable),
            TranslationScope::Application {
                executable,
                condition: AppCondition::NotRunning,
            } => !translation_app_is_running(state, executable),
        };
        if !scope_matches {
            release_translation_holds(translation, state);
            continue;
        }
        // Direction filtering is evaluated against the raw MIDI value, not the
        // normalized output. This keeps increase/decrease semantics stable when
        // the user reverses output ranges or applies a nonlinear fader curve.
        let raw_value = event.value_14.unwrap_or(event.value as u16);
        let previous_raw = state
            .translation_last_input_values
            .lock()
            .ok()
            .and_then(|mut values| values.insert(translation.id.clone(), raw_value));
        let previous_normalized_value =
            if matches!(&translation.action, TranslationAction::Script { .. }) {
                previous_raw.map(|previous| {
                    let mut previous_event = event.clone();
                    if previous_event.value_14.is_some() {
                        previous_event.value_14 = Some(previous);
                    } else {
                        previous_event.value = previous.min(127) as u8;
                    }
                    translation.normalized_value(&previous_event)
                })
            } else {
                None
            };
        if !translation.input.direction.matches(previous_raw, raw_value) {
            continue;
        }
        let value_matches = translation.value_match.matches(raw_value);
        if !value_matches {
            // A value-filtered rule must release any held output when its input
            // leaves the configured value/range, without discarding the raw-value
            // baseline used by direction filters.
            release_translation_action_on_input_miss(translation, state);
            continue;
        }
        let value = translation.normalized_value(event);
        let trigger_value = if translation.value_match.is_any() {
            value
        } else {
            1.0
        };
        match &translation.action {
            TranslationAction::KeyHold { keys, threshold } => {
                let active = trigger_value >= threshold.clamp(0.0, 1.0);
                let previous = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:key-hold", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) != 0;
                        map.insert(key, if active { 1 } else { 0 });
                        previous
                    })
                    .unwrap_or(false);
                if active != previous
                    && (!active || translation_cooldown_allows(translation, state))
                {
                    crate::runtime_helpers::send_key_chord_state(keys, active);
                }
            }
            TranslationAction::KeyChord { .. } => {
                key_actions::apply_key_chord_action(translation, profile, state, trigger_value);
            }
            TranslationAction::KeySequence { steps } => {
                let active = trigger_value >= 0.5;
                let should_run = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:active", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) == 1;
                        map.insert(key, if active { 1 } else { 0 });
                        should_trigger_translation_event(&translation.value_match, active, previous)
                    })
                    .unwrap_or(false);
                if should_run && translation_cooldown_allows(translation, state) {
                    // A fast fader/button can produce another rising edge before a
                    // sequence finishes. Keep one sequence per translation active so
                    // key chains do not interleave unpredictably.
                    let sequence_id = translation.id.clone();
                    let running = state.running_translation_sequences.clone();
                    let cancellation =
                        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                    let accepted = running
                        .lock()
                        .map(|mut active| {
                            if active.contains_key(&sequence_id) {
                                false
                            } else {
                                active.insert(sequence_id.clone(), cancellation.clone());
                                true
                            }
                        })
                        .unwrap_or(false);
                    if accepted {
                        let steps = steps.clone();
                        let worker_cancel = cancellation.clone();
                        let spawn_result = std::thread::Builder::new()
                            .name(format!("wolf-key-sequence-{}", sequence_id))
                            .spawn(move || {
                                let _guard = TranslationSequenceGuard {
                                    running,
                                    id: sequence_id,
                                    token: worker_cancel.clone(),
                                };
                                if worker_cancel.load(std::sync::atomic::Ordering::Acquire) {
                                    return;
                                }
                                if steps.iter().all(|step| step.delay_ms == 0) {
                                    // With no requested inter-step delay, emit every
                                    // down/up pair in one ordered SendInput array.
                                    crate::translation_key_queue::send_translation_key_sequence_now(
                                        &steps,
                                    );
                                    return;
                                }

                                let last_step = steps.len().saturating_sub(1);
                                for (index, step) in steps.into_iter().enumerate() {
                                    if worker_cancel.load(std::sync::atomic::Ordering::Acquire) {
                                        break;
                                    }
                                    crate::translation_key_queue::send_translation_hotkey_now(
                                        &step.keys,
                                    );
                                    if index < last_step {
                                        wait_for_translation_sequence_delay(
                                            Duration::from_millis(step.delay_ms as u64),
                                            &worker_cancel,
                                        );
                                    }
                                }
                            });
                        if spawn_result.is_err() {
                            if let Ok(mut active) = state.running_translation_sequences.lock() {
                                let is_current = active
                                    .get(&translation.id)
                                    .map(|token| std::sync::Arc::ptr_eq(token, &cancellation))
                                    .unwrap_or(false);
                                if is_current {
                                    active.remove(&translation.id);
                                }
                            }
                        }
                    }
                }
            }
            TranslationAction::ValueKeyBands { bands } => {
                let matched = bands
                    .iter()
                    .position(|band| value >= band.min && value <= band.max);
                let previous = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .and_then(|mut map| {
                        let prior = map.get(&translation.id).copied();
                        match matched {
                            Some(index) => {
                                map.insert(translation.id.clone(), index);
                            }
                            None => {
                                map.remove(&translation.id);
                            }
                        }
                        prior
                    });
                if let Some(index) = matched.filter(|index| Some(*index) != previous) {
                    if translation_cooldown_allows(translation, state) {
                        if let Some(band) = bands.get(index) {
                            crate::translation_key_queue::queue_translation_hotkey(&band.keys);
                        }
                    }
                }
            }
            TranslationAction::MouseWheel { axis, scale } => {
                let resolution = if event.value_14.is_some() {
                    16383.0
                } else {
                    127.0
                };
                let current = value * resolution;
                let previous = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .and_then(|mut map| {
                        let key = format!("{}:wheel", translation.id);
                        let previous = map.insert(key, current.round() as usize)? as f32;
                        Some(previous)
                    });
                if let Some(previous) = previous {
                    let delta = ((current - previous) * scale).round() as i32;
                    if delta != 0 && translation_cooldown_allows(translation, state) {
                        crate::runtime_helpers::send_mouse_wheel(*axis, delta);
                    }
                }
            }
            TranslationAction::MouseMove {
                mode,
                axis,
                scale,
                threshold,
            } => {
                let delta = if *mode == model::MouseMoveMode::Trigger {
                    let active = actions::mouse_move_trigger_active(
                        &translation.value_match,
                        trigger_value,
                        *threshold,
                    );
                    let should_move = state
                        .translation_last_bands
                        .lock()
                        .ok()
                        .map(|mut map| {
                            let key = format!("{}:move-trigger", translation.id);
                            let was_active = map.get(&key).copied().unwrap_or(0) != 0;
                            map.insert(key, if active { 1 } else { 0 });
                            should_trigger_translation_event(
                                &translation.value_match,
                                active,
                                was_active,
                            )
                        })
                        .unwrap_or(false);
                    if should_move {
                        actions::calculate_mouse_move_delta(*mode, value, None, *scale)
                    } else {
                        None
                    }
                } else {
                    let previous = if *mode == model::MouseMoveMode::Continuous {
                        state
                            .translation_last_bands
                            .lock()
                            .ok()
                            .and_then(|mut map| {
                                map.insert(
                                    format!("{}:move", translation.id),
                                    (value * 1_000_000.0) as usize,
                                )
                                .map(|v| v as f32 / 1_000_000.0)
                            })
                    } else {
                        if let Ok(mut map) = state.translation_last_bands.lock() {
                            map.remove(&format!("{}:move", translation.id));
                        }
                        None
                    };
                    actions::calculate_mouse_move_delta(*mode, value, previous, *scale)
                };
                if let Some(delta) = delta {
                    if translation_cooldown_allows(translation, state) {
                        crate::runtime_helpers::send_mouse_move(*axis, delta);
                    }
                }
            }
            TranslationAction::MousePosition { axis } => {
                if translation_cooldown_allows(translation, state) {
                    crate::runtime_helpers::send_mouse_position(*axis, value);
                }
            }
            TranslationAction::MouseClick { button, threshold } => {
                let active = trigger_value >= threshold.clamp(0.0, 1.0);
                let should_click = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:mouse-click", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) != 0;
                        map.insert(key, if active { 1 } else { 0 });
                        should_trigger_translation_event(&translation.value_match, active, previous)
                    })
                    .unwrap_or(false);
                if should_click && translation_cooldown_allows(translation, state) {
                    // Treat a click as a short-lived owner so it cannot release
                    // a button that another translation is currently holding.
                    let click_owner = format!("{}:click", translation.id);
                    set_translation_mouse_button_hold(state, &click_owner, *button, true);
                    set_translation_mouse_button_hold(state, &click_owner, *button, false);
                }
            }
            TranslationAction::MouseButton { button, threshold } => {
                let active = trigger_value >= threshold.clamp(0.0, 1.0);
                let previous = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:mouse-button", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) != 0;
                        map.insert(key, if active { 1 } else { 0 });
                        previous
                    })
                    .unwrap_or(false);
                if active != previous
                    && (!active || translation_cooldown_allows(translation, state))
                {
                    set_translation_mouse_button_hold(state, &translation.id, *button, active);
                }
            }
            TranslationAction::OscFloat {
                host,
                port,
                address,
            } => {
                if translation_cooldown_allows(translation, state) {
                    let _ = send_osc_float(host, *port, address, value);
                }
            }
            TranslationAction::MidiControlChange {
                device_id,
                channel,
                controller,
            } => {
                if *channel < 16
                    && *controller < 128
                    && translation_cooldown_allows(translation, state)
                {
                    let midi_value = (value.clamp(0.0, 1.0) * 127.0).round() as u8;
                    let message = [0xB0 | *channel, *controller, midi_value];
                    if let Ok(mut midi) = state.midi.lock() {
                        let _ = midi.send_translation_message(device_id, &message);
                    }
                }
            }
            TranslationAction::MidiPitchBend { device_id, channel } => {
                if *channel < 16 && translation_cooldown_allows(translation, state) {
                    let bend = (value.clamp(0.0, 1.0) * 16383.0).round() as u16;
                    let message = [
                        0xE0 | *channel,
                        (bend & 0x7F) as u8,
                        ((bend >> 7) & 0x7F) as u8,
                    ];
                    if let Ok(mut midi) = state.midi.lock() {
                        let _ = midi.send_translation_message(device_id, &message);
                    }
                }
            }
            TranslationAction::MidiProgramChange {
                device_id,
                channel,
                program,
                threshold,
            } => {
                let active = trigger_value >= threshold.clamp(0.0, 1.0);
                let should_send = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:program-change", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) != 0;
                        map.insert(key, if active { 1 } else { 0 });
                        should_trigger_translation_event(&translation.value_match, active, previous)
                    })
                    .unwrap_or(false);
                if should_send
                    && *channel < 16
                    && *program < 128
                    && translation_cooldown_allows(translation, state)
                {
                    let message = [0xC0 | *channel, *program];
                    if let Ok(mut midi) = state.midi.lock() {
                        let _ = midi.send_translation_message(device_id, &message);
                    }
                }
            }
            TranslationAction::MidiSysEx {
                device_id,
                bytes,
                threshold,
            } => {
                let active = trigger_value >= threshold.clamp(0.0, 1.0);
                let should_send = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:sysex", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) != 0;
                        map.insert(key, if active { 1 } else { 0 });
                        should_trigger_translation_event(&translation.value_match, active, previous)
                    })
                    .unwrap_or(false);
                // Keep a runtime guard for profiles loaded from older or externally edited files.
                let valid_packet = bytes.len() >= 2
                    && bytes.len() <= 1024
                    && bytes.first() == Some(&0xF0)
                    && bytes.last() == Some(&0xF7)
                    && bytes[1..bytes.len() - 1].iter().all(|byte| *byte <= 0x7F);
                if should_send && valid_packet && translation_cooldown_allows(translation, state) {
                    if let Ok(mut midi) = state.midi.lock() {
                        let _ = midi.send_translation_message(device_id, bytes);
                    }
                }
            }
            TranslationAction::MidiNote {
                device_id,
                channel,
                note,
                threshold,
            } => {
                if *channel < 16 && *note < 128 {
                    let active = trigger_value >= threshold.clamp(0.0, 1.0);
                    let previous = state
                        .translation_last_bands
                        .lock()
                        .ok()
                        .map(|mut map| {
                            let key = format!("{}:midi-note", translation.id);
                            let previous = map.get(&key).copied().unwrap_or(0) != 0;
                            map.insert(key, if active { 1 } else { 0 });
                            previous
                        })
                        .unwrap_or(false);
                    if active != previous
                        && (!active || translation_cooldown_allows(translation, state))
                    {
                        let velocity = if active {
                            (value.clamp(0.0, 1.0) * 127.0).round().max(1.0) as u8
                        } else {
                            0
                        };
                        let message = [
                            if active {
                                0x90 | *channel
                            } else {
                                0x80 | *channel
                            },
                            *note,
                            velocity,
                        ];
                        if let Ok(mut midi) = state.midi.lock() {
                            let _ = midi.send_translation_message(device_id, &message);
                        }
                    }
                }
            }
            TranslationAction::Macro {
                binding_id,
                threshold,
            } => {
                let active = trigger_value >= threshold.clamp(0.0, 1.0);
                let should_run = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:macro", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) != 0;
                        map.insert(key, if active { 1 } else { 0 });
                        should_trigger_translation_event(&translation.value_match, active, previous)
                    })
                    .unwrap_or(false);
                if should_run
                    && !binding_id.trim().is_empty()
                    && translation_cooldown_allows(translation, state)
                {
                    crate::binding_services::spawn_macro_binding(
                        app.clone(),
                        binding_id.clone(),
                        false,
                    );
                }
            }
            TranslationAction::Script { source } => {
                let should_run = state
                    .translation_action_last_run
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let now = Instant::now();
                        let allowed = map
                            .get(&translation.id)
                            .map(|last| now.duration_since(*last) >= Duration::from_millis(16))
                            .unwrap_or(true);
                        if allowed {
                            map.insert(translation.id.clone(), now);
                        }
                        allowed
                    })
                    .unwrap_or(false);
                // Keep embedded scripts responsive for continuous fader input
                // while bounding aggregate interpreter work to 60 runs/s.
                if should_run
                    && translation_cooldown_allows(translation, state)
                    && embedded_script_run_allowed(state)
                {
                    let raw_value = event.value_14.unwrap_or(event.value as u16);
                    if let Err(error) = crate::script_engine::run_translation_script(
                        source,
                        value,
                        previous_normalized_value,
                        raw_value,
                        event.channel,
                        event.controller,
                        &event.device_id,
                        &translation.id,
                        Some(state.midi.clone()),
                        false,
                    ) {
                        run_logger::warn(
                            "translations",
                            "embedded_script_failed",
                            &format!("translation_id={} error={}", translation.id, error),
                        );
                    }
                }
            }
            TranslationAction::ScriptCommand {
                executable,
                arguments,
                pass_value,
                pass_raw_value,
            } => {
                let executable = executable.trim();
                let should_run = state
                    .translation_action_last_run
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let now = Instant::now();
                        let allowed = map
                            .get(&translation.id)
                            .map(|last| now.duration_since(*last) >= Duration::from_millis(20))
                            .unwrap_or(true);
                        if allowed {
                            map.insert(translation.id.clone(), now);
                        }
                        allowed
                    })
                    .unwrap_or(false);
                // The per-translation cooldown prevents one control from
                // launching on every MIDI tick; this shared budget also caps
                // aggregate launches when many script mappings are active.
                if should_run
                    && !executable.is_empty()
                    && translation_cooldown_allows(translation, state)
                    && translation_script_launch_allowed(state)
                {
                    let raw_value = event.value_14.unwrap_or(event.value as u16);
                    let mut command = std::process::Command::new(executable);
                    for argument in arguments {
                        let expanded = argument
                            .replace("{value}", &format!("{value:.6}"))
                            .replace("{raw}", &raw_value.to_string())
                            .replace("{channel}", &event.channel.to_string())
                            .replace("{controller}", &event.controller.to_string())
                            .replace("{device}", &event.device_id);
                        command.arg(expanded);
                    }
                    if *pass_value {
                        command.arg(format!("{value:.6}"));
                    }
                    if *pass_raw_value {
                        command.arg(event.value_14.unwrap_or(event.value as u16).to_string());
                    }
                    if let Err(error) = command.spawn() {
                        run_logger::warn(
                            "translations",
                            "script_command_spawn_failed",
                            &format!(
                                "translation_id={} executable={} error={}",
                                translation.id, executable, error
                            ),
                        );
                    }
                }
            }
            TranslationAction::AutoHotkey { path } => {
                let active = trigger_value >= 0.5;
                let should_run = state
                    .translation_last_bands
                    .lock()
                    .ok()
                    .map(|mut map| {
                        let key = format!("{}:active", translation.id);
                        let previous = map.get(&key).copied().unwrap_or(0) == 1;
                        map.insert(key, if active { 1 } else { 0 });
                        should_trigger_translation_event(&translation.value_match, active, previous)
                    })
                    .unwrap_or(false);
                if should_run
                    && !path.trim().is_empty()
                    && translation_cooldown_allows(translation, state)
                {
                    let path = std::path::Path::new(path.trim());
                    if path.is_file() {
                        let _ = crate::runtime_helpers::open_path_with_shell_association(path);
                    }
                }
            }
        }
        if translation.consume_event {
            return true;
        }
    }
    false
}

#[derive(serde::Serialize)]
struct MappedMidiInput {
    profile: String,
    binding_id: String,
    button: bool,
    position: f32,
    toggle: Option<bool>,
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
    state: &AppState,
    app: &AppHandle,
    event: MidiEvent,
) -> Result<(), String> {
    let result = apply_midi_event_inner(state, app, event.clone());
    let mapped = if result.is_ok() {
        mapped_input_for_event(state, &event)
    } else {
        None
    };
    let _ = app.emit(
        "midi_event",
        &MidiEventMonitor {
            event: &event,
            mapped,
        },
    );
    result
}

fn mapped_input_for_event(state: &AppState, event: &MidiEvent) -> Option<MappedMidiInput> {
    let profile = state.active_profile.lock().ok()?.clone()?;
    if profile
        .midi_input_mutes
        .iter()
        .any(|mute| mute.matches_event(event))
    {
        return None;
    }

    let event_key = BindingKey::from_event(event);
    let allow_stale_device_fallback = state
        .midi
        .lock()
        .map(|midi| midi.active_route_count() <= 1)
        .unwrap_or(false);
    let binding = profile.find_binding(&event_key, allow_stale_device_fallback)?;
    if binding.normalized_targets_ref().is_empty() || !state.binding_has_available_target(binding) {
        return None;
    }
    let key = if event_key.device_id == binding.device_id {
        event_key
    } else {
        BindingKey::from_binding(binding)
    };
    let position = state
        .binding_state
        .lock()
        .ok()?
        .get(&key)
        .map(|input| input.last_value)?;
    let toggle = (binding.is_button_binding() && binding.uses_stateful_toggle_feedback())
        .then(|| state.binding_action_value(&key).map(|value| value > 0.5))
        .flatten();

    Some(MappedMidiInput {
        profile: profile.name.clone(),
        binding_id: binding.id.clone(),
        button: binding.is_button_binding(),
        position,
        toggle,
    })
}

fn apply_midi_event_inner(
    state: &AppState,
    app: &AppHandle,
    event: MidiEvent,
) -> Result<(), String> {
    if learn::handle_learn_event(state, &event)? {
        return Ok(());
    }

    let profile = match state
        .active_profile
        .lock()
        .map_err(|_| "Lock poisoned")?
        .clone()
    {
        Some(profile) => profile,
        None => return Ok(()),
    };
    if profile
        .midi_input_mutes
        .iter()
        .any(|mute| mute.matches_event(&event))
    {
        // Release any stateful translation output owned by this hardware input;
        // otherwise a muted fader could leave a synthetic key/button held down.
        for translation in &profile.translations {
            if translation.matches_event(&event) {
                release_translation_holds(translation, state);
            }
        }
        return Ok(());
    }

    // Modifiers intentionally operate on a private copy for general MIDI
    // translations. The established audio binding path below still receives
    // the original event, preserving existing volume/mute assignments.
    let mut translated_event = event.clone();
    let mut allow_translations = true;
    for modifier in &profile.midi_modifiers {
        if !modifier.apply(&mut translated_event) {
            allow_translations = false;
            break;
        }
    }
    if allow_translations && apply_profile_translations(&profile, state, app, &translated_event) {
        return Ok(());
    }
    let key = BindingKey::from_event(&event);
    let allow_stale_device_fallback = state
        .midi
        .lock()
        .map(|midi| midi.active_route_count() <= 1)
        .unwrap_or(false);
    let binding = match profile.find_binding(&key, allow_stale_device_fallback) {
        Some(binding) => binding,
        None => {
            aux_controls::handle_aux_or_unmatched(state, app, &profile, &key, &event)?;
            return Ok(());
        }
    };
    let targets = binding.normalized_targets_ref();
    if targets.is_empty() {
        run_logger::warn(
            "bindings",
            "binding_has_no_targets",
            &format!("binding_id={} action={:?}", binding.id, binding.action),
        );
        return Ok(());
    }
    if !state.binding_has_available_target(binding) {
        if binding.is_button_binding() {
            state.set_binding_action_value(&key, 0.0);
            send_immediate_button_light_feedback(state, binding, 0.0, "integration_unavailable");
        }
        run_logger::debug(
            "bindings",
            "binding_targets_unavailable",
            &format!("binding_id={} targets={}", binding.id, targets.len()),
        );
        return Ok(());
    }
    let event_value_14 = event
        .value_14
        .map(|value| value.to_string())
        .unwrap_or_else(|| "none".to_string());
    run_logger::debug(
        "bindings",
        "event_matched",
        &format!(
            "binding_id={} action={:?} targets={} device_id={} channel={} controller={} value={} value_14={} control_kind={:?} msg_type={:?}",
            binding.id,
            binding.action,
            targets.len(),
            event.device_id,
            event.channel,
            event.controller,
            event.value,
            event_value_14,
            binding.control_kind,
            binding.control.msg_type
        ),
    );

    let volume = {
        let mut states = state.binding_state.lock().map_err(|_| "Lock poisoned")?;
        let state = states.entry(key.clone()).or_default();
        apply_binding_midi_event(binding, &event, state)
    };

    let volume = match volume {
        Some(v) => v,
        None => return Ok(()),
    };

    if binding.is_button_binding()
        && targets
            .iter()
            .all(|target| matches!(target, model::BindingTarget::Unset))
    {
        let feedback_value = if event.value > 0 { 1.0 } else { 0.0 };
        state.set_binding_action_value(&key, feedback_value);
        send_immediate_button_light_feedback(state, binding, feedback_value, "unassigned_button");
        if event.value == 0 {
            schedule_button_light_feedback_resend(state, binding, &key);
        }
        run_logger::debug(
            "bindings",
            "unassigned_button_activity_feedback",
            &format!("binding_id={} value={}", binding.id, feedback_value),
        );
        return Ok(());
    }

    actions::trigger_supplemental_soundboard(state, app, binding, targets, &event);

    let has_macro_target = targets
        .iter()
        .any(|target| matches!(target, model::BindingTarget::Macro));
    if has_macro_target {
        if !binding.is_button_binding() {
            run_logger::warn(
                "bindings",
                "macro_non_button_ignored",
                &format!("binding_id={}", binding.id),
            );
            return Ok(());
        }

        let input_active = event.value > 0;
        if matches!(binding.action, model::BindingAction::Macro) {
            emit_macro_button_feedback(state, app, binding, &key, input_active);
        }
        if input_active {
            #[cfg(feature = "perf-audit")]
            crate::perf_audit::record_unverified_action();
            crate::binding_services::spawn_macro_binding(app.clone(), binding.id.clone(), false);
        }
        if matches!(binding.action, model::BindingAction::Macro) {
            if !input_active {
                run_logger::debug(
                    "bindings",
                    "macro_release_ignored",
                    &format!("binding_id={}", binding.id),
                );
            }
            return Ok(());
        }
        if !input_active {
            run_logger::debug(
                "bindings",
                "supplemental_macro_release_ignored",
                &format!("binding_id={}", binding.id),
            );
        }
    }

    if actions::handle_special_action(state, app, binding, targets, &event)? {
        return Ok(());
    }

    // Handle toggle mute action for button bindings
    if binding.action == model::BindingAction::ToggleMute {
        // Mark user activity to prevent stale feedback loop
        mark_binding_user_activity(state, &key);

        // On button release (value == 0), re-send current state to enforce latching check
        // This fixes controllers that turn off LED on release (momentary behavior)
        if handle_latched_button_release(state, binding, &key, &event) {
            run_logger::debug(
                "bindings",
                "toggle_mute_release_resend",
                &format!("binding_id={} device_id={}", binding.id, binding.device_id),
            );
            return Ok(());
        }

        let current_muted = state.current_binding_toggle_state(targets, &key);
        let Some(muted) =
            resolve_stateful_button_transition(state, binding, &key, &event, current_muted)
        else {
            return Ok(());
        };
        let outcome = binding_actions::execute_target_action(
            app,
            state,
            binding,
            &model::BindingAction::ToggleMute,
            if muted { 1.0 } else { 0.0 },
            binding_actions::ActionExecutionContext::local("bindings"),
        )?;

        if !outcome.applied() {
            run_logger::warn(
                "bindings",
                "toggle_mute_no_target_applied",
                &format!("binding_id={} targets={}", binding.id, targets.len()),
            );
            return Ok(());
        }

        if let Ok(mut last_update) = state.osd_last_update.lock() {
            *last_update = Some(Instant::now());
        }

        let feedback_value = state
            .button_light_feedback_value(binding, Some(event.value > 0), Some(muted))
            .unwrap_or(if muted { 1.0 } else { 0.0 });
        state.set_binding_action_value(&key, if muted { 1.0 } else { 0.0 });
        send_immediate_button_light_feedback(state, binding, feedback_value, "toggle_mute");

        actions::emit_mute_updates(state, app, binding, &outcome.applied_target_indices, muted);

        return Ok(());
    }

    if binding_actions::action_is_stateful_integration_toggle(&binding.action) {
        mark_binding_user_activity(state, &key);

        if handle_latched_button_release(state, binding, &key, &event) {
            return Ok(());
        }

        let current_enabled = state
            .binding_action_value(&key)
            .map(|value| value > 0.5)
            .unwrap_or(false);
        let Some(next_enabled) =
            resolve_stateful_button_transition(state, binding, &key, &event, current_enabled)
        else {
            return Ok(());
        };

        let any_applied = binding_actions::execute_target_action(
            app,
            state,
            binding,
            &binding.action,
            if next_enabled { 1.0 } else { 0.0 },
            binding_actions::ActionExecutionContext {
                integrations_only: true,
                ..binding_actions::ActionExecutionContext::local("bindings")
            },
        )?
        .applied();

        if !any_applied {
            run_logger::warn(
                "bindings",
                "stateful_integration_toggle_no_target_applied",
                &format!("binding_id={} targets={}", binding.id, targets.len()),
            );
            return Ok(());
        }

        let feedback_value = state
            .button_light_feedback_value(binding, Some(event.value > 0), Some(next_enabled))
            .unwrap_or(if next_enabled { 1.0 } else { 0.0 });
        state.set_binding_action_value(&key, if next_enabled { 1.0 } else { 0.0 });
        send_immediate_button_light_feedback(
            state,
            binding,
            feedback_value,
            "stateful_integration_toggle",
        );
        return Ok(());
    }

    if binding_actions::action_is_momentary_integration_action(&binding.action) {
        if event.value == 0 {
            let feedback_value = state
                .button_light_feedback_value(binding, Some(false), None)
                .unwrap_or(0.0);
            send_immediate_button_light_feedback(
                state,
                binding,
                feedback_value,
                "momentary_integration_release",
            );
            update_activity_button_light_hold_feedback(state, binding, key.clone(), false);
            schedule_button_light_feedback_resend(state, binding, &key);
            return Ok(());
        }

        let any_applied = binding_actions::execute_target_action(
            app,
            state,
            binding,
            &binding.action,
            1.0,
            binding_actions::ActionExecutionContext {
                integrations_only: true,
                ..binding_actions::ActionExecutionContext::local("bindings")
            },
        )?
        .applied();

        if !any_applied {
            run_logger::warn(
                "bindings",
                "momentary_integration_no_target_applied",
                &format!("binding_id={} targets={}", binding.id, targets.len()),
            );
            return Ok(());
        }

        let feedback_value = state
            .button_light_feedback_value(binding, Some(true), None)
            .unwrap_or(1.0);
        send_immediate_button_light_feedback(
            state,
            binding,
            feedback_value,
            "momentary_integration_press",
        );
        update_activity_button_light_hold_feedback(state, binding, key.clone(), true);
        return Ok(());
    }

    let integration_button_feedback_owned = binding.is_button_binding()
        && targets.iter().any(|target| {
            if let model::BindingTarget::Integration {
                integration_id,
                kind,
                data,
            } = target
            {
                binding_actions::integration_volume_button_action_kind(integration_id, kind, data)
                    .is_some()
            } else {
                false
            }
        });
    let button_event = if integration_button_feedback_owned {
        resolve_integration_button_event(state, &key, binding, &event)
    } else {
        None
    };
    let outcome = binding_actions::execute_target_action(
        app,
        state,
        binding,
        &model::BindingAction::Volume,
        volume,
        binding_actions::ActionExecutionContext {
            integrations_only: false,
            source: Some(if integration_button_feedback_owned {
                "midi_button"
            } else {
                "midi_fader"
            }),
            source_sequence: None,
            log_target: "bindings",
            midi_input: Some(binding_actions::MidiActionInput {
                active: event.value > 0,
                button_event,
            }),
        },
    )?;
    let integration_button_feedback_owned = outcome.integration_button_feedback_owned;
    let skipped_button_integration_event = outcome.skipped_button_integration_event;
    let applied_targets: Vec<_> = outcome
        .applied_target_indices
        .iter()
        .map(|index| &targets[*index])
        .collect();

    if applied_targets.is_empty() {
        if skipped_button_integration_event {
            return Ok(());
        }
        run_logger::warn(
            "bindings",
            "volume_no_target_applied",
            &format!("binding_id={} targets={}", binding.id, targets.len()),
        );
        return Ok(());
    }

    let button_light_feedback_value =
        state.button_light_feedback_value(binding, Some(event.value > 0), None);
    let primary_feedback_value = button_light_feedback_value.unwrap_or(volume);

    let input_active = event.value > 0;
    if !integration_button_feedback_owned && !input_active {
        update_activity_button_light_hold_feedback(state, binding, key.clone(), false);
    }

    if !integration_button_feedback_owned && button_light_feedback_value.is_none() {
        let output_key = feedback::binding_feedback_control_key(binding);
        if let Ok(mut feedback) = state.feedback_values.lock() {
            feedback.insert(key.clone(), primary_feedback_value);
            if output_key != key {
                feedback.insert(output_key, primary_feedback_value);
            }
        }
    }

    if let Ok(mut last_update) = state.osd_last_update.lock() {
        *last_update = Some(Instant::now());
    }

    if !integration_button_feedback_owned {
        if button_light_feedback_value.is_some() {
            send_immediate_button_light_feedback(
                state,
                binding,
                primary_feedback_value,
                "button_volume",
            );
        } else if binding.is_button_binding() {
            send_immediate_button_light_feedback(
                state,
                binding,
                primary_feedback_value,
                "button_volume_default",
            );
        } else if let Ok(mut midi) = state.midi.lock() {
            let _ = midi.with_forced_feedback(true, |midi| {
                midi.send_binding_feedback(binding, primary_feedback_value)
            });
        }
        if input_active {
            update_activity_button_light_hold_feedback(state, binding, key.clone(), true);
        } else if binding.is_button_binding() {
            schedule_button_light_feedback_resend(state, binding, &key);
        }
    }

    let settings_enabled = state
        .osd_settings
        .lock()
        .map(|settings| settings.enabled)
        .unwrap_or(true);
    let binding_primary_target = applied_targets.first().map(|target| (*target).clone());
    for target in applied_targets {
        let focus_session = if matches!(target, model::BindingTarget::Focus) {
            state.audio.focused_session().ok().flatten()
        } else {
            None
        };
        let payload = crate::binding_events::binding_event_payload(
            binding,
            &binding_primary_target,
            serde_json::json!({
              "target": target,
              "volume": volume,
              "focus_session": focus_session,
            }),
        );
        if !integration_button_feedback_owned {
            let _ = app.emit("volume_update", payload.clone());

            if settings_enabled {
                AppState::emit_osd_update(app, state, &payload, false);
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    #[cfg(test)]
    mod translation_cooldown_tests {
        use super::super::cooldown_has_elapsed;
        use std::time::{Duration, Instant};

        #[test]
        fn zero_cooldown_allows_every_matching_event() {
            let now = Instant::now();
            assert!(cooldown_has_elapsed(Some(now), now, Duration::ZERO));
        }

        #[test]
        fn cooldown_blocks_until_its_exact_boundary() {
            let start = Instant::now();
            let cooldown = Duration::from_millis(250);
            assert!(cooldown_has_elapsed(None, start, cooldown));
            assert!(!cooldown_has_elapsed(
                Some(start),
                start + Duration::from_millis(249),
                cooldown
            ));
            assert!(cooldown_has_elapsed(
                Some(start),
                start + cooldown,
                cooldown
            ));
        }
    }

    #[cfg(test)]
    mod mouse_button_hold_tests {
        use super::super::update_mouse_button_owners;
        use std::collections::HashSet;

        #[test]
        fn multiple_translations_share_a_held_mouse_button() {
            let mut owners = HashSet::new();
            assert_eq!(
                update_mouse_button_owners(&mut owners, "fader-x", true),
                Some(true)
            );
            assert_eq!(
                update_mouse_button_owners(&mut owners, "button-y", true),
                None
            );
            assert_eq!(
                update_mouse_button_owners(&mut owners, "fader-x", false),
                None
            );
            assert_eq!(
                update_mouse_button_owners(&mut owners, "button-y", false),
                Some(false)
            );
            assert!(owners.is_empty());
        }

        #[test]
        fn duplicate_press_and_unmatched_release_are_idempotent() {
            let mut owners = HashSet::new();
            assert_eq!(
                update_mouse_button_owners(&mut owners, "same", true),
                Some(true)
            );
            assert_eq!(update_mouse_button_owners(&mut owners, "same", true), None);
            assert_eq!(
                update_mouse_button_owners(&mut owners, "unknown", false),
                None
            );
            assert_eq!(
                update_mouse_button_owners(&mut owners, "same", false),
                Some(false)
            );
        }

        #[test]
        fn transient_click_owner_does_not_release_another_hold() {
            let mut owners = HashSet::new();
            assert_eq!(
                update_mouse_button_owners(&mut owners, "hold", true),
                Some(true)
            );
            assert_eq!(update_mouse_button_owners(&mut owners, "click", true), None);
            assert_eq!(
                update_mouse_button_owners(&mut owners, "click", false),
                None
            );
            assert_eq!(
                update_mouse_button_owners(&mut owners, "hold", false),
                Some(false)
            );
        }
    }

    #[cfg(test)]
    mod translation_sequence_cancellation_tests {
        use super::super::wait_for_translation_sequence_delay;
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        #[test]
        fn long_sequence_delay_is_interruptible() {
            let cancelled = Arc::new(AtomicBool::new(false));
            let worker_flag = cancelled.clone();
            let worker = std::thread::spawn(move || {
                wait_for_translation_sequence_delay(Duration::from_secs(5), &worker_flag);
            });
            std::thread::sleep(Duration::from_millis(30));
            let started = Instant::now();
            cancelled.store(true, std::sync::atomic::Ordering::Release);
            worker.join().expect("sequence delay worker should stop");
            assert!(started.elapsed() < Duration::from_millis(250));
        }

        #[test]
        fn zero_delay_returns_without_waiting() {
            let cancelled = AtomicBool::new(false);
            let started = Instant::now();
            wait_for_translation_sequence_delay(Duration::ZERO, &cancelled);
            assert!(started.elapsed() < Duration::from_millis(50));
        }
    }

    #[cfg(test)]
    mod translation_sequence_guard_tests {
        use super::super::TranslationSequenceGuard;
        use std::collections::HashMap;
        use std::sync::atomic::AtomicBool;
        use std::sync::{Arc, Mutex};

        #[test]
        fn completed_old_worker_does_not_remove_replacement_sequence() {
            let running = Arc::new(Mutex::new(HashMap::new()));
            let old_token = Arc::new(AtomicBool::new(false));
            let guard = TranslationSequenceGuard {
                running: running.clone(),
                id: "translation-1".to_string(),
                token: old_token.clone(),
            };
            let new_token = Arc::new(AtomicBool::new(false));
            {
                let mut active = running.lock().expect("sequence map lock");
                active.insert("translation-1".to_string(), new_token.clone());
            }
            drop(guard);
            let active = running.lock().expect("sequence map lock");
            assert!(active
                .get("translation-1")
                .map(|token| Arc::ptr_eq(token, &new_token))
                .unwrap_or(false));
        }
    }

    #[cfg(test)]
    mod translation_script_launch_budget_tests {
        use super::super::*;

        #[test]
        fn script_launch_budget_caps_aggregate_burst() {
            let start = Instant::now();
            let mut launches = VecDeque::new();
            for offset in 0..MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND {
                assert!(reserve_translation_action_budget(
                    &mut launches,
                    start + Duration::from_millis(offset as u64),
                    MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND,
                ));
            }
            assert!(!reserve_translation_action_budget(
                &mut launches,
                start + Duration::from_millis(500),
                MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND,
            ));
        }

        #[test]
        fn embedded_script_budget_allows_sixty_fader_updates_per_second() {
            let start = Instant::now();
            let mut runs = VecDeque::new();
            for _ in 0..MAX_EMBEDDED_SCRIPT_RUNS_PER_SECOND {
                assert!(reserve_translation_action_budget(
                    &mut runs,
                    start,
                    MAX_EMBEDDED_SCRIPT_RUNS_PER_SECOND,
                ));
            }
            assert!(!reserve_translation_action_budget(
                &mut runs,
                start,
                MAX_EMBEDDED_SCRIPT_RUNS_PER_SECOND,
            ));
        }

        #[test]
        fn script_launch_budget_refills_after_one_second() {
            let start = Instant::now();
            let mut launches = VecDeque::new();
            for _ in 0..MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND {
                assert!(reserve_translation_action_budget(
                    &mut launches,
                    start,
                    MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND,
                ));
            }
            assert!(reserve_translation_action_budget(
                &mut launches,
                start + TRANSLATION_ACTION_WINDOW,
                MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND,
            ));
            assert_eq!(launches.len(), 1);
        }
    }

    #[cfg(test)]
    mod translation_event_trigger_tests {
        use super::super::should_trigger_translation_event;
        use crate::model::MidiValueMatch;

        #[test]
        fn left_right_value_sets_trigger_for_every_matching_message_including_repeats() {
            let left_values = MidiValueMatch::OneOf { values: vec![0, 1] };
            let right_values = MidiValueMatch::OneOf {
                values: vec![126, 127],
            };
            let repeated_input = [0_u16, 0, 0, 1, 1, 1, 126, 127, 126, 1, 0];
            let mut left_was_active = false;
            let mut right_was_active = false;
            let mut left_fired = 0;
            let mut right_fired = 0;
            for raw in repeated_input {
                let left_active = left_values.matches(raw);
                if should_trigger_translation_event(&left_values, left_active, left_was_active) {
                    left_fired += 1;
                }
                left_was_active = left_active;

                let right_active = right_values.matches(raw);
                if should_trigger_translation_event(&right_values, right_active, right_was_active) {
                    right_fired += 1;
                }
                right_was_active = right_active;
            }
            assert_eq!(left_fired, 8);
            assert_eq!(right_fired, 3);
        }

        #[test]
        fn continuous_unfiltered_key_actions_remain_rising_edge_triggered() {
            let filter = MidiValueMatch::Any;
            assert!(should_trigger_translation_event(&filter, true, false));
            assert!(!should_trigger_translation_event(&filter, true, true));
            assert!(!should_trigger_translation_event(&filter, false, true));
            assert!(should_trigger_translation_event(&filter, true, false));
        }
    }
}

#[cfg(test)]
mod translation_folder_activation_tests {
    use super::*;

    #[test]
    fn disabled_folders_only_filter_their_assigned_actions() {
        let folders = vec![
            model::MidiTranslationFolder {
                id: "disabled".into(),
                name: "Disabled".into(),
                enabled: false,
                translation_ids: vec!["action-a".into(), "action-b".into()],
            },
            model::MidiTranslationFolder {
                id: "enabled".into(),
                name: "Enabled".into(),
                enabled: true,
                translation_ids: vec!["action-c".into()],
            },
        ];
        let disabled = disabled_folder_translation_ids(&folders);
        assert!(disabled.contains("action-a"));
        assert!(disabled.contains("action-b"));
        assert!(!disabled.contains("action-c"));
        assert!(!disabled.contains("unfiled-action"));
    }
}

#[cfg(test)]
mod mouse_move_mode_tests {
    use super::{actions, should_trigger_translation_event};
    use crate::model::{MidiValueMatch, MouseMoveMode};

    #[test]
    fn continuous_mode_preserves_proportional_fader_motion_in_both_directions() {
        assert_eq!(
            actions::calculate_mouse_move_delta(MouseMoveMode::Continuous, 0.5, Some(0.25), 120.0),
            Some(30)
        );
        assert_eq!(
            actions::calculate_mouse_move_delta(MouseMoveMode::Continuous, 0.25, Some(0.5), 120.0),
            Some(-30)
        );
        assert_eq!(
            actions::calculate_mouse_move_delta(MouseMoveMode::Continuous, 0.5, None, 120.0),
            None
        );
    }

    #[test]
    fn step_mode_emits_fixed_signed_pixels_for_each_matching_event() {
        for raw in [0.0, 1.0, 126.0, 127.0] {
            assert_eq!(
                actions::calculate_mouse_move_delta(MouseMoveMode::Step, raw, None, 8.0),
                Some(8)
            );
            assert_eq!(
                actions::calculate_mouse_move_delta(MouseMoveMode::Step, raw, Some(0.9), -8.0),
                Some(-8)
            );
        }
    }

    #[test]
    fn trigger_mode_uses_activation_edges_for_continuous_inputs_and_each_discrete_event() {
        let any = MidiValueMatch::Any;
        assert!(actions::mouse_move_trigger_active(&any, 0.8, 0.5));
        assert!(!actions::mouse_move_trigger_active(&any, 0.2, 0.5));
        assert!(should_trigger_translation_event(&any, true, false));
        assert!(!should_trigger_translation_event(&any, true, true));
        assert!(!should_trigger_translation_event(&any, false, true));

        let discrete = MidiValueMatch::OneOf {
            values: vec![0, 1, 126, 127],
        };
        assert!(
            actions::mouse_move_trigger_active(&discrete, 1.0 / 127.0, 0.5),
            "a discrete low value must trigger regardless of the continuous threshold"
        );
        assert!(should_trigger_translation_event(&discrete, true, false));
        assert!(should_trigger_translation_event(&discrete, true, true));
    }

    #[test]
    fn mouse_move_zero_or_non_finite_scale_emits_no_delta() {
        assert_eq!(
            actions::calculate_mouse_move_delta(MouseMoveMode::Step, 0.0, None, 0.0),
            None
        );
        assert_eq!(
            actions::calculate_mouse_move_delta(MouseMoveMode::Step, 0.0, None, f32::NAN),
            None
        );
    }
}
