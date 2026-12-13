use crate::AppState;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Bound external process starts globally so a bank of active faders cannot
/// spawn an unbounded number of helper processes.
pub(super) const MAX_TRANSLATION_SCRIPT_LAUNCHES_PER_SECOND: usize = 20;
/// Embedded scripts run in-process and can safely support a higher update rate.
/// Sixty executions per second preserves useful fader responsiveness.
pub(super) const MAX_EMBEDDED_SCRIPT_RUNS_PER_SECOND: usize = 60;
pub(super) const TRANSLATION_ACTION_WINDOW: Duration = Duration::from_secs(1);

pub(super) fn reserve_translation_action_budget(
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

pub(super) fn translation_script_launch_allowed(state: &AppState) -> bool {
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

pub(super) fn embedded_script_run_allowed(state: &AppState) -> bool {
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
