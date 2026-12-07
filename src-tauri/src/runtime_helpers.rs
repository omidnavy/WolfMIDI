use crate::model::{self, LearnedControl};
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone)]
pub(crate) struct LearnCandidate {
    pub control: LearnedControl,
    pub last_seen_at: std::time::Instant,
    pub saw_zero: bool,
    pub saw_max: bool,
}

fn key_name_to_vk(name: &str) -> Option<u16> {
    let upper = name.trim().to_uppercase();
    match upper.as_str() {
        "CTRL" | "CONTROL" => Some(0x11),
        "SHIFT" => Some(0x10),
        "ALT" | "OPTION" => Some(0x12),
        "META" | "CMD" | "COMMAND" | "WIN" | "WINDOWS" => Some(0x5B),
        "SPACE" => Some(0x20),
        "ENTER" | "RETURN" => Some(0x0D),
        "TAB" => Some(0x09),
        "ESC" | "ESCAPE" => Some(0x1B),
        "BACKSPACE" => Some(0x08),
        "DELETE" | "DEL" => Some(0x2E),
        "INSERT" => Some(0x2D),
        "HOME" => Some(0x24),
        "END" => Some(0x23),
        "PAGEUP" => Some(0x21),
        "PAGEDOWN" => Some(0x22),
        "UP" | "ARROWUP" => Some(0x26),
        "DOWN" | "ARROWDOWN" => Some(0x28),
        "LEFT" | "ARROWLEFT" => Some(0x25),
        "RIGHT" | "ARROWRIGHT" => Some(0x27),
        "CAPSLOCK" => Some(0x14),
        "PRINTSCREEN" => Some(0x2C),
        "SCROLLLOCK" => Some(0x91),
        "PAUSE" => Some(0x13),
        "COMMA" | "," | "<" => Some(0xBC),
        "PERIOD" | "DOT" | "." | ">" => Some(0xBE),
        "SLASH" | "/" | "?" => Some(0xBF),
        "SEMICOLON" | ";" | ":" => Some(0xBA),
        "QUOTE" | "APOSTROPHE" | "'" | "\"" => Some(0xDE),
        "BACKQUOTE" | "BACKTICK" | "GRAVE" | "`" | "~" => Some(0xC0),
        "MINUS" | "DASH" | "-" | "_" => Some(0xBD),
        "EQUAL" | "EQUALS" | "=" | "+" => Some(0xBB),
        "BRACKETLEFT" | "LEFTBRACKET" | "[" | "{" => Some(0xDB),
        "BRACKETRIGHT" | "RIGHTBRACKET" | "]" | "}" => Some(0xDD),
        "BACKSLASH" | "\\" | "|" => Some(0xDC),
        "NUMPAD0" => Some(0x60),
        "NUMPAD1" => Some(0x61),
        "NUMPAD2" => Some(0x62),
        "NUMPAD3" => Some(0x63),
        "NUMPAD4" => Some(0x64),
        "NUMPAD5" => Some(0x65),
        "NUMPAD6" => Some(0x66),
        "NUMPAD7" => Some(0x67),
        "NUMPAD8" => Some(0x68),
        "NUMPAD9" => Some(0x69),
        "NUMPADMULTIPLY" => Some(0x6A),
        "NUMPADADD" => Some(0x6B),
        "NUMPADSUBTRACT" => Some(0x6D),
        "NUMPADDECIMAL" => Some(0x6E),
        "NUMPADDIVIDE" => Some(0x6F),
        "NUMPADENTER" => Some(0x0D),
        "!" => Some(b'1' as u16),
        "@" => Some(b'2' as u16),
        "#" => Some(b'3' as u16),
        "$" => Some(b'4' as u16),
        "%" => Some(b'5' as u16),
        "^" => Some(b'6' as u16),
        "&" => Some(b'7' as u16),
        "*" => Some(b'8' as u16),
        "(" => Some(b'9' as u16),
        ")" => Some(b'0' as u16),
        _ => {
            if upper.len() == 1 {
                let b = upper.as_bytes()[0];
                if b.is_ascii_uppercase() || b.is_ascii_digit() {
                    return Some(b as u16);
                }
            }
            if let Some(rest) = upper.strip_prefix('F') {
                if let Ok(n) = rest.parse::<u8>() {
                    if (1..=24).contains(&n) {
                        return Some(0x70 + n as u16 - 1);
                    }
                }
            }
            None
        }
    }
}

pub(crate) fn hotkey_vk_is_modifier(vk: u16) -> bool {
    matches!(vk, 0x10 | 0x11 | 0x12 | 0x5B)
}

pub(crate) fn normalize_hotkey_vks(keys: &[String]) -> (Vec<u16>, Vec<String>) {
    let mut modifiers: Vec<u16> = Vec::new();
    let mut primaries: Vec<u16> = Vec::new();
    let mut unmapped: Vec<String> = Vec::new();

    for key in keys {
        match key_name_to_vk(key) {
            Some(vk) if hotkey_vk_is_modifier(vk) => {
                if !modifiers.contains(&vk) {
                    modifiers.push(vk);
                }
            }
            Some(vk) => {
                if !modifiers.contains(&vk) && !primaries.contains(&vk) {
                    primaries.push(vk);
                }
            }
            None => {
                let trimmed = key.trim();
                if !trimmed.is_empty() {
                    unmapped.push(trimmed.to_string());
                }
            }
        }
    }

    modifiers.extend(primaries);
    (modifiers, unmapped)
}

pub(crate) fn hotkey_input_vk(vk: u16) -> u16 {
    match vk {
        // Prefer left-side modifiers when a browser-captured hotkey stores
        // generic modifier names. Some global listeners distinguish them.
        0x10 => 0xA0, // VK_LSHIFT
        0x11 => 0xA2, // VK_LCONTROL
        0x12 => 0xA4, // VK_LMENU
        _ => vk,
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn open_path_with_shell_association(path: &std::path::Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let file: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let operation: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let directory_path = path.parent().unwrap_or_else(|| std::path::Path::new(""));
    let directory: Vec<u16> = directory_path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();

    let result = unsafe {
        ShellExecuteW(
            Some(HWND::default()),
            PCWSTR(operation.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR(directory.as_ptr()),
            SW_SHOWNORMAL,
        )
    };
    let code = result.0 as isize;
    if code > 32 {
        return Ok(());
    }

    let reason = match code {
        2 => "file_not_found",
        3 => "path_not_found",
        5 => "access_denied",
        31 => "no_association",
        _ => "shell_execute_failed",
    };
    Err(format!("{}:{}", reason, code))
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn open_path_with_shell_association(_path: &std::path::Path) -> Result<(), String> {
    Err("unsupported_platform".to_string())
}

#[cfg(target_os = "windows")]
pub(crate) fn send_media_key(vk: u16) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        VIRTUAL_KEY,
    };

    let key_down = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: 0,
                dwFlags: KEYBD_EVENT_FLAGS(0),
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };

    let key_up = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: 0,
                dwFlags: KEYEVENTF_KEYUP,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };

    unsafe {
        SendInput(&[key_down, key_up], std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn send_hotkey_with_timing(keys: &[String], stage_ms: u64, hold_ms: u64) {
    use crate::run_logger;
    use std::thread;
    use std::time::Duration;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, MAPVK_VK_TO_VSC_EX,
        VIRTUAL_KEY,
    };

    #[derive(Clone, Copy)]
    struct HotkeyInputKey {
        vk: u16,
        scan: u16,
        extended: bool,
    }

    fn scan_key_for_vk(vk: u16) -> Option<HotkeyInputKey> {
        let input_vk = hotkey_input_vk(vk);
        let scan = unsafe { MapVirtualKeyW(input_vk as u32, MAPVK_VK_TO_VSC_EX) };
        if scan == 0 {
            return None;
        }
        Some(HotkeyInputKey {
            vk,
            scan: (scan & 0xFF) as u16,
            extended: (scan & 0xFF00) != 0,
        })
    }

    fn key_input(key: HotkeyInputKey, key_up: bool) -> INPUT {
        let mut flags = KEYEVENTF_SCANCODE.0;
        if key_up {
            flags |= KEYEVENTF_KEYUP.0;
        }
        if key.extended {
            flags |= KEYEVENTF_EXTENDEDKEY.0;
        }
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: key.scan,
                    dwFlags: KEYBD_EVENT_FLAGS(flags),
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn send_input_batch(inputs: &[INPUT], event_name: &str) {
        if inputs.is_empty() {
            return;
        }
        unsafe {
            let sent = SendInput(inputs, std::mem::size_of::<INPUT>() as i32);
            if sent != inputs.len() as u32 {
                run_logger::warn(
                    "bindings",
                    event_name,
                    &format!("sent={} expected={}", sent, inputs.len()),
                );
            }
        }
    }

    let (vks, unmapped) = normalize_hotkey_vks(keys);
    if !unmapped.is_empty() {
        run_logger::warn(
            "bindings",
            "hotkey_unmapped_keys",
            &format!("keys={}", unmapped.join("+")),
        );
    }
    if vks.is_empty() {
        run_logger::warn("bindings", "hotkey_no_mapped_keys", "");
        return;
    }

    let mut scan_unmapped = Vec::new();
    let input_keys = vks
        .iter()
        .filter_map(|vk| match scan_key_for_vk(*vk) {
            Some(key) => Some(key),
            None => {
                scan_unmapped.push(vk.to_string());
                None
            }
        })
        .collect::<Vec<_>>();
    if !scan_unmapped.is_empty() {
        run_logger::warn(
            "bindings",
            "hotkey_unmapped_scancodes",
            &format!("vks={}", scan_unmapped.join("+")),
        );
    }
    if input_keys.is_empty() {
        run_logger::warn("bindings", "hotkey_no_mapped_scancodes", "");
        return;
    }

    let modifiers = input_keys
        .iter()
        .copied()
        .filter(|key| hotkey_vk_is_modifier(key.vk))
        .collect::<Vec<_>>();
    let primaries = input_keys
        .iter()
        .copied()
        .filter(|key| !hotkey_vk_is_modifier(key.vk))
        .collect::<Vec<_>>();

    let modifier_down_events = modifiers
        .iter()
        .copied()
        .map(|key| key_input(key, false))
        .collect::<Vec<_>>();
    let primary_down_events = primaries
        .iter()
        .copied()
        .map(|key| key_input(key, false))
        .collect::<Vec<_>>();
    let primary_up_events = primaries
        .iter()
        .rev()
        .copied()
        .map(|key| key_input(key, true))
        .collect::<Vec<_>>();
    let modifier_up_events = modifiers
        .iter()
        .rev()
        .copied()
        .map(|key| key_input(key, true))
        .collect::<Vec<_>>();

    // MIDI translation bursts can contain dozens of identical key triggers.
    // In the zero-delay mode, put the entire chord lifecycle into one ordered
    // SendInput call. This avoids sleeping and prevents unrelated input from
    // interleaving between modifier/key down and up events.
    if stage_ms == 0 && hold_ms == 0 {
        let mut events = Vec::with_capacity(
            modifier_down_events.len()
                + primary_down_events.len()
                + primary_up_events.len()
                + modifier_up_events.len(),
        );
        events.extend(modifier_down_events);
        events.extend(primary_down_events);
        events.extend(primary_up_events);
        events.extend(modifier_up_events);
        send_input_batch(&events, "translation_hotkey_send_partial");
        return;
    }

    send_input_batch(&modifier_down_events, "hotkey_modifier_down_partial");
    if !modifier_down_events.is_empty() && stage_ms > 0 {
        thread::sleep(Duration::from_millis(stage_ms));
    }
    send_input_batch(&primary_down_events, "hotkey_primary_down_partial");
    if hold_ms > 0 {
        thread::sleep(Duration::from_millis(hold_ms));
    }
    send_input_batch(&primary_up_events, "hotkey_primary_up_partial");
    if !modifier_up_events.is_empty() && stage_ms > 0 {
        thread::sleep(Duration::from_millis(stage_ms));
    }
    send_input_batch(&modifier_up_events, "hotkey_modifier_up_partial");
}

#[cfg(target_os = "windows")]
pub(crate) fn send_hotkey(keys: &[String]) {
    // Preserve the more conservative timing used by ordinary hardware bindings.
    send_hotkey_with_timing(keys, 12, 80);
}

// Multiple translations can legitimately hold the same modifier/key at once.
// Track ownership by virtual-key code so one translation releasing its chord
// cannot release a key that another active translation still owns.
fn held_key_reference_transition(counts: &mut HashMap<u16, usize>, vk: u16, pressed: bool) -> bool {
    if pressed {
        let count = counts.entry(vk).or_insert(0);
        let should_send_down = *count == 0;
        *count = count.saturating_add(1);
        should_send_down
    } else {
        match counts.get(&vk).copied() {
            Some(count) if count > 1 => {
                counts.insert(vk, count - 1);
                false
            }
            Some(_) => {
                counts.remove(&vk);
                true
            }
            None => false,
        }
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn send_key_chord_state(keys: &[String], pressed: bool) {
    use crate::run_logger;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        VIRTUAL_KEY,
    };
    static HELD_KEYS: OnceLock<Mutex<HashMap<u16, usize>>> = OnceLock::new();
    let (vks, unmapped) = normalize_hotkey_vks(keys);
    if !unmapped.is_empty() {
        run_logger::warn(
            "translations",
            "held_key_unmapped",
            &format!("keys={}", unmapped.join("+")),
        );
    }
    if vks.is_empty() {
        return;
    }

    let Some(mut counts) = HELD_KEYS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()
    else {
        run_logger::warn(
            "translations",
            "held_key_state_unavailable",
            "key state lock poisoned",
        );
        return;
    };
    let ordered: Vec<u16> = if pressed {
        vks
    } else {
        let mut reversed = vks;
        reversed.reverse();
        reversed
    };
    let mut transitioned_vks = Vec::new();
    let inputs: Vec<INPUT> = ordered
        .into_iter()
        .filter_map(|vk| {
            if !held_key_reference_transition(&mut counts, vk, pressed) {
                return None;
            }
            transitioned_vks.push(vk);
            Some(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: 0,
                        dwFlags: if pressed {
                            KEYBD_EVENT_FLAGS(0)
                        } else {
                            KEYEVENTF_KEYUP
                        },
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            })
        })
        .collect();
    if inputs.is_empty() {
        return;
    }
    unsafe {
        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) as usize;
        if sent != inputs.len() {
            run_logger::warn(
                "translations",
                "held_key_send_partial",
                &format!("sent={} expected={}", sent, inputs.len()),
            );
            // SendInput reports a prefix count. Roll back state transitions for
            // the unsent suffix so a later release can still repair held state.
            for vk in transitioned_vks
                .iter()
                .skip(sent.min(transitioned_vks.len()))
            {
                let _ = held_key_reference_transition(&mut counts, *vk, !pressed);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_key_chord_state(_keys: &[String], _pressed: bool) {}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_media_key(_vk: u16) {
    // no-op on unsupported platforms
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_hotkey(_keys: &[String]) {
    // no-op on unsupported platforms
}

fn classify_cc_candidate(saw_zero: bool, saw_max: bool) -> model::BindingControlKind {
    if saw_zero && saw_max {
        model::BindingControlKind::Button
    } else {
        model::BindingControlKind::Continuous
    }
}

pub(crate) fn cc_learn_value_is_definitely_continuous(value: u8) -> bool {
    value != 0 && value != 127
}

pub(crate) fn classify_learned_control(candidate: &LearnCandidate) -> LearnedControl {
    let mut learned = candidate.control.clone();
    learned.control_kind = match learned.msg_type {
        model::MidiMessageType::Note | model::MidiMessageType::ProgramChange => {
            model::BindingControlKind::Button
        }
        model::MidiMessageType::ControlChange => {
            classify_cc_candidate(candidate.saw_zero, candidate.saw_max)
        }
        model::MidiMessageType::PitchBend | model::MidiMessageType::ChannelPressure => {
            model::BindingControlKind::Continuous
        }
    };
    learned
}

#[cfg(target_os = "windows")]
pub(crate) fn send_mouse_wheel(axis: crate::model::MouseAxis, delta: i32) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };
    if delta == 0 {
        return;
    }
    let flags = match axis {
        crate::model::MouseAxis::Vertical => MOUSEEVENTF_WHEEL,
        crate::model::MouseAxis::Horizontal => MOUSEEVENTF_HWHEEL,
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: delta as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

/// Convert a normalized control value to the 0..65535 absolute mouse range.
pub(crate) fn normalized_mouse_absolute(value: f32) -> i32 {
    (value.clamp(0.0, 1.0) * 65_535.0).round() as i32
}

#[cfg(target_os = "windows")]
pub(crate) fn send_mouse_position(axis: crate::model::MouseAxis, value: f32) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    };
    let normalized = normalized_mouse_absolute(value);
    let (dx, dy) = match axis {
        crate::model::MouseAxis::Horizontal => (normalized, 0),
        crate::model::MouseAxis::Vertical => (0, normalized),
    };
    // MOUSEEVENTF_VIRTUALDESK makes 0..65535 span all monitors, including
    // monitors positioned left/above the primary display.
    let width = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
    if width <= 0 || height <= 0 {
        return;
    }
    // The untouched axis must retain the current cursor coordinate. Query it
    // through GetCursorPos and normalize against the virtual desktop bounds.
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };
    let mut point = POINT::default();
    if unsafe { GetCursorPos(&mut point) }.is_err() {
        return;
    }
    let left = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let top = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let current_x = (((point.x - left).clamp(0, width - 1) as f64 / (width - 1).max(1) as f64)
        * 65_535.0)
        .round() as i32;
    let current_y = (((point.y - top).clamp(0, height - 1) as f64 / (height - 1).max(1) as f64)
        * 65_535.0)
        .round() as i32;
    let (dx, dy) = match axis {
        crate::model::MouseAxis::Horizontal => (dx, current_y),
        crate::model::MouseAxis::Vertical => (current_x, dy),
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}
#[cfg(not(target_os = "windows"))]
pub(crate) fn send_mouse_position(_axis: crate::model::MouseAxis, _value: f32) {}

#[cfg(target_os = "windows")]
pub(crate) fn send_mouse_move(axis: crate::model::MouseAxis, delta: i32) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_MOVE, MOUSEINPUT,
    };
    if delta == 0 {
        return;
    }
    let (dx, dy) = match axis {
        crate::model::MouseAxis::Horizontal => (delta, 0),
        crate::model::MouseAxis::Vertical => (0, delta),
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}
#[cfg(not(target_os = "windows"))]
pub(crate) fn send_mouse_move(_axis: crate::model::MouseAxis, _delta: i32) {}

#[cfg(target_os = "windows")]
pub(crate) fn send_mouse_button(button: crate::model::MouseButton, pressed: bool) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, MOUSEINPUT,
    };
    let flags = match (button, pressed) {
        (crate::model::MouseButton::Left, true) => MOUSEEVENTF_LEFTDOWN,
        (crate::model::MouseButton::Left, false) => MOUSEEVENTF_LEFTUP,
        (crate::model::MouseButton::Right, true) => MOUSEEVENTF_RIGHTDOWN,
        (crate::model::MouseButton::Right, false) => MOUSEEVENTF_RIGHTUP,
        (crate::model::MouseButton::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
        (crate::model::MouseButton::Middle, false) => MOUSEEVENTF_MIDDLEUP,
        (crate::model::MouseButton::X1, true) => MOUSEEVENTF_XDOWN,
        (crate::model::MouseButton::X1, false) => MOUSEEVENTF_XUP,
        (crate::model::MouseButton::X2, true) => MOUSEEVENTF_XDOWN,
        (crate::model::MouseButton::X2, false) => MOUSEEVENTF_XUP,
    };
    // XBUTTON1/XBUTTON2 are mouseData values, not MOUSEEVENTF flags.
    let mouse_data = match button {
        crate::model::MouseButton::X1 => 0x0001,
        crate::model::MouseButton::X2 => 0x0002,
        _ => 0,
    };
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: mouse_data,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}
#[cfg(not(target_os = "windows"))]
pub(crate) fn send_mouse_button(_button: crate::model::MouseButton, _pressed: bool) {}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_mouse_wheel(_axis: crate::model::MouseAxis, _delta: i32) {}

#[cfg(test)]
mod tests {
    use super::{held_key_reference_transition, normalized_mouse_absolute};
    use std::collections::HashMap;

    #[test]
    fn absolute_mouse_range_clamps_and_scales() {
        assert_eq!(normalized_mouse_absolute(-1.0), 0);
        assert_eq!(normalized_mouse_absolute(0.5), 32768);
        assert_eq!(normalized_mouse_absolute(2.0), 65535);
    }

    #[test]
    fn shared_key_is_released_only_after_last_owner_releases() {
        let mut counts = HashMap::new();
        assert!(held_key_reference_transition(&mut counts, 0x11, true));
        assert!(!held_key_reference_transition(&mut counts, 0x11, true));
        assert!(!held_key_reference_transition(&mut counts, 0x11, false));
        assert_eq!(counts.get(&0x11), Some(&1));
        assert!(held_key_reference_transition(&mut counts, 0x11, false));
        assert!(!counts.contains_key(&0x11));
    }

    #[test]
    fn unmatched_release_does_not_emit_key_up() {
        let mut counts = HashMap::new();
        assert!(!held_key_reference_transition(&mut counts, 0x20, false));
        assert!(counts.is_empty());
    }
}

#[cfg(test)]
mod hotkey_name_tests {
    use super::{key_name_to_vk, normalize_hotkey_vks};

    #[test]
    fn alt_tab_is_a_valid_two_key_chord() {
        assert_eq!(key_name_to_vk("ALT"), Some(0x12));
        assert_eq!(key_name_to_vk("TAB"), Some(0x09));
        let (keys, unmapped) = normalize_hotkey_vks(&["ALT".into(), "TAB".into()]);
        assert!(unmapped.is_empty());
        assert_eq!(keys, vec![0x12, 0x09]);
    }
}
