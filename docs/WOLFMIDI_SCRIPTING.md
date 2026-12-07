# WolfMIDI Embedded Scripting (current API)

WolfMIDI embeds the Rhai scripting language for translation actions. Scripts run inside the application and do not require AutoHotkey or a separate executable.

## MIDI context

Every execution receives these read-only variables:

| Variable | Meaning |
|---|---|
| `value` | Normalized MIDI value, 0.0–1.0 |
| `has_previous` | Whether a previous normalized value exists |
| `previous_value` | Previous normalized value, or -1.0 when unavailable |
| `raw_value` | Original MIDI integer (7-bit or 14-bit value) |
| `channel` | MIDI channel, zero-based |
| `controller` | Note/controller number |
| `device_id` | Input device identifier |
| `translation_id` | ID of the translation executing the script |

## Available functions

- `key_tap("CTRL+SHIFT+S")` — tap one key or a chord.
- `mouse_move("x", 120)` — move the pointer relatively.
- `mouse_position("y", 0.5)` — set an absolute normalized axis position.
- `mouse_scroll("vertical", -120)` — scroll the mouse wheel.
- `mouse_click("left")` — click a mouse button.
- `log("message")` or `print("message")` — write a bounded message to the application log.

### MIDI output

All MIDI functions take the exact output-device ID used by Wolf's MIDI output routing (currently formatted as `midi:N`; the Translations editor can populate this from detected output devices). Channels are zero-based (0–15). Each call returns `true` when Wolf successfully sends the message and `false` when validation, device lookup, connection, or transmission fails.

- `midi_cc(device_id, channel, controller, value)` — send Control Change (controller/value 0–127).
- `midi_pitch_bend(device_id, channel, value)` — send 14-bit pitch bend (0–16383; center is 8192).
- `midi_program_change(device_id, channel, program)` — send Program Change (0–127).
- `midi_note_on(device_id, channel, note, velocity)` — send Note On (note 0–127, velocity 1–127).
- `midi_note_off(device_id, channel, note)` — send Note Off (note 0–127).
- `midi_sysex(device_id, hex_bytes)` — send a complete SysEx packet expressed as hexadecimal text, including `F0` at the start and `F7` at the end. The packet is limited to 1024 bytes and interior data bytes must be 7-bit.

Example:

```rhai
if has_previous && value >= 0.5 && previous_value < 0.5 {
    midi_cc("YOUR_OUTPUT_DEVICE_ID", 0, 20, 127);
    midi_note_on("YOUR_OUTPUT_DEVICE_ID", 0, 60, 100);
}
if has_previous && value < 0.5 && previous_value >= 0.5 {
    midi_note_off("YOUR_OUTPUT_DEVICE_ID", 0, 60);
}
```

### OSC output

OSC helpers send one UDP OSC message with one scalar argument. They return `true` on a successful UDP send and `false` for invalid input or send failure.

- `osc_float(host, port, address, value)` — OSC type tag `f` (32-bit float).
- `osc_int(host, port, address, value)` — OSC type tag `i` (32-bit signed integer).
- `osc_string(host, port, address, value)` — OSC type tag `s` (UTF-8 string, up to 1024 bytes).

Example: `osc_float("127.0.0.1", 9000, "/wolfmidi/fader", value);`

OSC addresses must begin with `/`; ports must be 1–65535. The API intentionally does not support OSC bundles, arrays, blobs, or scheduled timetags. Scripts can send UDP to the host and port explicitly specified by the script, so only run scripts you trust.

## Example: trigger once when a fader crosses 75%

```rhai
if has_previous && value >= 0.75 && previous_value < 0.75 {
    key_tap("CTRL+SHIFT+S");
    log("Fader crossed the 75% threshold");
}
```

## Example: use the continuous value

```rhai
let scaled = value * 2.0;
if scaled > 1.0 {
    mouse_scroll("vertical", ((scaled - 1.0) * 240.0) as int);
}
```

## Safety limits

- Script source is limited to 16 KiB.
- Each run has a 20,000-operation limit, bounded call depth, and bounded collection sizes.
- At most 32 system-output API calls (keyboard, mouse, MIDI, or OSC) and 10 log messages are accepted per execution.
- File-backed module imports and dynamic `eval` are disabled.
- Scripts have no arbitrary filesystem, process, or Tauri access. Network output is limited to the explicit OSC scalar-send functions described above; there is no general socket API.

## Not yet part of the scripting API

The Translations page provides **Test with simulated MIDI**. It executes the selected script with a synthetic event (`value=0.75`, previous value `0.5`, raw value `96`) in dry-run mode: keyboard, mouse, MIDI, and OSC outputs are validated but never sent. It catches runtime errors and confirms successful script execution. Custom test-event controls, reusable modules, persistent script state, and asynchronous timers are not implemented. **Validate selected script** remains a syntax-only check.
