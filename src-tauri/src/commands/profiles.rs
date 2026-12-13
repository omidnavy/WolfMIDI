use crate::{
    collect_monitor_descriptors, feedback, model::Profile, model::ProfileSummary, AppState,
};
use tauri::{AppHandle, State};

fn heal_legacy_osd_monitor_id(app: &AppHandle, profile: &mut Profile) -> bool {
    let needs_heal = profile
        .osd_settings
        .monitor_id
        .as_ref()
        .map(|id| id.trim().is_empty())
        .unwrap_or(true);
    if !needs_heal {
        return false;
    }

    let monitors = match collect_monitor_descriptors(app) {
        Ok(monitors) => monitors,
        Err(_) => return false,
    };
    if monitors.is_empty() {
        return false;
    }

    let selected = monitors
        .get(profile.osd_settings.monitor_index)
        .or_else(|| monitors.iter().find(|m| m.is_primary))
        .unwrap_or(&monitors[0]);

    profile.osd_settings.monitor_index = selected.index;
    profile.osd_settings.monitor_name = Some(selected.friendly_name.clone());
    profile.osd_settings.monitor_id = Some(selected.stable_id.clone());
    true
}

fn normalize_profile_midi_preference(profile: &mut Profile) -> bool {
    if profile.midi_device_preference_set {
        return false;
    }
    if profile
        .midi_device_preference
        .normalized_routes()
        .is_empty()
    {
        return false;
    }

    profile.midi_device_preference_set = true;
    true
}

fn safe_export_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect::<String>()
        .trim()
        .to_string();

    let base = if cleaned.is_empty() {
        "profile".to_string()
    } else {
        cleaned
    };

    format!("{}.json", base)
}

fn set_active_profile_state(
    state: &AppState,
    app: &AppHandle,
    profile: &Profile,
    restore: bool,
) -> Result<(), String> {
    // Stop queued dispatch work from crossing an active-profile boundary.
    let _dispatch_gate = state
        .midi_dispatch_lock
        .lock()
        .map_err(|_| "Lock poisoned")?;
    let mut dispatch = state.midi_dispatch.lock().map_err(|_| "Lock poisoned")?;
    dispatch.forget(|_| true);

    // Quiesce the dispatcher before replacing the active profile. Lock order
    // matches the MIDI event loop: reconciliation gate, dispatcher state, profile.
    let _dispatch_gate = state
        .midi_dispatch_lock
        .lock()
        .map_err(|_| "Lock poisoned")?;
    let mut midi_dispatch = state
        .midi_dispatch
        .lock()
        .map_err(|_| "Lock poisoned")?;
    midi_dispatch.forget(|_| true);

    // Stop automation tied to the outgoing profile before replacing its snapshot.
    // Unlike application shutdown, this must not close macro admission permanently.
    state.cancel_active_macros();
    crate::solo::reset_for_profile(app, state)?;
    state
        .profile_target_state
        .lock()
        .map_err(|_| "Lock poisoned")?
        .activate(profile, restore);
    let (previous_bindings, previous_profile) = {
        let mut active_profile = state
            .active_profile
            .lock()
            .map_err(|_| "Lock poisoned".to_string())?;
        let previous_profile = active_profile.clone();
        let previous_bindings = active_profile
            .as_ref()
            .map(|profile| profile.bindings.clone())
            .unwrap_or_default();
        let snapshot = AppState::profile_snapshot(profile.clone());
        state.set_midi_queue_profile(Some(snapshot.clone()));
        if let Ok(mut queue) = state.midi_event_queue.lock() {
            queue.discard(|_| true);
        }
        *active_profile = Some(snapshot);
        (previous_bindings, previous_profile)
    };
    if let Some(previous) = previous_profile {
        crate::runtime_midi::release_profile_translation_holds(previous.profile(), state);
    }

    if let Ok(mut midi) = state.midi.lock() {
        midi.clear_feedback_history();
    }
    feedback::reconcile_assign_feedback_outputs(state, &previous_bindings, &profile.bindings);
    if let Ok(mut midi) = state.midi.lock() {
        midi.retire_feedback_cleanup();
    }

    if let Ok(mut values) = state.binding_action_values.lock() {
        values.clear();
    }
    if let Ok(mut values) = state.translation_cooldown_last_run.lock() {
        values.clear();
    }

    if let Ok(mut settings) = state.osd_settings.lock() {
        *settings = profile.osd_settings.clone();
        let updated_osd_settings = settings.clone();
        drop(settings);
        crate::AppState::apply_osd_settings(app, &updated_osd_settings);
        crate::osd_window::emit_osd_settings_update(app, &updated_osd_settings);
    }

    // Synchronize from the exact published snapshot. Audio enumeration may
    // outlive another profile transition, so the feedback cache verifies identity.
    let active_snapshot = state
        .active_profile
        .lock()
        .map_err(|_| "Lock poisoned")?
        .clone()
        .ok_or("Active profile disappeared during activation")?;
    state.sync_feedback_values(&active_snapshot);
    if restore {
        state.sync_feedback_values(&active_snapshot);
    }
    state.send_idle_button_light_feedback_values(profile);
    Ok(())
}

fn validate_translation_folders(profile: &Profile) -> Result<(), String> {
    if profile.translation_folders.len() > 128 {
        return Err("A profile can contain at most 128 translation folders.".into());
    }
    let translation_ids: std::collections::HashSet<&str> = profile
        .translations
        .iter()
        .map(|translation| translation.id.trim())
        .collect();
    let mut folder_ids = std::collections::HashSet::new();
    let mut folder_names = std::collections::HashSet::new();
    let mut assigned_translation_ids = std::collections::HashSet::new();
    for folder in &profile.translation_folders {
        let id = folder.id.trim();
        let name = folder.name.trim();
        if id.is_empty() || name.is_empty() {
            return Err("Every translation folder needs a non-empty ID and name.".into());
        }
        if !folder_ids.insert(id) {
            return Err(format!("Duplicate translation folder ID '{}'.", id));
        }
        if !folder_names.insert(name.to_lowercase()) {
            return Err(format!("Duplicate translation folder name '{}'.", name));
        }
        for translation_id in &folder.translation_ids {
            let translation_id = translation_id.trim();
            if !translation_ids.contains(translation_id) {
                return Err(format!(
                    "Translation folder '{}' references missing action '{}'.",
                    name, translation_id
                ));
            }
            if !assigned_translation_ids.insert(translation_id) {
                return Err(format!(
                    "MIDI action '{}' cannot belong to more than one folder.",
                    translation_id
                ));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn list_profiles(state: State<AppState>) -> Result<Vec<ProfileSummary>, String> {
    state
        .profile_store
        .list_profiles()
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn load_profile(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    capture_current: Option<bool>,
) -> Result<Profile, String> {
    if capture_current.unwrap_or(true) {
        crate::solo::reset_for_profile(&app, &state)?;
        let previous = state
            .active_profile
            .lock()
            .map_err(|_| "Lock poisoned")?
            .clone();
        if let Some(previous) = previous {
            state.sync_feedback_values(&previous);
            crate::profile_target_state::checkpoint(&state)?;
        }
    }
    let mut profile = state
        .profile_store
        .load_profile(&name)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "Profile not found".to_string())?;

    let bindings_changed = profile.normalize_bindings();
    let midi_preference_changed = normalize_profile_midi_preference(&mut profile);

    if heal_legacy_osd_monitor_id(&app, &mut profile) {
        state
            .profile_store
            .save_profile(profile.clone())
            .map_err(|err| err.to_string())?;
    } else if bindings_changed || midi_preference_changed {
        state
            .profile_store
            .save_profile(profile.clone())
            .map_err(|err| err.to_string())?;
    }

    set_active_profile_state(&state, &app, &profile, true)?;
    Ok(profile)
}

#[tauri::command]
pub fn save_profile(
    app: AppHandle,
    state: State<AppState>,
    mut profile: Profile,
    activate: Option<bool>,
    create_only: Option<bool>,
) -> Result<(), String> {
    profile.normalize_bindings();
    validate_translation_folders(&profile)?;
    let mut translation_ids = std::collections::HashSet::with_capacity(profile.translations.len());
    for translation in &profile.translations {
        translation.validate()?;
        if !translation_ids.insert(translation.id.trim().to_string()) {
            return Err(format!(
                "Duplicate translation ID '{}'. Translation IDs must be unique within a profile.",
                translation.id
            ));
        }
    }
    if profile.midi_modifiers.len() > 128 {
        return Err("A profile can contain at most 128 MIDI modifiers.".into());
    }
    if profile.midi_input_mutes.len() > 256 {
        return Err("A profile can contain at most 256 MIDI input mutes.".into());
    }
    let mut mute_ids = std::collections::HashSet::with_capacity(profile.midi_input_mutes.len());
    for mute in &profile.midi_input_mutes {
        mute.validate()?;
        if !mute_ids.insert(mute.id.trim().to_string()) {
            return Err(format!("Duplicate MIDI input mute ID '{}'.", mute.id));
        }
    }
    let mut modifier_ids = std::collections::HashSet::with_capacity(profile.midi_modifiers.len());
    for modifier in &profile.midi_modifiers {
        modifier.validate()?;
        if !modifier_ids.insert(modifier.id.trim().to_string()) {
            return Err(format!(
                "Duplicate MIDI modifier ID '{}'. Modifier IDs must be unique within a profile.",
                modifier.id
            ));
        }
    }
    normalize_profile_midi_preference(&mut profile);
    let active = state
        .active_profile
        .lock()
        .map_err(|_| "Lock poisoned")?
        .clone();
    let update_active = activate.unwrap_or(true)
        && active
            .as_ref()
            .map(|active| active.name == profile.name)
            .unwrap_or(true);
    if update_active {
        crate::solo::reset_for_profile(&app, &state)?;
        if let Some(active) = active {
            state.sync_feedback_values(&active);
        }
        state
            .profile_target_state
            .lock()
            .map_err(|_| "Lock poisoned")?
            .include_in(&mut profile);
    }
    if create_only.unwrap_or(false) {
        state.profile_store.create_profile(profile.clone())
    } else {
        state.profile_store.save_profile(profile.clone())
    }
    .map_err(|err| err.to_string())?;
    if update_active {
        set_active_profile_state(&state, &app, &profile, false)?;
    }
    Ok(())
}

#[tauri::command]
pub fn update_profile_preferences(
    state: State<AppState>,
    expected_profile: String,
    plugin_settings: Option<std::collections::HashMap<String, serde_json::Value>>,
    midi_device_preference: Option<crate::model::MidiDevicePreference>,
) -> Result<(), String> {
    let mut active = state.active_profile.lock().map_err(|_| "Lock poisoned")?;
    let mut profile = active
        .as_ref()
        .filter(|p| p.name == expected_profile)
        .ok_or("Active profile changed before preference update")?
        .profile()
        .clone();
    if let Some(settings) = plugin_settings {
        profile.plugin_settings = settings;
    }
    if let Some(preference) = midi_device_preference {
        profile.midi_device_preference = preference;
        profile.midi_device_preference_set = true;
    }
    state
        .profile_store
        .save_configuration(profile.clone())
        .map_err(|err| err.to_string())?;
    let snapshot = AppState::profile_snapshot(profile);
    state.set_midi_queue_profile(Some(snapshot.clone()));
    *active = Some(snapshot);
    Ok(())
}

#[tauri::command]
pub fn delete_profile(state: State<AppState>, name: String) -> Result<(), String> {
    state
        .profile_store
        .delete_profile(&name)
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_active_profile(state: State<AppState>) -> Result<Option<Profile>, String> {
    let active = state
        .active_profile
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    let mut profile = active.as_ref().map(|snapshot| snapshot.profile().clone());
    if let Some(profile) = profile.as_mut() {
        state
            .profile_target_state
            .lock()
            .map_err(|_| "Lock poisoned")?
            .include_in(profile);
    }
    Ok(profile)
}

#[tauri::command]
pub fn checkpoint_profile_state(
    app: AppHandle,
    state: State<AppState>,
    profile_name: String,
    target_states: Vec<crate::model::ProfileTargetState>,
    leave_profile: Option<bool>,
) -> Result<bool, String> {
    let active = state
        .active_profile
        .lock()
        .map_err(|_| "Lock poisoned")?
        .clone();
    if active.as_ref().map(|active| active.name.as_str()) != Some(profile_name.as_str()) {
        return Ok(false);
    }
    if leave_profile.unwrap_or(false) {
        crate::solo::reset_for_profile(&app, &state)?;
        let active = state
            .active_profile
            .lock()
            .map_err(|_| "Lock poisoned")?
            .clone();
        if let Some(active) = active.filter(|active| active.name == profile_name) {
            state.sync_feedback_values(&active);
        }
    }
    if state.solo.is_active() {
        return Ok(false);
    }
    crate::profile_target_state::update_integrations(&state, &profile_name, target_states)?;
    crate::profile_target_state::checkpoint(&state)?;
    Ok(true)
}

#[tauri::command]
pub fn export_current_profile(
    state: State<AppState>,
    profile_name: String,
) -> Result<Option<String>, String> {
    let trimmed_name = profile_name.trim();
    if trimmed_name.is_empty() {
        return Err("Profile name is required".to_string());
    }

    let mut profile = state
        .profile_store
        .load_profile(trimmed_name)
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "Profile not found".to_string())?;
    profile.normalize_bindings();

    let suggested_file_name = safe_export_file_name(&profile.name);
    let Some(path) = crate::file_dialog::save(
        rfd::FileDialog::new()
            .add_filter("JSON", &["json"])
            .set_file_name(&suggested_file_name),
    ) else {
        return Ok(None);
    };

    profile.normalize_for_storage();
    let json = serde_json::to_string_pretty(&profile).map_err(|err| err.to_string())?;
    std::fs::write(&path, json).map_err(|err| err.to_string())?;

    Ok(Some(path.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn import_profile_from_file() -> Result<Option<Profile>, String> {
    let Some(path) = crate::file_dialog::pick(rfd::FileDialog::new().add_filter("JSON", &["json"]))
    else {
        return Ok(None);
    };

    let data = crate::file_dialog::read_text(&path, 16 * 1024 * 1024)?;
    let mut profile: Profile =
        serde_json::from_str(&data).map_err(|err| format!("Invalid profile JSON: {}", err))?;
    profile.restore_from_storage();

    profile.name = profile.name.trim().to_string();
    if profile.name.is_empty() {
        return Err("Imported profile is missing a name".to_string());
    }

    profile.normalize_bindings();
    validate_translation_folders(&profile)?;
    let mut translation_ids = std::collections::HashSet::with_capacity(profile.translations.len());
    for translation in &profile.translations {
        translation.validate()?;
        if !translation_ids.insert(translation.id.trim().to_string()) {
            return Err(format!(
                "Imported profile contains duplicate translation ID '{}'.",
                translation.id
            ));
        }
    }
    if profile.midi_modifiers.len() > 128 {
        return Err("Imported profile contains more than 128 MIDI modifiers.".into());
    }
    if profile.midi_input_mutes.len() > 256 {
        return Err("Imported profile contains more than 256 MIDI input mutes.".into());
    }
    let mut mute_ids = std::collections::HashSet::with_capacity(profile.midi_input_mutes.len());
    for mute in &profile.midi_input_mutes {
        mute.validate()?;
        if !mute_ids.insert(mute.id.trim().to_string()) {
            return Err(format!(
                "Imported profile contains duplicate MIDI input mute ID '{}'.",
                mute.id
            ));
        }
    }
    let mut modifier_ids = std::collections::HashSet::with_capacity(profile.midi_modifiers.len());
    for modifier in &profile.midi_modifiers {
        modifier.validate()?;
        if !modifier_ids.insert(modifier.id.trim().to_string()) {
            return Err(format!(
                "Imported profile contains duplicate MIDI modifier ID '{}'.",
                modifier.id
            ));
        }
    }
    Ok(Some(profile))
}
