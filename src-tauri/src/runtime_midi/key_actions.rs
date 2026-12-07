use crate::{model, AppState};

use super::{should_trigger_translation_event, translation_cooldown_allows};

fn update_translation_output_state(
    state: &AppState,
    translation_id: &str,
    suffix: &str,
    active: bool,
) -> Option<bool> {
    state.translation_last_bands.lock().ok().map(|mut values| {
        let key = format!("{}:{}", translation_id, suffix);
        let previous = values.get(&key).copied().unwrap_or(0) != 0;
        values.insert(key, if active { 1 } else { 0 });
        previous
    })
}

fn normalized_key_chord(keys: &[String]) -> Vec<String> {
    let mut normalized = keys
        .iter()
        .map(|key| key.trim().to_ascii_uppercase())
        .collect::<Vec<_>>();
    normalized.sort();
    normalized.dedup();
    normalized
}

/// An explicit Up stroke releases every matching Down rule in this profile.
fn release_matching_key_down_rules(
    profile: &model::Profile,
    keys: &[String],
    state: &AppState,
) -> usize {
    let expected = normalized_key_chord(keys);
    let Ok(mut values) = state.translation_last_bands.lock() else {
        return 0;
    };
    let mut released = 0;
    for rule in &profile.translations {
        if let model::TranslationAction::KeyChord {
            keys: down_keys,
            stroke_type: model::KeyStrokeType::Down,
            ..
        } = &rule.action
        {
            if normalized_key_chord(down_keys) == expected {
                let key = format!("{}:key-down", rule.id);
                if values.remove(&key).unwrap_or(0) != 0 {
                    released += 1;
                }
            }
        }
    }
    released
}

/// Evaluate a Coyote-style key chord action without holding up MIDI dispatch.
pub(super) fn apply_key_chord_action(
    translation: &model::MidiTranslation,
    profile: &model::Profile,
    state: &AppState,
    trigger_value: f32,
) {
    let model::TranslationAction::KeyChord {
        keys,
        stroke_type,
        hold_mode,
        hold_duration_ms,
    } = &translation.action
    else {
        return;
    };

    let active = trigger_value >= 0.5;
    let previous_active = update_translation_output_state(
        state,
        &translation.id,
        "active",
        active,
    )
    .unwrap_or(false);
    let should_trigger = if *stroke_type == model::KeyStrokeType::Up
        && translation.value_match.is_any()
    {
        !active && previous_active
    } else {
        should_trigger_translation_event(&translation.value_match, active, previous_active)
    };

    match stroke_type {
        model::KeyStrokeType::Hold if *hold_mode == model::KeyHoldMode::Match => {
            // Match holds must process both edges: press while active, release
            // when the source becomes inactive.
            let previous = update_translation_output_state(
                state,
                &translation.id,
                "key-hold-match",
                active,
            )
            .unwrap_or(active);
            if previous != active && (!active || translation_cooldown_allows(translation, state)) {
                crate::translation_key_input::send_translation_key_state(keys, active);
            }
        }
        _ if should_trigger && translation_cooldown_allows(translation, state) => {
            match stroke_type {
                model::KeyStrokeType::Stroke => {
                    crate::translation_key_queue::queue_translation_hotkey(keys);
                }
                model::KeyStrokeType::Down => {
                    let already_down = update_translation_output_state(
                        state,
                        &translation.id,
                        "key-down",
                        true,
                    )
                    .unwrap_or(true);
                    if !already_down {
                        crate::translation_key_input::send_translation_key_state(keys, true);
                    } else {
                        // Inject another primary-key DOWN without a key-up.
                        // Windows routes this as a repeated SYSKEYDOWN while ALT
                        // remains held, advancing the ALT+TAB task switcher.
                        crate::translation_key_input::repeat_translation_key_primaries(keys);
                    }
                }
                model::KeyStrokeType::Up => {
                    let _released_down_rules = release_matching_key_down_rules(profile, keys, state);
                    // Up can also release a key held by another output type or
                    // outside WolfMIDI, so it deliberately sends an up stroke.
                    crate::translation_key_input::send_translation_key_state(keys, false);
                }
                model::KeyStrokeType::Hold => match hold_mode {
                    model::KeyHoldMode::Match => unreachable!("Match is handled above"),
                    model::KeyHoldMode::Toggle => {
                        let was_held = state
                            .translation_last_bands
                            .lock()
                            .ok()
                            .map(|mut map| {
                                let key = format!("{}:key-hold-toggle", translation.id);
                                let was_held = map.get(&key).copied().unwrap_or(0) != 0;
                                map.insert(key, if was_held { 0 } else { 1 });
                                was_held
                            })
                            .unwrap_or(false);
                        crate::translation_key_input::send_translation_key_state(keys, !was_held);
                    }
                    model::KeyHoldMode::Duration => {
                        crate::translation_key_queue::send_translation_hotkey_duration(
                            &translation.id,
                            keys,
                            *hold_duration_ms,
                        );
                    }
                },
            }
        }
        _ => {}
    }
}
