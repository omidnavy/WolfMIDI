use super::*;
use crate::model::{Binding, MidiMessageType, MuteBehavior};

/// Owns per-control MIDI input edges and delayed button-light retries.
/// The dispatch loop holds this state for the whole event batch so a release
/// retry cannot race a newer press or a route/profile transition.
#[derive(Default)]
pub(crate) struct MidiDispatch {
    input_edges: HashMap<BindingKey, bool>,
    lights: HashMap<BindingKey, (Instant, Light)>,
}

#[derive(Clone, Copy)]
enum Light {
    Held(usize),
    Release,
    Modifier(bool),
    PulseEnd,
}

impl MidiDispatch {
    pub(crate) fn forget(&mut self, remove: impl Fn(&BindingKey) -> bool) {
        self.input_edges.retain(|key, _| !remove(key));
        self.lights.retain(|key, _| !remove(key));
    }

    pub(super) fn cancel_light(&mut self, key: &BindingKey) {
        self.lights.remove(key);
    }

    pub(super) fn restore_latch(&mut self, key: &BindingKey, modifier: Option<bool>) {
        // The hardware may clear its latch after the Note Off is processed.
        let light = modifier.map_or(Light::Release, Light::Modifier);
        self.lights.insert(
            key.clone(),
            (Instant::now() + Duration::from_millis(20), light),
        );
    }

    /// Send the current state immediately and schedule bounded retries while
    /// held. Replacing an entry cancels any retry left over from an older edge.
    pub(super) fn activity(
        &mut self,
        state: &AppState,
        binding: &Binding,
        key: &BindingKey,
        active: bool,
        context: &'static str,
    ) -> f32 {
        self.activity_with_state(state, binding, key, active, None, context)
    }

    pub(super) fn activity_with_state(
        &mut self,
        state: &AppState,
        binding: &Binding,
        key: &BindingKey,
        active: bool,
        state_active: Option<bool>,
        context: &'static str,
    ) -> f32 {
        self.cancel_light(key);
        let fallback = if state_active.unwrap_or(active) {
            1.0
        } else {
            0.0
        };
        let value = state
            .button_light_feedback_value(binding, Some(active), state_active)
            .unwrap_or(fallback);
        send_immediate_button_light_feedback(state, binding, value, context);

        if active && binding.feedback_enabled && binding.is_button_binding() {
            if binding.control.msg_type == MidiMessageType::ProgramChange {
                // Program Change has no release edge: pulse a separate indicator.
                if binding.indicator_feedback_control().is_some() {
                    self.lights.insert(
                        key.clone(),
                        (Instant::now() + Duration::from_millis(100), Light::PulseEnd),
                    );
                }
            } else if value > 0.5 {
                self.lights.insert(
                    key.clone(),
                    (Instant::now() + Duration::from_millis(10), Light::Held(0)),
                );
            }
        }
        value
    }

    fn service_lights(
        &mut self,
        now: Instant,
        mut send: impl FnMut(&BindingKey, Light) -> bool,
    ) -> Option<Instant> {
        let mut next = None;
        self.lights.retain(|key, (due, light)| {
            if *due <= now {
                if !send(key, *light) {
                    return false;
                }
                let Light::Held(step) = light else {
                    return false;
                };
                // Retries at 10, 35 and 75 ms, then every 100 ms while held.
                let delay = [25, 40].get(*step).copied().unwrap_or(100);
                *step = (*step + 1).min(2);
                *due = now + Duration::from_millis(delay);
            }
            next = Some(next.map_or(*due, |at: Instant| at.min(*due)));
            true
        });
        next
    }

    pub(crate) fn refresh_lights(&mut self, state: &AppState) -> Option<Instant> {
        if self.lights.is_empty() {
            return None;
        }
        let profile = state.active_profile.lock().ok()?.clone()?;
        self.service_lights(Instant::now(), |key, light| {
            let cached = || state.feedback_values.lock().ok()?.get(key).copied();
            if let Light::Modifier(modifier_state) = light {
                let value = cached().unwrap_or(if modifier_state { 1.0 } else { 0.0 });
                feedback::send_feedback_to_control(
                    state,
                    key,
                    FeedbackSendOptions {
                        value,
                        silent: false,
                        force_hardware_feedback: true,
                        context: "modifier_release",
                    },
                );
                return false;
            }

            let Some(binding) = profile.find_binding(key, true) else {
                return false;
            };
            let value = match light {
                Light::Held(_)
                    if state.activity_button_light_input_active(key)
                        && state.binding_has_available_target(binding) =>
                {
                    1.0
                }
                Light::Release => cached().unwrap_or(0.0),
                Light::PulseEnd => {
                    if let Ok(mut states) = state.binding_state.lock() {
                        if let Some(input) = states.get_mut(key) {
                            input.last_value = 0.0;
                        }
                    }
                    state
                        .button_light_feedback_value(binding, Some(false), None)
                        .unwrap_or(0.0)
                }
                _ => return false,
            };
            send_immediate_button_light_feedback(state, binding, value, "button_retry");
            true
        })
    }

    pub(super) fn toggle(
        &mut self,
        key: &BindingKey,
        behavior: &MuteBehavior,
        active: bool,
        current: bool,
    ) -> Option<bool> {
        let changed = match behavior {
            MuteBehavior::ToggleOnPress => active,
            MuteBehavior::SetFromValue => {
                self.input_edges
                    .insert(key.clone(), active)
                    .unwrap_or(current)
                    != active
            }
        };
        changed.then_some(!current)
    }

    pub(super) fn integration_event(
        &mut self,
        key: &BindingKey,
        behavior: &MuteBehavior,
        active: bool,
    ) -> Option<&'static str> {
        if *behavior == MuteBehavior::SetFromValue
            && self
                .input_edges
                .insert(key.clone(), active)
                .unwrap_or(false)
                == active
        {
            return None;
        }
        Some(if active { "press" } else { "release" })
    }
}

pub(super) fn mark_binding_user_activity(state: &AppState, key: &BindingKey) {
    if let Ok(mut states) = state.binding_state.lock() {
        if let Some(binding_state) = states.get_mut(key) {
            binding_state.last_update = Some(Instant::now());
        }
    }
}

pub(super) fn update_activity_button_light_hold_feedback(
    dispatch: &mut MidiDispatch,
    state: &AppState,
    binding: &Binding,
    key: BindingKey,
    input_active: bool,
    context: &'static str,
) {
    dispatch.activity(state, binding, &key, input_active, context);
}

pub(super) fn schedule_button_light_feedback_resend(
    dispatch: &mut MidiDispatch,
    binding: &Binding,
    key: &BindingKey,
) {
    if binding.feedback_enabled {
        dispatch.restore_latch(key, None);
    }
}

pub(super) fn handle_latched_button_release(
    dispatch: &mut MidiDispatch,
    binding: &Binding,
    key: &BindingKey,
    event: &MidiEvent,
) -> bool {
    if event.value != 0 || binding.mute_behavior != MuteBehavior::ToggleOnPress {
        return false;
    }
    if binding.feedback_enabled {
        dispatch.restore_latch(key, None);
    }
    true
}

pub(super) fn resolve_stateful_button_transition(
    dispatch: &mut MidiDispatch,
    binding: &Binding,
    key: &BindingKey,
    event: &MidiEvent,
    current_state: bool,
) -> Option<bool> {
    dispatch.toggle(key, &binding.mute_behavior, event.value > 0, current_state)
}
