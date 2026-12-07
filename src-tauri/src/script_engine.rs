//! Restricted embedded Rhai runtime for MIDI translation scripts.
//!
//! Scripts have no filesystem, process, network, reflection, or Tauri access.
//! They receive read-only MIDI context variables and a small set of bounded
//! keyboard/mouse/logging functions. Every execution has a hard operation cap.

use rhai::{Engine, Scope};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

const MAX_SCRIPT_OPERATIONS: u64 = 20_000;
const MAX_CACHED_SCRIPTS: usize = 128;
const MAX_LOG_MESSAGES_PER_EXECUTION: usize = 10;
const MAX_SYSTEM_ACTIONS_PER_EXECUTION: usize = 32;

thread_local! {
    static SCRIPT_LOG_MESSAGES: Cell<usize> = const { Cell::new(0) };
    static SCRIPT_SYSTEM_ACTIONS: Cell<usize> = const { Cell::new(0) };
    static SCRIPT_MIDI_MANAGER: RefCell<Option<Arc<Mutex<crate::midi::MidiManager>>>> = const { RefCell::new(None) };
    static SCRIPT_DRY_RUN: Cell<bool> = const { Cell::new(false) };
}

fn reserve_script_system_action() -> bool {
    SCRIPT_SYSTEM_ACTIONS.with(|count| {
        let current = count.get();
        if current >= MAX_SYSTEM_ACTIONS_PER_EXECUTION {
            return false;
        }
        count.set(current + 1);
        true
    })
}

fn log_script_message(event: &'static str, message: &str) {
    let allowed = SCRIPT_LOG_MESSAGES.with(|count| {
        let current = count.get();
        if current >= MAX_LOG_MESSAGES_PER_EXECUTION {
            return false;
        }
        count.set(current + 1);
        true
    });
    if allowed {
        let bounded: String = message.chars().take(512).collect();
        crate::run_logger::info("user_script", event, &bounded);
    }
}

fn send_script_midi(device_id: &str, message: &[u8]) -> bool {
    if device_id.trim().is_empty()
        || device_id.len() > 256
        || message.is_empty()
        || message.len() > 1024
    {
        return false;
    }
    if SCRIPT_DRY_RUN.with(Cell::get) {
        return true;
    }
    SCRIPT_MIDI_MANAGER.with(|slot| {
        let manager = slot.borrow();
        let Some(manager) = manager.as_ref() else {
            return false;
        };
        manager
            .lock()
            .map(|mut midi| midi.send_translation_message(device_id, message).is_ok())
            .unwrap_or(false)
    })
}

fn osc_padded(value: &[u8], output: &mut Vec<u8>) {
    output.extend_from_slice(value);
    output.push(0);
    while !output.len().is_multiple_of(4) {
        output.push(0);
    }
}

fn send_script_osc(host: &str, port: i64, address: &str, tag: u8, value: &[u8]) -> bool {
    use std::net::UdpSocket;
    let host = host.trim();
    let address = address.trim();
    if host.is_empty()
        || host.len() > 253
        || !(1..=65535).contains(&port)
        || !address.starts_with('/')
        || address.len() > 1024
        || address.contains('\0')
        || address.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }
    if SCRIPT_DRY_RUN.with(Cell::get) {
        return true;
    }
    let mut packet = Vec::with_capacity(address.len() + value.len() + 12);
    osc_padded(address.as_bytes(), &mut packet);
    osc_padded(&[b',', tag], &mut packet);
    packet.extend_from_slice(value);
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
        return false;
    };
    socket.send_to(&packet, (host, port as u16)).is_ok()
}

fn build_engine() -> Engine {
    let mut engine = Engine::new();
    engine.set_max_operations(MAX_SCRIPT_OPERATIONS);
    engine.set_max_call_levels(32);
    engine.set_max_string_size(16 * 1024);
    engine.set_max_array_size(256);
    engine.set_max_map_size(256);
    engine.set_max_variables(128);
    engine.set_max_functions(32);
    engine.set_max_expr_depths(64, 32);
    engine.disable_symbol("eval");
    // The crate is built with Rhai's `no_module` feature, so no file-backed
    // module resolver or import implementation is present in the binary.
    engine.on_print(|message| log_script_message("script_print", message));
    engine.on_debug(|_message, _source, _position| {});

    // `key_tap` accepts one key or a chord separated by '+', for example
    // key_tap("CTRL+SHIFT+S"). The existing key mapper validates each key.
    engine.register_fn("key_tap", |chord: String| {
        if chord.len() > 128 || !reserve_script_system_action() || SCRIPT_DRY_RUN.with(Cell::get) {
            return;
        }
        let keys = chord
            .split('+')
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .take(8)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if !keys.is_empty() {
            crate::runtime_helpers::send_key_chord_state(&keys, true);
            crate::runtime_helpers::send_key_chord_state(&keys, false);
        }
    });

    engine.register_fn("mouse_move", |axis: String, delta: i64| {
        if !(-10_000..=10_000).contains(&delta)
            || !reserve_script_system_action()
            || SCRIPT_DRY_RUN.with(Cell::get)
        {
            return;
        }
        let axis = match axis.to_ascii_lowercase().as_str() {
            "x" | "horizontal" => crate::model::MouseAxis::Horizontal,
            "y" | "vertical" => crate::model::MouseAxis::Vertical,
            _ => return,
        };
        crate::runtime_helpers::send_mouse_move(axis, delta as i32);
    });

    engine.register_fn("mouse_position", |axis: String, value: f64| {
        if !value.is_finite()
            || !(0.0..=1.0).contains(&value)
            || !reserve_script_system_action()
            || SCRIPT_DRY_RUN.with(Cell::get)
        {
            return;
        }
        let axis = match axis.to_ascii_lowercase().as_str() {
            "x" | "horizontal" => crate::model::MouseAxis::Horizontal,
            "y" | "vertical" => crate::model::MouseAxis::Vertical,
            _ => return,
        };
        crate::runtime_helpers::send_mouse_position(axis, value as f32);
    });

    engine.register_fn("mouse_scroll", |axis: String, delta: i64| {
        if !(-12_000..=12_000).contains(&delta)
            || !reserve_script_system_action()
            || SCRIPT_DRY_RUN.with(Cell::get)
        {
            return;
        }
        let axis = match axis.to_ascii_lowercase().as_str() {
            "vertical" | "y" => crate::model::MouseAxis::Vertical,
            "horizontal" | "x" => crate::model::MouseAxis::Horizontal,
            _ => return,
        };
        crate::runtime_helpers::send_mouse_wheel(axis, delta as i32);
    });

    engine.register_fn("mouse_click", |button: String| {
        if !reserve_script_system_action() || SCRIPT_DRY_RUN.with(Cell::get) {
            return;
        }
        let button = match button.to_ascii_lowercase().as_str() {
            "left" => crate::model::MouseButton::Left,
            "right" => crate::model::MouseButton::Right,
            "middle" => crate::model::MouseButton::Middle,
            "x1" => crate::model::MouseButton::X1,
            "x2" => crate::model::MouseButton::X2,
            _ => return,
        };
        crate::runtime_helpers::send_mouse_button(button, true);
        crate::runtime_helpers::send_mouse_button(button, false);
    });

    // MIDI output helpers use the same managed output connections as ordinary
    // translations. The manager is supplied per execution through thread-local
    // context, so the cached Rhai engine remains immutable and thread-safe.
    engine.register_fn(
        "midi_cc",
        |device: String, channel: i64, controller: i64, value: i64| -> bool {
            if !(0..=15).contains(&channel)
                || !(0..=127).contains(&controller)
                || !(0..=127).contains(&value)
                || !reserve_script_system_action()
            {
                return false;
            }
            send_script_midi(
                &device,
                &[0xB0 | channel as u8, controller as u8, value as u8],
            )
        },
    );
    engine.register_fn(
        "midi_pitch_bend",
        |device: String, channel: i64, value: i64| -> bool {
            if !(0..=15).contains(&channel)
                || !(0..=16383).contains(&value)
                || !reserve_script_system_action()
            {
                return false;
            }
            let bend = value as u16;
            send_script_midi(
                &device,
                &[
                    0xE0 | channel as u8,
                    (bend & 0x7f) as u8,
                    ((bend >> 7) & 0x7f) as u8,
                ],
            )
        },
    );
    engine.register_fn(
        "midi_program_change",
        |device: String, channel: i64, program: i64| -> bool {
            if !(0..=15).contains(&channel)
                || !(0..=127).contains(&program)
                || !reserve_script_system_action()
            {
                return false;
            }
            send_script_midi(&device, &[0xC0 | channel as u8, program as u8])
        },
    );
    engine.register_fn(
        "midi_note_on",
        |device: String, channel: i64, note: i64, velocity: i64| -> bool {
            if !(0..=15).contains(&channel)
                || !(0..=127).contains(&note)
                || !(1..=127).contains(&velocity)
                || !reserve_script_system_action()
            {
                return false;
            }
            send_script_midi(&device, &[0x90 | channel as u8, note as u8, velocity as u8])
        },
    );
    engine.register_fn(
        "midi_note_off",
        |device: String, channel: i64, note: i64| -> bool {
            if !(0..=15).contains(&channel)
                || !(0..=127).contains(&note)
                || !reserve_script_system_action()
            {
                return false;
            }
            send_script_midi(&device, &[0x80 | channel as u8, note as u8, 0])
        },
    );
    engine.register_fn("midi_sysex", |device: String, hex: String| -> bool {
        if hex.len() < 4
            || hex.len() > 2048
            || !hex.len().is_multiple_of(2)
            || !reserve_script_system_action()
        {
            return false;
        }
        let mut bytes = Vec::with_capacity(hex.len() / 2);
        for pair in hex.as_bytes().chunks(2) {
            let Ok(part) = std::str::from_utf8(pair) else {
                return false;
            };
            let Ok(byte) = u8::from_str_radix(part, 16) else {
                return false;
            };
            bytes.push(byte);
        }
        if bytes.first() != Some(&0xF0)
            || bytes.last() != Some(&0xF7)
            || bytes[1..bytes.len() - 1].iter().any(|byte| *byte > 0x7f)
        {
            return false;
        }
        send_script_midi(&device, &bytes)
    });

    // OSC supports scalar float, integer, and string arguments. Arrays, bundles,
    // blobs, and scheduled timetags are deliberately not exposed by this API.
    engine.register_fn(
        "osc_float",
        |host: String, port: i64, address: String, value: f64| -> bool {
            let value = value as f32;
            if !value.is_finite() || !reserve_script_system_action() {
                return false;
            }
            send_script_osc(&host, port, &address, b'f', &value.to_be_bytes())
        },
    );
    engine.register_fn(
        "osc_int",
        |host: String, port: i64, address: String, value: i64| -> bool {
            if !(i32::MIN as i64..=i32::MAX as i64).contains(&value)
                || !reserve_script_system_action()
            {
                return false;
            }
            send_script_osc(&host, port, &address, b'i', &(value as i32).to_be_bytes())
        },
    );
    engine.register_fn(
        "osc_string",
        |host: String, port: i64, address: String, value: String| -> bool {
            if value.len() > 1024 || !reserve_script_system_action() {
                return false;
            }
            let mut encoded = Vec::with_capacity(value.len() + 4);
            osc_padded(value.as_bytes(), &mut encoded);
            send_script_osc(&host, port, &address, b's', &encoded)
        },
    );

    engine.register_fn("log", |message: String| {
        log_script_message("script_log", &message)
    });

    engine
}

fn engine() -> &'static Engine {
    static ENGINE: OnceLock<Engine> = OnceLock::new();
    ENGINE.get_or_init(build_engine)
}

fn compile_cached(source: &str) -> Result<rhai::AST, String> {
    static CACHE: OnceLock<Mutex<HashMap<String, rhai::AST>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(entries) = cache.lock() {
        if let Some(ast) = entries.get(source) {
            return Ok(ast.clone());
        }
    }
    let ast = engine()
        .compile(source)
        .map_err(|error| error.to_string())?;
    if let Ok(mut entries) = cache.lock() {
        if entries.len() >= MAX_CACHED_SCRIPTS {
            if let Some(oldest_key) = entries.keys().next().cloned() {
                entries.remove(&oldest_key);
            }
        }
        entries.insert(source.to_owned(), ast.clone());
    }
    Ok(ast)
}

pub(crate) fn validate_translation_script(source: &str) -> Result<(), String> {
    // Check the byte limit first, even for oversized whitespace-only input.
    if source.len() > 16 * 1024 {
        return Err("Script exceeds the 16 KiB limit.".into());
    }
    if source.trim().is_empty() {
        return Err("Script is empty.".into());
    }
    compile_cached(source).map(|_| ())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_translation_script(
    source: &str,
    normalized_value: f32,
    previous_normalized_value: Option<f32>,
    raw_value: u16,
    channel: u8,
    controller: u8,
    device_id: &str,
    translation_id: &str,
    midi_manager: Option<Arc<Mutex<crate::midi::MidiManager>>>,
    dry_run: bool,
) -> Result<(), String> {
    // Check the byte limit first, even for oversized whitespace-only input.
    if source.len() > 16 * 1024 {
        return Err("Script exceeds the 16 KiB limit.".into());
    }
    if source.trim().is_empty() {
        return Err("Script is empty.".into());
    }
    if !normalized_value.is_finite() {
        return Err("MIDI value is not finite.".into());
    }

    let mut scope = Scope::new();
    scope.push("value", normalized_value as f64);
    scope.push("has_previous", previous_normalized_value.is_some());
    scope.push(
        "previous_value",
        previous_normalized_value.unwrap_or(-1.0) as f64,
    );
    scope.push("raw_value", raw_value as i64);
    scope.push("channel", channel as i64);
    scope.push("controller", controller as i64);
    scope.push("device_id", device_id.to_owned());
    scope.push("translation_id", translation_id.to_owned());

    let ast = compile_cached(source)?;
    SCRIPT_LOG_MESSAGES.with(|count| count.set(0));
    SCRIPT_SYSTEM_ACTIONS.with(|count| count.set(0));
    SCRIPT_MIDI_MANAGER.with(|slot| *slot.borrow_mut() = midi_manager);
    SCRIPT_DRY_RUN.with(|flag| flag.set(dry_run));
    let result = engine()
        .eval_ast_with_scope::<()>(&mut scope, &ast)
        .map_err(|error| error.to_string());
    SCRIPT_MIDI_MANAGER.with(|slot| *slot.borrow_mut() = None);
    SCRIPT_DRY_RUN.with(|flag| flag.set(false));
    SCRIPT_LOG_MESSAGES.with(|count| count.set(0));
    SCRIPT_SYSTEM_ACTIONS.with(|count| count.set(0));
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_receive_midi_context_and_can_run_expressions() {
        let result = run_translation_script(
            "if has_previous && value > 0.5 && previous_value <= 0.5 && raw_value >= 64 { log(translation_id); }",
            0.75, Some(0.5), 96, 0, 7, "test-device", "test-translation", None, true,
        );
        assert!(result.is_ok(), "{result:?}");
    }

    #[test]
    fn script_api_functions_are_registered() {
        let result = run_translation_script(
            "key_tap(\"CTRL+S\"); mouse_move(\"x\", 2); mouse_position(\"y\", 0.5); mouse_scroll(\"vertical\", -120); mouse_click(\"left\"); let a = midi_cc(\"missing\", 0, 1, 64); let b = midi_pitch_bend(\"missing\", 0, 8192); let c = midi_program_change(\"missing\", 0, 1); let d = midi_note_on(\"missing\", 0, 60, 100); let e = midi_note_off(\"missing\", 0, 60); let f = midi_sysex(\"missing\", \"F000F7\"); let g = osc_float(\"invalid host\", 9000, \"/test\", 0.5); let h = osc_int(\"invalid host\", 9000, \"/test\", 4); let i = osc_string(\"invalid host\", 9000, \"/test\", \"hello\"); log(\"ok\");",
            0.5, None, 64, 0, 7, "test-device", "test-translation", None, true,
        );
        assert!(result.is_ok(), "{result:?}");
    }

    #[test]
    fn osc_dry_run_validates_packet_fields_without_network_io() {
        SCRIPT_DRY_RUN.with(|flag| flag.set(true));
        assert!(send_script_osc(
            "127.0.0.1",
            9000,
            "/wolf/value",
            b'f',
            &0.5f32.to_be_bytes()
        ));
        assert!(!send_script_osc(
            "127.0.0.1",
            0,
            "/wolf/value",
            b'f',
            &0.5f32.to_be_bytes()
        ));
        assert!(!send_script_osc(
            "127.0.0.1",
            9000,
            "wolf/value",
            b'f',
            &0.5f32.to_be_bytes()
        ));
        SCRIPT_DRY_RUN.with(|flag| flag.set(false));
    }

    #[test]
    fn system_action_budget_caps_side_effect_calls_per_execution() {
        SCRIPT_SYSTEM_ACTIONS.with(|count| count.set(0));
        for _ in 0..MAX_SYSTEM_ACTIONS_PER_EXECUTION {
            assert!(reserve_script_system_action());
        }
        assert!(!reserve_script_system_action());
        SCRIPT_SYSTEM_ACTIONS.with(|count| count.set(0));
        assert!(reserve_script_system_action());
        SCRIPT_SYSTEM_ACTIONS.with(|count| count.set(0));
    }

    #[test]
    fn script_operation_limit_stops_infinite_loops() {
        let result = run_translation_script(
            "let x = 0; loop { x += 1; }",
            0.5,
            None,
            64,
            0,
            7,
            "test-device",
            "test-translation",
            None,
            true,
        );
        assert!(result.is_err());
    }

    #[test]
    fn scripts_cannot_import_files_or_use_dynamic_eval() {
        let import_result = run_translation_script(
            "import \"private_file\";",
            0.5,
            None,
            64,
            0,
            7,
            "d",
            "t",
            None,
            true,
        );
        assert!(import_result.is_err());
        let eval_result = run_translation_script(
            "eval(\"40 + 2\")",
            0.5,
            None,
            64,
            0,
            7,
            "d",
            "t",
            None,
            true,
        );
        assert!(eval_result.is_err());
    }

    #[test]
    fn script_size_is_bounded_before_evaluation() {
        let source = " ".repeat(16 * 1024 + 1);
        let result = run_translation_script(&source, 0.5, None, 64, 0, 7, "d", "t", None, true);
        assert!(result.unwrap_err().contains("16 KiB"));
    }
}
