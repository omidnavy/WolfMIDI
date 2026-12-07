use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

/// Hard upper bound for one macro run, including waits and repeat intervals.
const MACRO_MAX_RUNTIME: Duration = Duration::from_secs(300);

fn macro_admission_open(shutdown: &AtomicBool) -> bool {
    !shutdown.load(Ordering::Acquire)
}

fn macro_time_remaining(started: Instant) -> Option<Duration> {
    MACRO_MAX_RUNTIME.checked_sub(started.elapsed())
}

/// Sleep in short slices so shutdown can stop a macro without waiting for its
/// full user-configured delay. Returns false when cancellation was requested.
async fn macro_wait(duration: Duration, cancellation: &AtomicBool) -> bool {
    let deadline = tokio::time::Instant::now() + duration;
    loop {
        if cancellation.load(Ordering::Acquire) {
            return false;
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return true;
        }
        tokio::time::sleep((deadline - now).min(Duration::from_millis(10))).await;
    }
}

struct RunningMacroGuard {
    running: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    binding_id: String,
    cancellation: Arc<AtomicBool>,
}

impl RunningMacroGuard {
    fn try_start(state: &AppState, binding_id: &str) -> Option<Self> {
        let mut running = state.running_macros.lock().ok()?;
        // Check while holding the same registry lock used by shutdown cancellation.
        // This closes the race where MIDI input starts a new macro just after cleanup
        // has cancelled the workers that were already registered.
        if !macro_admission_open(&state.macros_shutdown) || running.contains_key(binding_id) {
            return None;
        }
        let cancellation = Arc::new(AtomicBool::new(false));
        running.insert(binding_id.to_string(), cancellation.clone());
        Some(Self {
            running: state.running_macros.clone(),
            binding_id: binding_id.to_string(),
            cancellation,
        })
    }
}

impl Drop for RunningMacroGuard {
    fn drop(&mut self) {
        if let Ok(mut running) = self.running.lock() {
            if running
                .get(&self.binding_id)
                .map(|active| Arc::ptr_eq(active, &self.cancellation))
                .unwrap_or(false)
            {
                running.remove(&self.binding_id);
            }
        }
    }
}

pub(super) fn action_can_run_from_command(action: &model::BindingAction) -> bool {
    matches!(
        action,
        model::BindingAction::Volume
            | model::BindingAction::ToggleMute
            | model::BindingAction::ToggleEffect
            | model::BindingAction::SetMainOutputDevice
            | model::BindingAction::SetDefaultDevice
            | model::BindingAction::FocusWindow
            | model::BindingAction::FullScreenshot
            | model::BindingAction::SnipScreenshot
            | model::BindingAction::ToggleScreenRecording
            | model::BindingAction::RunAutoHotkeyScript
            | model::BindingAction::Hotkey
            | model::BindingAction::OpenApplication
            | model::BindingAction::MediaPlayPause
            | model::BindingAction::MediaNextTrack
            | model::BindingAction::MediaPrevTrack
            | model::BindingAction::MediaStop
            | model::BindingAction::SwitchProfile
            | model::BindingAction::Macro
            | model::BindingAction::Soundboard
    )
}

pub(super) fn action_binding_from_macro_step(
    parent: &Binding,
    step: &model::MacroActionStep,
) -> Binding {
    let mut binding = parent.clone();
    binding.action = step.action.clone();
    binding.targets = step.targets.clone();
    binding.target = binding
        .targets
        .first()
        .cloned()
        .unwrap_or(model::BindingTarget::Unset);
    binding.hotkey = step.hotkey.clone();
    binding.open_application = step.open_application.clone();
    binding.autohotkey_script = step.autohotkey_script.clone();
    binding.macro_steps = Vec::new();
    binding
}

pub(super) fn resolve_macro_action_value(
    state: &AppState,
    parent: &Binding,
    action_binding: &Binding,
    step: &model::MacroActionStep,
) -> f32 {
    let state_value = step.state.clone();
    match action_binding.action {
        model::BindingAction::Volume => step.value.unwrap_or(1.0).clamp(0.0, 1.0),
        model::BindingAction::ToggleMute => match state_value {
            model::MacroActionState::On | model::MacroActionState::Mute => 1.0,
            model::MacroActionState::Off | model::MacroActionState::Unmute => 0.0,
            model::MacroActionState::Default | model::MacroActionState::Toggle => {
                let key = BindingKey::from_binding(parent);
                let current = state.current_binding_toggle_state(&action_binding.targets, &key);
                if current {
                    0.0
                } else {
                    1.0
                }
            }
        },
        model::BindingAction::ToggleEffect => match state_value {
            model::MacroActionState::Off | model::MacroActionState::Unmute => 0.0,
            model::MacroActionState::Default | model::MacroActionState::Toggle => {
                let key = BindingKey::from_binding(parent);
                let current = state
                    .binding_action_value(&key)
                    .map(|value| value > 0.5)
                    .unwrap_or(false);
                if current {
                    0.0
                } else {
                    1.0
                }
            }
            model::MacroActionState::On | model::MacroActionState::Mute => 1.0,
        },
        _ => step.value.unwrap_or(1.0).clamp(0.0, 1.0),
    }
}

pub(super) fn apply_action_binding_without_feedback(
    app: &AppHandle,
    state: &AppState,
    binding: &Binding,
    action: model::BindingAction,
    value: f32,
    source: Option<&str>,
    source_sequence: Option<u64>,
) -> Result<bool, String> {
    if !action_can_run_from_command(&action) || matches!(action, model::BindingAction::Macro) {
        run_logger::warn(
            "bindings_cmd",
            "macro_action_unsupported",
            &format!("binding_id={} action={:?}", binding.id, action),
        );
        return Ok(false);
    }

    if binding_actions::apply_special_button_action(app, binding, &action, value, "bindings_cmd") {
        return Ok(true);
    }

    binding_actions::execute_target_action(
        app,
        state,
        binding,
        &action,
        value,
        binding_actions::ActionExecutionContext {
            source,
            source_sequence,
            log_target: "bindings_cmd",
            midi_input: None,
            integrations_only: false,
        },
    )
    .map(|outcome| outcome.applied())
}

pub(super) fn macro_action_config_error(binding: &Binding) -> Option<String> {
    match binding.action {
        model::BindingAction::Hotkey => {
            let keys = binding
                .hotkey
                .as_ref()
                .map(|hotkey| hotkey.keys.len())
                .unwrap_or(0);
            if keys == 0 {
                Some("Hotkey is not configured".to_string())
            } else {
                None
            }
        }
        model::BindingAction::OpenApplication => {
            let path = binding
                .open_application
                .as_ref()
                .map(|mapping| mapping.path.trim())
                .unwrap_or("");
            if path.is_empty() {
                Some("Open Application path is not configured".to_string())
            } else if !Path::new(path).is_file() {
                Some(format!("Application not found: {}", path))
            } else {
                None
            }
        }
        model::BindingAction::RunAutoHotkeyScript => {
            let path = binding
                .autohotkey_script
                .as_ref()
                .map(|mapping| mapping.path.trim())
                .unwrap_or("");
            if path.is_empty() {
                Some("AutoHotkey script path is not configured".to_string())
            } else if !Path::new(path).is_file() {
                Some(format!("AutoHotkey script not found: {}", path))
            } else {
                None
            }
        }
        model::BindingAction::FocusWindow => {
            if binding_actions::binding_focus_target_name(binding).is_none() {
                Some("Focus Window target is not configured".to_string())
            } else {
                None
            }
        }
        _ => None,
    }
}

pub(super) async fn execute_macro_action_step(
    app: &AppHandle,
    state: &AppState,
    parent: &Binding,
    step: &model::MacroActionStep,
    source_sequence: u64,
) -> Result<(), String> {
    let action_binding = action_binding_from_macro_step(parent, step);
    if let Some(err) = macro_action_config_error(&action_binding) {
        return Err(err);
    }
    let value = resolve_macro_action_value(state, parent, &action_binding, step);
    let applied = apply_action_binding_without_feedback(
        app,
        state,
        &action_binding,
        action_binding.action.clone(),
        value,
        Some("macro"),
        Some(source_sequence),
    )?;

    if matches!(
        action_binding.action,
        model::BindingAction::ToggleMute | model::BindingAction::ToggleEffect
    ) {
        state.set_binding_action_value(&BindingKey::from_binding(parent), value);
    }

    if applied {
        Ok(())
    } else {
        Err(format!(
            "No target handled action {:?}",
            action_binding.action
        ))
    }
}

pub(super) async fn run_macro_binding(
    app: AppHandle,
    state: &AppState,
    binding: Binding,
    silent: bool,
) -> Result<(), String> {
    if !matches!(binding.action, model::BindingAction::Macro) {
        return Ok(());
    }

    let Some(guard) = RunningMacroGuard::try_start(state, &binding.id) else {
        run_logger::debug(
            "bindings_cmd",
            "macro_retrigger_ignored",
            &format!("binding_id={}", binding.id),
        );
        return Ok(());
    };

    let steps = model::normalize_macro_steps(&binding.macro_steps);
    if steps.is_empty() {
        run_logger::warn(
            "bindings_cmd",
            "macro_empty",
            &format!("binding_id={}", binding.id),
        );
        return Ok(());
    }

    let cancellation = guard.cancellation.clone();
    let mut failures: Vec<String> = Vec::new();
    let started = Instant::now();
    let mut budget_exhausted = false;
    let mut sequence = 0_u64;
    for (index, step) in steps.iter().enumerate() {
        if cancellation.load(Ordering::Acquire) {
            run_logger::info(
                "bindings_cmd",
                "macro_cancelled",
                &format!("binding_id={}", binding.id),
            );
            break;
        }
        if macro_time_remaining(started).is_none() {
            budget_exhausted = true;
            failures.push(format!(
                "Macro exceeded its 5-minute execution limit before step {}",
                index + 1
            ));
            break;
        }
        sequence += 1;
        match step {
            model::MacroStep::Action(action_step) => {
                if let Err(err) =
                    execute_macro_action_step(&app, state, &binding, action_step, sequence).await
                {
                    run_logger::warn(
                        "bindings_cmd",
                        "macro_step_failed",
                        &format!("binding_id={} step={} error={}", binding.id, index + 1, err),
                    );
                    failures.push(format!("Step {}: {}", index + 1, err));
                }
            }
            model::MacroStep::Wait { duration_ms } => {
                let requested = Duration::from_millis((*duration_ms).min(model::MACRO_MAX_WAIT_MS));
                let remaining = macro_time_remaining(started).unwrap_or_default();
                let sleep_for = requested.min(remaining);
                if !macro_wait(sleep_for, &cancellation).await {
                    run_logger::info(
                        "bindings_cmd",
                        "macro_cancelled",
                        &format!("binding_id={}", binding.id),
                    );
                    break;
                }
                if sleep_for < requested {
                    budget_exhausted = true;
                    failures.push(
                        "Macro exceeded its 5-minute execution limit during a wait".to_string(),
                    );
                    break;
                }
            }
            model::MacroStep::Parallel { steps } => {
                let futures = steps.iter().enumerate().map(|(child_index, action_step)| {
                    let child_sequence = sequence + child_index as u64;
                    execute_macro_action_step(&app, state, &binding, action_step, child_sequence)
                });
                for (child_index, result) in join_all(futures).await.into_iter().enumerate() {
                    if let Err(err) = result {
                        run_logger::warn(
                            "bindings_cmd",
                            "macro_parallel_step_failed",
                            &format!(
                                "binding_id={} step={} child={} error={}",
                                binding.id,
                                index + 1,
                                child_index + 1,
                                err
                            ),
                        );
                        failures.push(format!("Step {}.{}: {}", index + 1, child_index + 1, err));
                    }
                }
                sequence += steps.len() as u64;
            }
            model::MacroStep::Repeat {
                times,
                interval_ms,
                steps,
            } => {
                let repeat_count = (*times).clamp(1, model::MACRO_MAX_REPEAT_COUNT);
                for iteration in 0..repeat_count {
                    if cancellation.load(Ordering::Acquire) {
                        break;
                    }
                    if macro_time_remaining(started).is_none() {
                        budget_exhausted = true;
                        failures.push(format!(
                            "Macro exceeded its 5-minute execution limit during repeat step {}",
                            index + 1
                        ));
                        break;
                    }
                    for (child_index, action_step) in steps.iter().enumerate() {
                        if cancellation.load(Ordering::Acquire) {
                            break;
                        }
                        if macro_time_remaining(started).is_none() {
                            budget_exhausted = true;
                            failures.push(format!(
                                "Macro exceeded its 5-minute execution limit during repeat step {}",
                                index + 1
                            ));
                            break;
                        }
                        sequence += 1;
                        if let Err(err) =
                            execute_macro_action_step(&app, state, &binding, action_step, sequence)
                                .await
                        {
                            run_logger::warn(
                                "bindings_cmd",
                                "macro_repeat_step_failed",
                                &format!(
                                    "binding_id={} step={} iteration={} child={} error={}",
                                    binding.id,
                                    index + 1,
                                    iteration + 1,
                                    child_index + 1,
                                    err
                                ),
                            );
                            failures.push(format!(
                                "Step {} iteration {}.{}: {}",
                                index + 1,
                                iteration + 1,
                                child_index + 1,
                                err
                            ));
                        }
                    }
                    if budget_exhausted {
                        break;
                    }
                    if iteration + 1 < repeat_count && *interval_ms > 0 {
                        let requested = Duration::from_millis(
                            (*interval_ms).min(model::MACRO_MAX_REPEAT_INTERVAL_MS),
                        );
                        let remaining = macro_time_remaining(started).unwrap_or_default();
                        let sleep_for = requested.min(remaining);
                        if !macro_wait(sleep_for, &cancellation).await {
                            run_logger::info(
                                "bindings_cmd",
                                "macro_cancelled",
                                &format!("binding_id={}", binding.id),
                            );
                            break;
                        }
                        if sleep_for < requested {
                            budget_exhausted = true;
                            failures.push("Macro exceeded its 5-minute execution limit during a repeat interval".to_string());
                            break;
                        }
                    }
                }
            }
        }
    }

    if budget_exhausted {
        run_logger::warn(
            "bindings_cmd",
            "macro_runtime_limit_reached",
            &format!("binding_id={} limit_seconds=300", binding.id),
        );
    }

    if !failures.is_empty() {
        let _ = app.emit(
            "binding_action_error",
            serde_json::json!({
                "reason": "macro_completed_with_warnings",
                "binding_id": binding.id,
                "title": "Macro Completed with Warnings",
                "message": format!("{} macro step(s) failed. Check the logs for details.", failures.len()),
                "silent": silent,
            }),
        );
    }

    Ok(())
}

pub fn spawn_macro_binding(app: AppHandle, binding_id: String, silent: bool) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let binding = {
            let profile_guard = match state.active_profile.lock() {
                Ok(profile) => profile,
                Err(_) => return,
            };
            let Some(profile) = profile_guard.as_ref() else {
                return;
            };
            match profile
                .bindings
                .iter()
                .find(|binding| binding.id == binding_id)
            {
                Some(binding) => binding.clone(),
                None => return,
            }
        };
        if let Err(err) = run_macro_binding(app.clone(), &state, binding, silent).await {
            run_logger::warn(
                "bindings_cmd",
                "macro_spawn_failed",
                &format!("binding_id={} error={}", binding_id, err),
            );
        }
    });
}

#[cfg(test)]
mod macro_runtime_budget_tests {
    use super::*;

    #[test]
    fn shutdown_latch_rejects_new_macro_admission() {
        let shutdown = AtomicBool::new(false);
        assert!(macro_admission_open(&shutdown));
        shutdown.store(true, Ordering::Release);
        assert!(!macro_admission_open(&shutdown));
    }

    #[test]
    fn runtime_budget_is_finite_and_decreases() {
        let started = Instant::now();
        let remaining = macro_time_remaining(started).expect("fresh macro has budget");
        assert!(remaining <= Duration::from_secs(300));
        assert!(remaining > Duration::from_secs(0));
    }

    #[tokio::test]
    async fn macro_wait_returns_promptly_after_cancellation() {
        let cancellation = Arc::new(AtomicBool::new(false));
        let worker_flag = cancellation.clone();
        let worker =
            tokio::spawn(async move { macro_wait(Duration::from_secs(5), &worker_flag).await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        cancellation.store(true, Ordering::Release);
        let completed = tokio::time::timeout(Duration::from_millis(200), worker)
            .await
            .expect("cancelled macro wait should finish promptly")
            .expect("macro wait task should not panic");
        assert!(!completed, "cancelled wait must report interruption");
    }

    #[tokio::test]
    async fn zero_length_macro_wait_completes_without_cancellation() {
        let cancellation = AtomicBool::new(false);
        assert!(macro_wait(Duration::ZERO, &cancellation).await);
    }
}
