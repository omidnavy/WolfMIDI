use crate::runtime_helpers::{hotkey_input_vk, hotkey_vk_is_modifier, normalize_hotkey_vks};

#[cfg(target_os = "windows")]
pub(crate) fn send_translation_hotkeys_batch(chords: &[Vec<String>]) {
    use crate::run_logger;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, MAPVK_VK_TO_VSC_EX,
        VIRTUAL_KEY,
    };

    #[derive(Clone, Copy)]
    struct InputKey {
        vk: u16,
        scan: u16,
        extended: bool,
    }

    fn scan_key(vk: u16) -> Option<InputKey> {
        let input_vk = hotkey_input_vk(vk);
        let scan = unsafe { MapVirtualKeyW(input_vk as u32, MAPVK_VK_TO_VSC_EX) };
        (scan != 0).then_some(InputKey {
            vk,
            scan: (scan & 0xFF) as u16,
            extended: (scan & 0xFF00) != 0,
        })
    }

    fn key_event(key: InputKey, key_up: bool) -> INPUT {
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

    if chords.is_empty() {
        return;
    }

    // Keep every tap's complete down/up lifecycle in a single ordered input
    // array. Repeated taps therefore become DOWN, UP, DOWN, UP ... with no
    // per-tap SendInput call, sleep, or artificial key-hold interval.
    let mut inputs: Vec<INPUT> = Vec::with_capacity(chords.len().saturating_mul(4));
    let mut unmapped = Vec::new();
    let mut unmapped_scans = Vec::new();

    for chord in chords {
        let (vks, missing) = normalize_hotkey_vks(chord);
        unmapped.extend(missing);
        let mut mapped = Vec::with_capacity(vks.len());
        for vk in vks {
            if let Some(key) = scan_key(vk) {
                mapped.push(key);
            } else {
                unmapped_scans.push(vk.to_string());
            }
        }
        if mapped.is_empty() {
            continue;
        }

        let modifiers = mapped
            .iter()
            .copied()
            .filter(|key| hotkey_vk_is_modifier(key.vk))
            .collect::<Vec<_>>();
        let primaries = mapped
            .iter()
            .copied()
            .filter(|key| !hotkey_vk_is_modifier(key.vk))
            .collect::<Vec<_>>();

        inputs.extend(modifiers.iter().copied().map(|key| key_event(key, false)));
        inputs.extend(primaries.iter().copied().map(|key| key_event(key, false)));
        inputs.extend(
            primaries
                .iter()
                .rev()
                .copied()
                .map(|key| key_event(key, true)),
        );
        inputs.extend(
            modifiers
                .iter()
                .rev()
                .copied()
                .map(|key| key_event(key, true)),
        );
    }

    if !unmapped.is_empty() {
        run_logger::warn(
            "translations",
            "hotkey_unmapped_keys",
            &format!("keys={}", unmapped.join("+")),
        );
    }
    if !unmapped_scans.is_empty() {
        run_logger::warn(
            "translations",
            "hotkey_unmapped_scancodes",
            &format!("vks={}", unmapped_scans.join("+")),
        );
    }
    if inputs.is_empty() {
        return;
    }

    unsafe {
        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        if sent != inputs.len() as u32 {
            run_logger::warn(
                "translations",
                "hotkey_batch_send_partial",
                &format!("sent={} expected={}", sent, inputs.len()),
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_translation_hotkeys_batch(_chords: &[Vec<String>]) {}

/// Emit an explicit key-down or key-up stroke for the translation action
/// modes. Unlike KeyHold's reference-counted state, Up deliberately releases
/// the supplied chord even when another translation originally pressed it.
#[cfg(target_os = "windows")]
pub(crate) fn send_translation_key_state(keys: &[String], pressed: bool) {
    use crate::run_logger;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, MAPVK_VK_TO_VSC_EX,
        VIRTUAL_KEY,
    };

    let (vks, unmapped) = normalize_hotkey_vks(keys);
    if !unmapped.is_empty() {
        run_logger::warn(
            "translations",
            "hotkey_unmapped_keys",
            &format!("keys={}", unmapped.join("+")),
        );
    }
    let ordered = if pressed {
        vks
    } else {
        vks.into_iter().rev().collect()
    };
    let inputs = ordered
        .into_iter()
        .filter_map(|vk| {
            let input_vk = hotkey_input_vk(vk);
            let scan = unsafe { MapVirtualKeyW(input_vk as u32, MAPVK_VK_TO_VSC_EX) };
            if scan == 0 {
                return None;
            }
            let mut flags = KEYEVENTF_SCANCODE.0;
            if !pressed {
                flags |= KEYEVENTF_KEYUP.0;
            }
            if (scan & 0xFF00) != 0 {
                flags |= KEYEVENTF_EXTENDEDKEY.0;
            }
            Some(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: (scan & 0xFF) as u16,
                        dwFlags: KEYBD_EVENT_FLAGS(flags),
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            })
        })
        .collect::<Vec<_>>();
    if inputs.is_empty() {
        return;
    }
    unsafe {
        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        if sent != inputs.len() as u32 {
            run_logger::warn(
                "translations",
                "key_state_send_partial",
                &format!("sent={} expected={}", sent, inputs.len()),
            );
        }
    }
}

/// Send a repeated key-down for the non-modifier keys in an already-held chord.
///
/// This deliberately does not send KEYUP. Windows accepts repeated system
/// key-down messages while ALT remains held; ALT+TAB therefore advances the
/// task switcher without creating a release edge for TAB or ALT.
#[cfg(target_os = "windows")]
pub(crate) fn repeat_translation_key_primaries(keys: &[String]) {
    use crate::run_logger;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_SCANCODE, MAPVK_VK_TO_VSC_EX, VIRTUAL_KEY,
    };

    let (vks, unmapped) = normalize_hotkey_vks(keys);
    if !unmapped.is_empty() {
        run_logger::warn(
            "translations",
            "hotkey_unmapped_keys",
            &format!("keys={}", unmapped.join("+")),
        );
    }

    // Modifiers were pressed by the first Down event and must remain held.
    // Re-inject only primary-key DOWN events; do not emit KEYUP in this path.
    let inputs = vks
        .into_iter()
        .filter(|vk| !hotkey_vk_is_modifier(*vk))
        .filter_map(|vk| {
            let input_vk = hotkey_input_vk(vk);
            let scan = unsafe { MapVirtualKeyW(input_vk as u32, MAPVK_VK_TO_VSC_EX) };
            if scan == 0 {
                run_logger::warn(
                    "translations",
                    "hotkey_unmapped_scancode",
                    &format!("vk={vk}"),
                );
                return None;
            }
            let mut flags = KEYEVENTF_SCANCODE.0;
            if (scan & 0xFF00) != 0 {
                flags |= KEYEVENTF_EXTENDEDKEY.0;
            }
            Some(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: (scan & 0xFF) as u16,
                        dwFlags: KEYBD_EVENT_FLAGS(flags),
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            })
        })
        .collect::<Vec<_>>();
    if inputs.is_empty() {
        return;
    }
    unsafe {
        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        if sent != inputs.len() as u32 {
            run_logger::warn(
                "translations",
                "key_repeat_send_partial",
                &format!("sent={} expected={}", sent, inputs.len()),
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn send_translation_key_state(_keys: &[String], _pressed: bool) {}

#[cfg(not(target_os = "windows"))]
pub(crate) fn repeat_translation_key_primaries(_keys: &[String]) {}
