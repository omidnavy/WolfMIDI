# MIDI Translations

MIDI Translations are profile-owned rules that run alongside WolfMIDI's existing audio bindings. They do not replace or change volume, mute, effect, integration, plugin, or soundboard bindings.

Each profile can also organize its MIDI Actions into **Translation Folders**. Folders provide group-level activation without changing each action's own enabled state: disabling a folder temporarily suppresses every assigned action, while each action keeps its individual enabled/disabled setting. Enabling the folder restores only the actions that are individually enabled. Folder activation never affects Unfiled actions or changes execution order. Assign an action to a folder from its card, or leave it in **Unfiled**. Deleting a folder moves its actions back to Unfiled; it never deletes the actions. Folder names, activation state, and assignments are stored inside the profile and are preserved by profile import and export.

Create and edit use separate dialogs so a new-action form cannot be confused with an existing action's editor. Changes to an existing action continue to autosave to the active profile.

## Input matching

Each rule can match a MIDI device, channel, controller, and message type. Leave device/channel/controller unset to match any value for that field. The event's MIDI value is retained and normalized through the configured input range, deadzone, and curve. For paired CC input, configure the translation against the MSB controller number (0–31); its normalized value automatically uses the full 14-bit range once both halves have been observed. Seven-bit CC values cover 0–127; events with a fourteen-bit value retain the 0–16383 range. Standard paired 14-bit CCs are recognized automatically: controllers 0–31 are the MSB and controllers 32–63 are their matching LSB (for example, CC 7 + CC 39). Once both halves have been received on a channel, the MSB controller event carries the combined 14-bit value. An LSB update refreshes that paired MSB event so translations receive the finer movement even when the hardware sends only the low byte. The original LSB event is also emitted unchanged, and the MSB's ordinary 7-bit value is preserved, so existing 7-bit bindings continue to work.

## Multiple bindings, raw-value conditions, and event consumption

Translations are evaluated in profile list order. Multiple rules may match the same device/channel/controller/message and all eligible rules run for the same MIDI event by default. Use **Move up** / **Move down** in the editor to control evaluation order. Every rule has its own action and state, so the same fader can simultaneously control an audio target through the existing binding system and trigger independent translation actions.

Raw-value conditions support `exact`, `oneOf`, `range`, `greaterThan`, and `lessThan` in addition to the unfiltered `any` mode. `oneOf` stores a set of raw MIDI values, for example `{ "mode": "oneOf", "values": [0, 1] }`. Use one rule for `CC 48` values `0` or `1` → `LEFT`, and a second rule for values `126` or `127` → `RIGHT`.

For a discrete raw-value condition, **every matching incoming MIDI message is a separate trigger**. A stream such as `0, 0, 0, 1, 1, 1, 126, 127, 126, 1, 0` therefore dispatches three low-value LEFT triggers, three more LEFT triggers for the next `1`s, three RIGHT triggers for `126/127/126`, and two final LEFT triggers. Repeated identical CC events are preserved in the MIDI queue whenever an active discrete-value translation matches that signal. Unfiltered continuous CCs retain latest-value coalescing for performance.

Keep the optional input direction set to `any` when repeated values must trigger. `change` deliberately ignores consecutive events with an identical raw value; `increase` and `decrease` likewise filter by movement direction.
Discrete key-chord triggers are placed on a dedicated FIFO worker and injected as one ordered Windows keyboard-input batch per chord. This keeps rapid MIDI bursts from blocking the MIDI dispatcher on per-key sleeps. The original MIDIMaster-compatible hardware binding hotkey timing is unchanged. The preserved-event queue holds up to 4096 pending discrete messages before reporting overflow.

The visual editor supports raw MIDI value conditions in addition to continuous value mapping:

- `any`: preserve the entire continuous signal (the default).
- `exact`: match one raw value, for example `1` or `127`.
- `range`: match an inclusive raw-value range.
- `greaterThan` / `lessThan`: match values strictly above/below a boundary.

For one-shot actions such as key chords, clicks, macros, and one-shot MIDI messages, a discrete value condition fires once for **each incoming MIDI message** that matches. A repeated stream of `1, 1, 1` therefore fires three times; it does not need to leave the value and re-enter it. These conditions use raw 7-bit values (`0..127`) or raw 14-bit values (`0..16383`); the fader curve remains a separate continuous mapping for actions that need it.

Enable **Stop later bindings** on a translation to consume the matching event after that rule's action is evaluated. Remaining translation rules and the original MIDIMaster-compatible audio binding/auxiliary path do not receive that event. This is per-rule and can be limited to an exact value or range.

### Per-rule cooldown (CoyoteMIDI-style)

Each translation has an optional **Cooldown after trigger** setting, entered in seconds and stored as milliseconds. It is the same kind of per-pairing cooldown described by CoyoteMIDI: after a rule executes, that rule ignores further matching events until its cooldown expires. A value of `0` (the default) disables cooldown and does not debounce or suppress repeats. For example, a `0.25` second cooldown allows at most one action execution from that rule every 250 ms; events ignored during the cooldown are not buffered for later replay. Cooldown state is independent for each rule and resets when a profile is activated. Stateful key/mouse holds still release as soon as their input condition ends, even while the cooldown is active.

## Muting MIDI input signals

The **Muted MIDI input signals** section adds persistent profile-level input filters. A mute may match any combination of physical device ID, channel, controller/note, and message type. When enabled, a matching hardware event is blocked before MIDI modifiers, translations, standard audio bindings, and auxiliary controls. **Mute this signal** on a translation creates a mute using that translation's MIDI input selectors; the mute can then be narrowed, disabled, or removed in the mute list. Muting is distinct from event consumption: a mute blocks every matching event, while consumption only stops downstream processing for the particular event that matched a consuming translation.

## Scope

- `global`: rule is eligible for every foreground application.
- `application` + `focused`: only eligible while the named executable owns the foreground window.
- `application` + `running`: eligible while the named executable is present in the Windows process list.
- `application` + `notRunning`: eligible while that executable is absent.

Global rules and matching application rules are additive: both can run for the same MIDI event. Process state is cached briefly to avoid enumerating Windows processes for every high-rate fader event. A 100 ms background watcher releases held keys, mouse buttons, and MIDI notes as soon as an application-specific rule becomes ineligible, even if the MIDI controller stops sending events.

## Actions currently implemented

- `keyChord`: supports four stroke types. `stroke` sends a quick press/release; `down` presses and remains held until an `up` rule (or rule/profile cleanup) releases the same chord; `up` explicitly releases the chord, including one pressed by another translation; `hold` adds a release policy. `hold` + `match` follows the active/inactive input state, `toggle` alternates between down and up on each trigger, and `duration` releases automatically after the configured duration. For unfiltered `any`, Stroke/Down/Toggle/Duration trigger on the upward 0.5 crossing, while Up triggers on the falling crossing and Match follows both edges. For a discrete raw-value condition (`exact`, `oneOf`, `range`, `greaterThan`, or `lessThan`), each matching incoming MIDI message is a trigger, including repeated identical values. A `duration` trigger extends the active hold for that rule.
- `keyHold`: legacy threshold-based held chord action. It presses while the normalized value is at or above `threshold`, and releases it when the value falls below the threshold or when the rule/profile deactivates. It retains shared-key reference counting with other legacy key holds.
- `keySequence`: sends ordered key combinations. New steps default to 0 ms delay; an all-zero-delay sequence is emitted as one ordered Windows input batch, with each key-down immediately followed by its key-up and no artificial hold or inter-step wait. Explicit per-step delays remain available when pacing is desired. Repeated `keyChord` triggers are queued FIFO and any already-pending burst is submitted together in one Windows input batch. It uses the same discrete-event trigger behavior as `keyChord`, but only one sequence per translation runs at a time; a new trigger while that sequence is still running is ignored rather than interleaved.
- `valueKeyBands`: sends the configured key combination when entering a value band.
- `mouseWheel`: converts changes in normalized value into vertical or horizontal wheel movement.
- `mouseMove`: converts changes in normalized value into relative horizontal or vertical pointer movement. `scale` controls sensitivity.
- `mouseButton`: holds the selected mouse button while the normalized value is at or above `threshold`, and releases it below the threshold.
- `oscFloat`: sends an OSC float message over UDP to the configured host, port, and address.
- `midiControlChange`: sends a MIDI CC value (0–127) to the selected MIDI output port.
- `midiPitchBend`: sends a full-range 14-bit pitch-bend value to the selected MIDI output port.
- `midiNote`: sends note-on when the normalized value crosses `threshold` and note-off when it falls below; note-on velocity follows the fader value.
- `midiProgramChange`: sends the selected program once when the normalized value crosses `threshold` upward for an unfiltered continuous input; with a discrete raw-value condition, every matching MIDI message triggers it.
- `midiSysEx`: sends a complete SysEx packet once on an upward threshold crossing for an unfiltered continuous input; with a discrete raw-value condition, every matching MIDI message triggers it. Packets must start with `F0`, end with `F7`, contain only 7-bit data bytes internally, and be no larger than 1024 bytes.
- `macro`: starts an existing WolfMIDI macro binding by binding ID when the normalized value crosses `threshold` for an unfiltered continuous input; with a discrete raw-value condition, every matching MIDI message triggers it. It reuses WolfMIDI's existing macro runner, including its wait and parallel steps.
- `script`: executes embedded Rhai code in Wolf with MIDI context and bounded keyboard/mouse/MIDI/OSC/logging functions. Source is limited to 16 KiB; the interpreter limits operations, call depth, variables, functions, expression depth, strings, arrays, and maps. File imports and dynamic `eval` are disabled. Each embedded translation has a 16 ms cooldown and a separate global limit of 60 executions per second, preserving a 60 Hz fader update rate. External process launches have their own global limit of 20 starts per second.
- `scriptCommand`: starts the configured executable with the configured arguments; when `pass_value` is true, the normalized value (0.0–1.0) is appended as an argument; when `pass_raw_value` is true, the original seven-bit (0–127) or fourteen-bit (0–16383) value is appended as another argument. Configured argument strings also support `{value}`, `{raw}`, `{channel}`, `{controller}`, and `{device}` substitutions. Starts are throttled to at most one per translation every 20 ms and use the separate global external-process launch budget of 20 starts per second.
- `autoHotkey`: opens the configured script using the Windows shell's registered file association. A discrete raw-value condition can trigger this for every matching message.

## Example: continuous fader to MIDI CC

```json
{
  "id": "fader-to-midi",
  "name": "Fader to MIDI CC",
  "enabled": true,
  "input": {
    "device_id": null,
    "channel": null,
    "controller": 7,
    "message_type": "ControlChange"
  },
  "scope": { "mode": "global" },
  "action": {
    "type": "midiControlChange",
    "device_id": "midi:0",
    "channel": 0,
    "controller": 1
  },
  "input_min": 0,
  "input_max": 127,
  "output_min": 0,
  "output_max": 1,
  "curve": "linear",
  "deadzone": 0
}
```

The `device_id` in the output action must identify a MIDI output port. Use the MIDI output device list in WolfMIDI to identify the correct port ID.

## Scripts

`scriptCommand` is an explicit process launch outside the embedded runtime. Only configure executables and scripts you trust. For example, to run a PowerShell file, set `executable` to `powershell.exe`, set arguments to `-NoProfile`, `-File`, and the script path, then set `pass_value` and/or `pass_raw_value` to true. The script receives the normalized value and, optionally, the original raw MIDI value as command-line arguments. The `scriptCommand` action does not evaluate the profile text itself; embedded code is supported only by the separate, restricted `script` action.

## Current limitations

- OSC input is available as an opt-in UDP listener; bounded OSC bundles are supported, while multi-argument messages are not.
- MIDI translation output supports Control Change, pitch bend, notes, threshold-triggered Program Change, and validated threshold-triggered SysEx output. MIDI output port selection still requires the port ID shown by WolfMIDI.
- Embedded scripts currently run independently for each matching MIDI event and do not yet provide persistent global state, user-defined reusable modules, timers, or asynchronous tasks. Existing WolfMIDI macros can be triggered by translation rules using the `macro` action, but the macro editor itself remains in the existing bindings UI.
- `keyChord` exposes Coyote-style Stroke/Down/Up/Hold keyboard output modes with Match/Toggle/Duration hold policies. `keyHold` remains available for legacy threshold-based held chords and preserves its existing shared-key reference counting.
- The Translations page provides a visual rule editor for rule IDs/names, enable state, MIDI device/channel/controller/message type, direction, input/output ranges, deadzone, curve, global or application activation, and all supported output action parameters. MIDI learn can populate the selected rule’s input. Key sequences and value bands have structured row editors (including per-step delay and per-band min/max/key settings); SysEx bytes have a hexadecimal byte editor. Rules can be searched, filtered by enabled state, reordered, duplicated, and deleted. Each rule displays inline configuration checks, and save validates required fields, duplicate IDs, numeric ranges, and MIDI input bounds before persisting. The advanced JSON editor remains available for full-fidelity editing and compatibility. The configurable simulator can test embedded scripts with user-supplied event values in dry-run mode. Translation cards also show a mapped-value dry-run preview for the configured raw input; this preview does not dispatch the selected action.
- This subsystem is Windows-oriented for process matching and mouse/keyboard injection. Non-Windows helper implementations are no-ops.


## Direction filtering for faders and encoders

Each MIDI input can optionally filter by raw-value direction: `any` (default), `increase`, `decrease`, or `change`. Direction is measured against the previous raw event for that translation, before output-range mapping or curve processing. This means an increasing physical fader remains an increase even when its output range is reversed. The first event establishes the baseline; `any` and `change` accept it, while `increase` and `decrease` wait for a subsequent event.

## Ordered MIDI modifier pipeline

Profiles may include a `midi_modifiers` array. Enabled modifiers run in array order against a private copy of each incoming MIDI event before translation matching. This pipeline is deliberately isolated: the existing WolfMIDI audio-binding path still receives the original, unmodified event, so adding a translation modifier cannot silently change volume or mute assignments. A modifier's input selectors are evaluated against the event as modified by earlier rules, which permits intentional chains such as device remapping followed by controller filtering.

Supported modifier fields:

- `input_device_id`, `input_channel`, `input_controller`, `input_message_type`: optional match selectors; `null` means any.
- `output_device_id`, `output_channel`, `output_controller`: optional remapping fields.
- `note_transpose`: semitones to add to Note message numbers, clamped to 0–127.
- `note_zone_min`, `note_zone_max`: optional inclusive note-number bounds (0–127). When configured, Note messages outside the range do not match this modifier; non-Note messages are unaffected by the zone filter.
- `zone_output_channel`: optional output channel (0–15) for matching Note messages.
- `zone_note_offset`: additional semitone offset for Note messages in the configured zone, clamped to 0–127 after transposition.
- `value_scale`, `value_offset`, `invert_value`, `curve`: transform velocity/continuous value in normalized space while retaining 7-bit or 14-bit resolution.
- `suppress_matching`: prevents a matching event from reaching translation rules, without suppressing the original audio binding.

The Modifiers page exposes visual controls for filters, routing, transpose, value transforms, and note-zone ranges, plus an advanced JSON editor. Modifier IDs must be unique within a profile; at most 128 modifiers are accepted. Values are validated before profile save/import. Existing profiles deserialize the new optional zone fields with backward-compatible defaults.

Example:

```json
{
  "midi_modifiers": [
    {
      "id": "transpose-notes",
      "name": "Transpose notes up one octave",
      "enabled": true,
      "input_device_id": null,
      "input_channel": null,
      "input_controller": null,
      "input_message_type": "Note",
      "output_device_id": null,
      "output_channel": null,
      "output_controller": null,
      "note_transpose": 12,
      "value_scale": 1.0,
      "value_offset": 0.0,
      "invert_value": false,
      "curve": "linear",
      "suppress_matching": false
    }
  ]
}
```


## OSC input (UDP)

OSC input is opt-in. Set the `WOLF_OSC_LISTEN_PORT` environment variable to a non-zero UDP port before starting Wolf (for example, `9000`). Wolf binds to `127.0.0.1` by default, so only applications on the same PC can send to it. To expose OSC input to another device on your LAN, set `WOLF_OSC_BIND_ADDR` to the PC’s specific LAN IP (for example, `192.168.1.20`) before launching Wolf. The listener has no authentication; when using a LAN bind, restrict the UDP port with Windows Firewall and use a trusted network. Avoid binding to `0.0.0.0` unless you deliberately want to listen on every IPv4 interface. Leave the port variable unset to keep the listener disabled.

OSC messages with one `f`, `i`, `h`, or `d` argument are accepted, including messages inside nested bundles (up to four bundle levels and 64 messages per packet). Only bundles with the OSC immediate timetag are accepted; scheduled bundles are rejected rather than fired early. Accepted events are delivered immediately and in packet order. The listener limits delivery with a token bucket set to 4,096 decoded events per second and a maximum burst of 4,096 events; packets that exceed the available token budget are dropped whole, so a bundle is never partially applied. Float arguments use the conventional `0.0..1.0` range; 32-bit integer arguments are normalized from `0..127`, and 64-bit integer arguments from `0..16383`. Values outside those ranges are clamped. Strings, booleans, and multi-argument messages are not supported. Malformed messages, non-zero string padding, trailing payload bytes, and invalid or non-four-byte-aligned bundle element lengths and non-immediate bundle timetags are rejected.

Each OSC address is exposed as a virtual MIDI device ID in the form `osc:/your/address`. Use that exact value as a translation input `device_id`; use the final numeric path segment as the controller when it is `0..127` (otherwise Wolf derives a stable controller number from the address). The virtual event is a Control Change on channel 0 and carries a 14-bit value, so it can drive the same continuous translation actions as a MIDI fader. OSC input events enter the translation pipeline only; they do not alter the existing physical MIDI audio-binding path.

Example: an OSC sender transmitting `/desk/fader/7` with a float value from `0.0` to `1.0` produces device ID `osc:/desk/fader/7`, controller `7`, and a 14-bit continuous value. Configure a translation for that device, controller 7, and Control Change.

## Keyboard output modes, hold behavior, and sequences

`keyChord` provides the Coyote-style stroke modes:

- **Stroke** — send a quick press and release for the chord.
- **Down** — send key-down and leave the chord held. A matching **Up** rule (or rule/profile cleanup) releases it.
- **Up** — send key-up for the chord, including a key pressed by another translation.
- **Hold** — choose one release policy: **Match** follows the input's active/inactive state; **Toggle** flips the held state on every trigger; **Duration** holds the chord for the configured number of milliseconds. Each new matching Duration event extends that rule's hold window.

Typed shortcut fields accept plus-separated chords such as `ALT+TAB` and `CTRL+SHIFT+S` as well as the older comma-separated key format. Windows reserves Alt+Tab for task switching, so the recorder may not capture it; use the **Use Alt+Tab** preset or type `ALT+TAB` directly. New key-sequence steps default to zero delay, and an all-zero sequence is emitted as a single ordered Windows `SendInput` batch. Explicit step delays remain available when pacing is desired.

The legacy `keyHold` action sends a key-down transition when its normalized input reaches the configured threshold and sends key-up when the input falls below it or the translation becomes ineligible. It reference-counts held virtual keys across legacy key-hold translations: if two active translations both hold `CTRL`, releasing one does not release the other translation's modifier. `keyChord` Down/Up deliberately uses explicit key-state semantics so an Up rule can release a key held by another translation.

`keySequence` is edge-triggered. Only one sequence per translation can run at a time; a rapid second activation while that sequence is still running is ignored rather than interleaved with the first sequence. Separate translations can still run independent sequences.


## Mouse control

Mouse actions can be driven by any continuous MIDI input, including paired 14-bit CC faders:

- `mousePosition` maps the normalized input directly to the horizontal (`horizontal`) or vertical (`vertical`) coordinate of the Windows virtual desktop. This is an absolute destination (0% to 100% of that virtual-desktop axis), not a pixel distance. It is intended for fader-controlled screen positioning. Use two rules/faders for independent X and Y control. The virtual desktop includes secondary monitors and monitors positioned left or above the primary display.
- `mouseMove` provides relative movement in three modes:
  - **Continuous** (the default, including for older profiles): a fader's change in normalized position moves the cursor proportionally. `scale` is the total number of pixels travelled across the configured input range. A negative scale reverses direction. Standard 7-bit CC uses 0–127; 14-bit input can use 0–16383.
  - **Step**: each incoming MIDI event that matches the rule's raw-value condition emits one fixed pixel nudge. `scale` is the signed number of pixels per event: positive moves right/down; negative moves left/up. This mode is intended for jog wheels and encoders. Use a raw-value condition such as `oneOf` with `[0, 1]` for right and `[126, 127]` for left.
  - **Trigger**: move by a configured fixed pixel offset once when an unfiltered input crosses the activation threshold. Positive `scale` moves right/down; negative moves left/up. The threshold is configurable. With a discrete raw-value condition, every matching message becomes its own trigger. This mode is intended for buttons and one-shot nudges; it does not move on button release when using the default `any` condition.
- `mouseWheel` provides vertical or horizontal scrolling with a configurable scale.
- `mouseButton` holds Left, Right, Middle, X1, or X2 while the input remains above its threshold. This can be combined with `mousePosition` rules to drag.
- `mouseClick` sends a press/release pair on the upward threshold crossing for Left, Right, Middle, X1, or X2.

Button-triggered fixed-offset example (move 48 pixels left when the input activates):

```json
{
  "type": "mouseMove",
  "mode": "trigger",
  "axis": "horizontal",
  "scale": -48,
  "threshold": 0.5
}
```

With the default `any` raw-value condition, the nudge occurs once when the value crosses the threshold and rearms when the value falls below it. Use an `exact` or `oneOf` condition when the hardware sends discrete trigger messages; then every matching message nudges the cursor.

Absolute position example:

```json
{
  "type": "mousePosition",
  "axis": "horizontal"
}
```

For a complete X/Y setup, create two translations using different MIDI controllers: one with `axis: "horizontal"`, the other with `axis: "vertical"`. Set each translation's input and output ranges/curves to control the usable screen region. A separate `mouseButton` translation can hold a button during the drag.

Jog-wheel example (for a controller that emits `0` or `1` when turning right and `126` or `127` when turning left):

```json
[
  {
    "id": "jog-right",
    "name": "Jog right · nudge mouse right",
    "enabled": true,
    "input": { "device_id": null, "channel": null, "controller": 48, "message_type": "ControlChange", "direction": "any" },
    "value_match": { "mode": "oneOf", "values": [0, 1] },
    "scope": { "mode": "global" },
    "action": { "type": "mouseMove", "mode": "step", "axis": "horizontal", "scale": 8 }
  },
  {
    "id": "jog-left",
    "name": "Jog left · nudge mouse left",
    "enabled": true,
    "input": { "device_id": null, "channel": null, "controller": 48, "message_type": "ControlChange", "direction": "any" },
    "value_match": { "mode": "oneOf", "values": [126, 127] },
    "scope": { "mode": "global" },
    "action": { "type": "mouseMove", "mode": "step", "axis": "horizontal", "scale": -8 }
  }
]
```

Change controller `48` to the CC number your jog wheel uses. Adjust `8` to set the number of pixels moved by each jog event. These are two separate rules: the raw-value condition chooses direction, and the signed scale chooses the distance.


### Shared mouse-button holds

Mouse-button hold translations use per-translation ownership. If multiple MIDI
controls hold the same physical mouse button, the button remains down until the
last active translation releases it. Edge-triggered mouse clicks use a transient
owner too, so a click cannot accidentally release a button held by another
translation. Disabling a translation or leaving its application scope releases
only that translation's ownership.


Key sequences are cancelled when their translation becomes disabled, their application scope stops matching, or the active profile changes. Their delays are interruptible, and cancellation is checked between keypresses.


## Embedded Wolf scripts

Use an action with `"type": "script"` and a `source` string to execute Rhai code inside Wolf. This is a genuine embedded runtime; it does not launch AutoHotkey, PowerShell, or another process. Example:

```json
{
  "type": "script",
  "source": "if has_previous && value > 0.75 && previous_value <= 0.75 {\n  key_tap(\"CTRL+SHIFT+S\");\n}\nmouse_move(\"x\", 3);\n"
}
```

Context variables (local to each execution): `value` (normalized `0.0..1.0`), `previous_value` (previous normalized value, or `-1.0` when unavailable), `has_previous` (whether a previous value exists), `raw_value` (7-/14-bit MIDI integer), `channel` (zero-based), `controller`, `device_id`, and `translation_id`. The script API includes keyboard/mouse helpers, `midi_cc`, `midi_pitch_bend`, `midi_program_change`, `midi_note_on`, `midi_note_off`, `midi_sysex`, `osc_float`, `osc_int`, `osc_string`, and `log`. Each MIDI/OSC function returns a boolean success result. System side effects are capped at 32 API calls per execution. Axis is `x`/`horizontal` or `y`/`vertical`; buttons are `left`, `right`, `middle`, `x1`, and `x2`.

Safety and performance limits: scripts are limited to 16 KiB, 20,000 interpreter operations, 32 nested function calls, bounded variable/function counts, expression depth, string/array/map sizes, and 32 system-action API calls per execution, and a global execution budget of 60 runs per second. Each translation also has a 16 ms cooldown. The interpreter caches up to 128 compiled scripts, disables dynamic `eval` and file-backed `import`, and exposes no filesystem, process-launch, network, Tauri, or arbitrary OS API. Keyboard and mouse functions are the only system side effects. Scripts execute synchronously on the MIDI dispatch path, so keep them short; expensive or blocking work belongs in an external process action. The compiled AST is cached (up to 128 distinct script sources) to avoid reparsing the same source on every fader update.


Use **Validate selected script** on the Translations page to compile-check the selected embedded script without running its keyboard or mouse side effects. Validation checks syntax and the same source-size/runtime configuration used for execution.


## Dry-run preview and simulator

Each visual translation card previews the configured input-range/deadzone/curve/output-range mapping against the simulator's raw MIDI value and describes the selected output action. The preview is informational and never sends keyboard, mouse, MIDI, OSC, or process-launch output. The script simulator accepts configurable normalized value, previous value, raw MIDI value, channel, controller/note, and device ID; embedded scripts are executed with all output APIs in dry-run mode.


## Testing real MIDI output

The **Examples and advanced tools → MIDI output tester** sends a deliberate test message to a selected live MIDI output port. It supports Control Change, 14-bit Pitch Bend, Program Change, Note On/Off, and complete SysEx packets. Note tests always send a matching Note Off after the selected short duration. SysEx requires explicit confirmation because hardware may interpret it as a configuration command. The device is re-checked by ID and current port name before each send, so a changed port inventory is not silently treated as the same output.

This tester sends to hardware; it is not the dry-run preview. Use **Test with simulated MIDI** for embedded scripts when you want to validate behavior without sending any output.
