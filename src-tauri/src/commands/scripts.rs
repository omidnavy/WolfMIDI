use tauri::command;

/// Parse and validate an embedded Rhai script without executing its side effects.
#[command]
pub fn validate_embedded_script(source: String) -> Result<(), String> {
    crate::script_engine::validate_translation_script(&source)
}

/// Execute an embedded script against a synthetic MIDI event with all output
/// functions in dry-run mode. No keyboard, mouse, MIDI, or OSC packets are sent.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn test_embedded_script(
    source: String,
    value: f64,
    previous_value: Option<f64>,
    raw_value: u16,
    channel: u8,
    controller: u8,
    device_id: String,
    translation_id: String,
) -> Result<String, String> {
    crate::script_engine::validate_translation_script(&source)?;
    if !value.is_finite() || !(0.0..=1.0).contains(&value) {
        return Err("Simulated normalized value must be between 0 and 1.".into());
    }
    if previous_value
        .is_some_and(|previous| !previous.is_finite() || !(0.0..=1.0).contains(&previous))
    {
        return Err("Simulated previous value must be between 0 and 1.".into());
    }
    if channel > 15 || controller > 127 || raw_value > 16383 {
        return Err("Simulated MIDI channel/controller/value is out of range.".into());
    }
    if device_id.len() > 256
        || translation_id.len() > 256
        || device_id.contains('\0')
        || translation_id.contains('\0')
    {
        return Err(
            "Simulated MIDI device/translation identifiers exceed the supported size.".into(),
        );
    }
    crate::script_engine::run_translation_script(
        &source,
        value as f32,
        previous_value.map(|previous| previous as f32),
        raw_value,
        channel,
        controller,
        &device_id,
        &translation_id,
        None,
        true,
    )?;
    Ok("Script executed successfully against a simulated MIDI event. All output calls were dry-run; no keys, mouse actions, MIDI messages, or OSC packets were sent.".into())
}
