use crate::audio::target_state::{target_snapshot, TargetSnapshot};
use crate::bindings::BindingKey;
use crate::feedback;
use crate::model::{self};
use crate::profile_snapshot::ProfileSnapshot;
use crate::AppState;
use std::time::{Duration, Instant};

pub(crate) struct FeedbackSyncSnapshot {
    pub(crate) focused_session: Option<model::SessionInfo>,
}

impl AppState {
    pub(crate) fn sync_feedback_values(&self, profile: &ProfileSnapshot) -> FeedbackSyncSnapshot {
        let needs = &profile.feedback_needs;
        let sessions = if needs.sessions {
            // A missing session sample must not prevent unrelated device and
            // button feedback from being synchronized.
            self.audio.list_session_states().unwrap_or_default()
        } else {
            Vec::new()
        };
        let focused_session = if needs.focused_session {
            self.audio.focused_session_state().ok().flatten()
        } else {
            None
        };
        let playback_devices = if needs.playback_devices {
            self.audio.list_playback_devices().unwrap_or_default()
        } else {
            Vec::new()
        };
        let recording_devices = if needs.recording_devices {
            self.audio.list_recording_devices().unwrap_or_default()
        } else {
            Vec::new()
        };
        crate::profile_target_state::observe_audio(
            self,
            profile,
            &sessions,
            focused_session.as_ref(),
            &playback_devices,
            &recording_devices,
        );

        // Audio enumeration happens outside the profile lock. Check the
        // immutable snapshot again before publishing values so a late poll
        // from the previous profile cannot overwrite the newly active one.
        let active_profile = match self.active_profile.lock() {
            Ok(active) => active,
            Err(_) => {
                return FeedbackSyncSnapshot {
                    focused_session: None,
                }
            }
        };
        if !active_profile
            .as_deref()
            .is_some_and(|current| std::ptr::eq(current, profile))
        {
            return FeedbackSyncSnapshot {
                focused_session: None,
            };
        }

        let mut feedback = match self.feedback_values.lock() {
            Ok(feedback) => feedback,
            Err(_) => {
                return FeedbackSyncSnapshot {
                    focused_session: None,
                }
            }
        };
        let mut mute_transition_until = match self.mute_transition_until.lock() {
            Ok(map) => map,
            Err(_) => {
                return FeedbackSyncSnapshot {
                    focused_session: None,
                }
            }
        };
        let mut last_target_mute_state = match self.last_target_mute_state.lock() {
            Ok(map) => map,
            Err(_) => {
                return FeedbackSyncSnapshot {
                    focused_session: None,
                }
            }
        };
        let now = Instant::now();
        let mut relative_volume_state_updates = Vec::new();

        // Clear disabled outputs before rebuilding enabled feedback so a disabled
        // custom destination cannot erase a later binding that shares the address.
        for binding in &profile.bindings {
            if binding.has_value_feedback() || binding.has_any_led_feedback() {
                continue;
            }
            let key = BindingKey::from_binding(binding);
            let output_key = feedback::binding_feedback_control_key(binding);
            feedback.remove(&key);
            feedback.remove(&output_key);
        }

        for binding in &profile.bindings {
            let key = BindingKey::from_binding(binding);
            for (assign_control, value) in feedback::assign_buttons_feedback(binding) {
                feedback.insert(assign_control, value);
            }

            let enabled = binding.has_value_feedback() || binding.has_any_led_feedback();
            // The primary feedback address is only owned when hardware feedback
            // is enabled. Mute modifier LEDs can still be active independently.
            let output_key = binding
                .feedback_enabled
                .then(|| feedback::binding_feedback_control_key(binding))
                .filter(|address| address != &key);

            if !self.binding_has_available_target(binding) {
                if enabled {
                    for address in std::iter::once(key.clone()).chain(output_key.clone()) {
                        if binding.is_button_binding() {
                            feedback.insert(address, 0.0);
                        } else {
                            feedback.remove(&address);
                        }
                    }
                }
                continue;
            }

            // Update the logical target and modifier state even when motor/LED
            // output is disabled. A relative encoder must always start from the
            // current audio level, not from an invented zero baseline.
            let snapshot = if matches!(
                binding.action,
                model::BindingAction::Volume | model::BindingAction::ToggleMute
            ) {
                target_snapshot(
                    binding.primary_target_ref(),
                    &sessions,
                    focused_session.as_ref(),
                    &playback_devices,
                    &recording_devices,
                )
            } else {
                TargetSnapshot::default()
            };

            if let Some(muted) = snapshot.muted {
                for (kind, control, _) in binding.modifier_controls() {
                    if kind != model::FaderModifierKind::Mute {
                        continue;
                    }
                    let address = BindingKey::from_aux(control);
                    if address != key && Some(&address) != output_key.as_ref() {
                        feedback.insert(address, if muted { 1.0 } else { 0.0 });
                    }
                }
            }

            let value = if binding.action == model::BindingAction::ToggleMute {
                snapshot.muted.map(|muted| if muted { 1.0 } else { 0.0 })
            } else {
                snapshot.value
            };
            if let Some(level) = value {
                self.set_binding_action_value(&key, level);
                if binding.action == model::BindingAction::Volume
                    && binding.mode == model::MidiMode::Relative
                {
                    relative_volume_state_updates.push((binding.clone(), level));
                }
            }

            if !enabled {
                continue;
            }

            let input_active = self.activity_button_light_input_active(&key);
            let cached_state_active = if binding.uses_stateful_toggle_feedback() {
                self.binding_action_value(&key).map(|value| value > 0.5)
            } else {
                None
            };
            let idle_feedback_value =
                self.button_light_feedback_value(binding, Some(input_active), cached_state_active);

            if matches!(
                binding.action,
                model::BindingAction::MediaPlayPause
                    | model::BindingAction::MediaNextTrack
                    | model::BindingAction::MediaPrevTrack
                    | model::BindingAction::MediaStop
                    | model::BindingAction::Hotkey
                    | model::BindingAction::OpenApplication
                    | model::BindingAction::RunAutoHotkeyScript
                    | model::BindingAction::SwitchProfile
                    | model::BindingAction::SetDefaultDevice
            ) {
                if let Some(value) = idle_feedback_value {
                    feedback.insert(key.clone(), value);
                    if let Some(output) = output_key.as_ref() {
                        feedback.insert(output.clone(), value);
                    }
                }
                continue;
            }

            let current_target_muted = snapshot.muted;
            if let Some(mut val) = value {
                if binding.action != model::BindingAction::ToggleMute {
                    if let Some(muted) = current_target_muted {
                        if let Some(previous_muted) = last_target_mute_state.get(&key).copied() {
                            if previous_muted != muted {
                                mute_transition_until
                                    .insert(key.clone(), now + Duration::from_millis(700));
                            }
                        }
                        last_target_mute_state.insert(key.clone(), muted);
                    }

                    if let Some(until) = mute_transition_until.get(&key).copied() {
                        if now < until {
                            if let Some(previous_val) = feedback.get(&key).copied() {
                                val = previous_val;
                            }
                        } else {
                            mute_transition_until.remove(&key);
                        }
                    }
                } else {
                    last_target_mute_state.insert(key.clone(), val > 0.5);
                }

                let state_active = if binding.action == model::BindingAction::ToggleMute {
                    Some(val > 0.5)
                } else {
                    cached_state_active
                };
                let feedback_value = self
                    .button_light_feedback_value(binding, Some(input_active), state_active)
                    .unwrap_or(val);
                feedback.insert(key.clone(), feedback_value);
                if let Some(output) = output_key {
                    feedback.insert(output, feedback_value);
                }
            } else if let Some(value) = idle_feedback_value {
                feedback.insert(key.clone(), value);
                if let Some(output) = output_key {
                    feedback.insert(output, value);
                }
            }
        }

        drop(last_target_mute_state);
        drop(mute_transition_until);
        drop(feedback);

        for (binding, value) in relative_volume_state_updates {
            self.sync_relative_volume_binding_state(&binding, value);
        }

        FeedbackSyncSnapshot { focused_session }
    }

}
