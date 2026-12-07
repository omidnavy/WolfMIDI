# Wolf MIDI: Architecture and Implementation Blueprint

We will build **Wolf MIDI** as a Windows‐only fork of the MIT‑licensed MIDIMaster (Tauri v2, Rust backend, static HTML/JS frontend), extending it with a full “MIDI‐translation” system to match CoyoteMIDI’s (v1.x) feature set (minus Mac and retrospective recording).  This means preserving all existing MIDIMaster functionality (audio session/device controls, Voicemeeter/FxSound plugins, profiles, AHK scripts, etc.) while adding a **parallel subsystem** for *generic* MIDI→input/macro mapping.  Key requirements include true continuous fader/CC handling (0–127), ranges/curves, per‑app activation, and rich outputs (keystrokes, chords, mouse actions, MIDI/OSC out, macros/scripts).  We will design new data models, UI pages, and Rust commands for this subsystem, integrating with Windows APIs (SendInput, MIDI I/O, etc.) and preserving the existing audio bindings as-is.

## Repository & Build Environment

The **MIDIMaster** repository (prgmitchell/MIDIMaster) is a Tauri v2 app.  Its root contains: `src-tauri/` (Rust backend), `src/` (static HTML/CSS/JS frontend), a `virtual-audio/` test harness, plus scripts, docs, plugins folder, and CI configs.  The README confirms it uses Rust 1.x, MSVC toolchain, and WebView2 (Edge) on Windows.  Build scripts: `cargo tauri dev` for development, `cargo tauri build` for release (creates a Windows installer).  An NPM suite (`npm ci && npm test`) performs end‑to‑end UI tests driving the app with Playwright, using a virtual audio service.  No Node build step is needed – the frontend is static HTML/CSS/JS bundled with the Rust binary. 

**Dependencies** include the Tauri framework, Rust crates (likely `midir` or WinMM for MIDI I/O), Windows input/event libraries, and any existing AHK interop libraries.  The repo’s license is MIT, so new code will be MIT/Apache2. We must avoid CoyoteMIDI’s proprietary code (no copying), but may re‐implement its behaviors.  All third‐party names and assets must stay compliant (avoid using CoyoteMIDI trademarks/logos).

## CoyoteMIDI Feature Inventory

**CoyoteMIDI** (free version, Windows/macOS) lets users bind MIDI to keys, macros, mouse, and send MIDI/OSC. Its core features (from the official docs) are:

- **Translations (Mappings):**  A “Translations” page lists mappings from *Input* events to *Output* actions.  Any MIDI event (Note On/Off, Control Change, Pitch Bend, Program Change), OSC message, or even keyboard event can be an input.  Each translation specifies an input trigger (e.g. “CC 20 on device X, when value is ≥64”) and an output (e.g. a keystroke, chord, mouse click, MIDI message, or running a macro/script).  For example, “When MIDI CC #10 goes above 100, send Ctrl+Alt+V” or “When Note C4 is pressed, play Note D4 to an output device.”  Translations can also silence (suppress) the original MIDI event or allow it to pass through.

- **Modifiers:** A separate “Modifiers” tab holds global modules that reshape all MIDI data before translations.  These include things like **Transpose** (shift pitch by X semitones), **Velocity Curve** (apply non‑linear scaling to velocities), **Channel Remapping**, **Split/Zone** filters, or **Device Routing** (filter or reassign MIDI based on device).  The idea is to apply bulk transformations to incoming MIDI (notes/CCs) rather than editing each translation individually.

- **Profiles/Folders:** CoyoteMIDI supports organizing translations into *Profiles* and *Folders*.  A “Profile” is a named set of translations (free version usually has one default; Pro can add more).  Inside a profile you can create folders (groups) to organize translations.  We will emulate at least one default profile (the “global” or general profile) and allow optional grouping (folders) for organization.  (Full multi-profile support is a Pro feature; we can design for it but it’s lower priority).

- **Per‑App Activation:** Each translation can be conditioned on what application(s) are running or focused.  For example, you can require “Only when *AppName.exe* is in the foreground” (focused) or “Only if either AppX or AppY is running” (running), or “Not running: VSCode” etc.  This allows per-application mappings.  We must implement focus detection (via Win32 APIs) and test application names against each translation’s criteria.  By default, translations with no app filter are global.  If no profile matches the focused app, a global fallback (all‑apps) set applies.

- **Continuous Fader Handling:** Crucially, CoyoteMIDI treats faders/knobs as continuous CC inputs, using their 0–127  values.  These values can be mapped via “curves” or thresholds: e.g. only trigger output when value enters a certain range, or scale/multiply the value to adjust the output.  (Example: segmenting a CC into multiple key outputs based on ranges, or applying velocity curves). Wolf MIDI must likewise treat faders as true analog controls.  The current MIDIMaster binds treat faders as volume (mono‑valued) or buttons, which we cannot do here; instead we’ll capture the full value and make it part of the translation condition and action.

- **Output Actions:** CoyoteMIDI outputs include **Keystrokes** (any key or combination, including simultaneous chords, key-down/key-up control, and sequences), **Mouse** (move, click, scroll), **MIDI/OSC** (send a MIDI or OSC message to a device or network), and **Scripts/Macros**.  The free version can run simple macro sequences (e.g. send multiple key presses in order).  Pro adds “CoyoteScript” – a full scripting engine for advanced logic. Wolf will support AHK scripts (like MIDIMaster does) and we will *investigate* adding JS (MJS) scripting (likely via embedding a JS engine or using Tauri’s invoke), but this is complex and must be sandboxed.  At minimum, allow the user to launch an external script or run a small inline command.

- **Recording:** Coyote’s retrospective MIDI recorder is explicitly excluded by requirement. MIDIMaster doesn’t have this feature anyway, which is fine.

Sources:  The CoyoteMIDI docs confirm these capabilities.  We will use them to guide feature parity (without copying code or UI).  In particular, MIDIMaster needs a new UI (Translations/Modifiers tabs) and backend for generic mapping. 

## Feature Gap Analysis

Comparing MIDIMaster’s existing capabilities to what CoyoteMIDI offers:

- **Operating Systems:** Both run on Windows; Coyote also supports macOS (which we ignore). MIDIMaster’s Windows‑only requirement is fine. 

- **MIDI Devices:** Both auto-detect multiple MIDI inputs/outputs. Coyote lists ports dynamically. MIDIMaster likely already enumerates MIDI devices (it has an audio/MIDI plugin system). We should verify that MIDIMaster’s current UI allows selecting a MIDI input for a binding. If not, we must add a UI element for “select MIDI device” when capturing a translation input.  Either way, multi-device support should be “covered” or easy to implement (using WinMM or Rust’s `midir` crate).

- **Bindings/Translations:** *Major gap.* MIDIMaster today focuses on audio controls (setting system volume, switching devices, etc.) and has “button” bindings (one-shot triggers) for hotkeys/AHK. It does not have a generic MIDI→whatever mapping UI. We need to create a new “Translations” subsystem (likely as part of core or as a plugin).  This includes:
  - A **data model** for a translation (input spec + output spec).
  - UI to add/edit translations (record an input, record an output).
  - Logic to match incoming MIDI events and execute outputs.

- **Input Types:** Coyote supports MIDI (Note, CC, Pitchbend, Program), OSC, and even keyboard events as inputs. MIDIMaster currently only handles MIDI input (and maybe controller buttons as MIDI?). We will focus on MIDI input (Coyote’s OSC as input is niche; we could add it later, but initial focus is MIDI). Keyboard events as inputs: that’s more like building a keyboard macro engine; MIDIMaster doesn’t do this and it’s outside scope (we have Windows hotkey tools already). So skip for now.

- **Matching Conditions:** Coyote allows detailed event matching: note/CC number, channel, velocity range, value range, direction (increase/decrease), etc..  We must implement similar options for MIDI inputs:
  - Event type (Note, CC, Pitchbend, Program).
  - For Note: which note (or any), and maybe velocity range.
  - For CC: CC number, value range or threshold (e.g. only trigger when value enters X–Y).
  - Channel: maybe fixed or “Any”.
  - “Condition” on CC (Any change, Increase only, Decrease only, etc).
  - Program Change number.
  - Raw value: for continuous use (0–127).
  - A checkbox “Silence MIDI” (suppress original) or passthrough (we’ll do as in Coyote).
  - Select input device (MIDI port).
  - Optional application filters (Running/Focused/Not running).
  - Cooldown (Coyote has an optional cooldown to prevent repeats; we may implement something similar as a throttle).

- **Output Types:** Coyote outputs include:
  - **Key press** (single, or simultaneous modifier+key, as one atomic event) – e.g. send “Ctrl+Shift+P”.
  - **Key chain** (multiple keystrokes in sequence, like text or macros).
  - **Mouse** (click, move, scroll).
  - **MIDI or OSC** (to an output port or IP/port).
  - **Script** (AHK or CoyoteScript).
  - We must support at least key and mouse via OS APIs, AHK scripts (existing MIDIMaster capability can be reused), and if possible MIDI/OSC out.  MIDIMaster already can send hotkeys and run AHK scripts (per its README).  We will extend it to allow combining keys (multi-key shortcuts), mouse actions, and sending MIDI/OSC.  (We must use or wrap an MIDI output library for outgoing messages, and a UDP library for OSC.)
  - Coyote outputs can specify “down vs up” or “hold” actions – e.g. press a key down and not release until later. We might support “Down/Up/Hold” output modes by splitting a translation into two (press on input, release on input off). As a minimum, allow chords (press-and-release together) and sequences (simulate typing).
  - Coyote also supports **simultaneous** chords (keys pressed at same time) – we will handle by sending key-down events for all modifiers then key-down for main key, then releasing in reverse order.
  - Coyote’s “Output Key Options” allows specifying some of this (not covered above, but it exists in the manual). We should enable multi-key combos (Ctrl+Alt+X) and sequences.

- **Multiple Translations & Profiles:** Coyote allows multiple translations (drag/drop, reorder, group folders). We will store translations in a list (vector) that we can reorder.  We should allow nesting in folders (optional) or at least grouping by tag.  As for profiles: we can start with one profile (“General”) plus the ability to group by app via Focused/Running fields, instead of full profile switching.  A future improvement could be to implement actual named profiles (persist separate sets), but at minimum treat all active translations together.

- **UI/UX:** Coyote’s UI is tabbed (Settings, Translations, Modifiers, Recording, Scripting). We will add at least **Translations** and **Modifiers** tabs to MIDIMaster’s interface. Each tab will present a list of items (with Add/Edit/Delete), similar to MIDIMaster’s existing binding pages. For example, the Translations tab should look conceptually like [13] (the Coyote manual): a list of translation entries with an “+Add Translation” button and, if we support it, “+Add Folder.”  Each translation row shows: 
  - Drag handle (for reorder)
  - Input description (device, event type)
  - “arrow” icon
  - Output description (key or action)
  - Active toggle, Delete button, and maybe an “Advanced” expansion.
  Clicking the Input side would enter a “record mode” to capture the next MIDI event (like Coyote’s “Click to record”). Clicking the Output side would similarly capture or set the desired output (e.g. open a dialog to press keys or choose mouse action).  Advanced options (hidden behind a caret or button) would show checkboxes/dropdowns for “Silence MIDI”, value range sliders, device selection, app filters (Focused/Running), cooldown, etc.

- **Existing Audio Bindings:** MIDIMaster’s current “button” bindings (for audio controls, volume, device switching, etc.) must remain intact. We will *not* replace or break those. The translation subsystem will be separate: if a MIDI input is bound to an audio action (via the existing UI), we should treat that as a distinct binding stored in settings (likely already present). Wolf MIDI should allow both: an audio-binding (e.g. “fader→volume”) and a translation on the same input (though maybe that’s confusing). Ideally, the new translation UI should coexist (maybe as a different type of binding) and not conflict. We may design it so that translations are a new category of binding.  The key is: *do not remove or repurpose the audio-binding code*; rather, have translations run in addition or instead (if “silence” is on, perhaps suppress the audio event passing through).

## Data Model and Translation Pipeline

### Data Structures

We will introduce a new `Translation` struct in Rust (e.g. in `src-tauri/src/translation.rs`) to represent each mapping. Possible fields:

- `id: u32` or `UUID` – unique identifier.
- `label: String` – an optional user name/description.
- `active: bool` – on/off switch.
- **InputSpec**: 
  - `device: Option<String>` – MIDI device name or ID (Optional means “any” or captured at record time).
  - `event_type: enum { Note, ControlChange, Pitchbend, ProgramChange }`.
  - `note: Option<u8>` (or name) – if event_type is Note.
  - `channel: Option<u8>` – MIDI channel (1–16 or “Any”).
  - `cc_number: Option<u8>` – if CC.
  - `value_range: Option<(u8,u8)>` – inclusive min/max value for CC or note velocity.
  - `velocity_range: Option<(u8,u8)>` – for Note on, min/max velocity.
  - `pitchbend_value: Option<u16>` – for Pitchbend exact.
  - `program_number: Option<u8>` – for Program change.
  - `condition: enum { Any, Increase, Decrease, Exact }` – for CC or Pitchbend behavior.
  - `silence: bool` – if true, suppress original MIDI (like “mute”).
  - `mode: enum { Trigger, Toggle, Hold }`? (Coyote has these for key/mouse, could skip initially).
  - `focused_apps: Vec<String>` – app executable names required to be focused (empty = any).
  - `running_apps: Vec<String>` – apps required to be running (empty = none).
  - `not_running_apps: Vec<String>` – forbidden apps.
  - `cooldown_ms: u32` – optional cooldown time.

- **OutputSpec**: one or more actions. Could be represented as an enum or a struct containing:
  - `action_type: enum { Key, KeyChain, Mouse, MidiOut, OscOut, Script }`.
  - For Key: `key_list: Vec<VirtualKeyCode>` (for simultaneous chord) and maybe `delay_ms: u32` if we want hold vs pulse.
  - For KeyChain: `sequence: Vec<VirtualKeyCode>` (or chars) with optional timing between.
  - For Mouse: `move: Option<(dx,dy)>`, `click: Option<Button>`, `scroll: Option<i32>`, etc.
  - For MidiOut: `out_device: String`, `out_event_type`, `note/cc`, `value`, `channel`.
  - For OSC: `address: String`, `port: u16`, `message: String` or structured data.
  - For Script: `script_path: String` or `script_code: String`, plus maybe args.
  - Possibly multiple outputs per translation (Coyote supports sequences of different types?), but we can start with one.

We will serialize this (e.g. with Serde) into the app settings file (JSON). Existing MIDIMaster config likely uses JSON under `%APPDATA%\com.midimaster\...`. We can append a new top-level section `"translations": [ ... ]`. We should include a `version` in settings to migrate later if needed.

### Event Pipeline

In the Rust backend (likely in `src-tauri/src/main.rs` or a new module), we will hook into MIDI input. MIDIMaster already listens to MIDI (for audio uses); we will add a hook so that *all* incoming MIDI messages pass through our translation engine. The pipeline is:

1. **Modifiers:** First, apply any global modifier modules (transpose, velocity curve, etc.). For example, if a transpose of +1 is set, every incoming note number is shifted by 1. These modifiers are applied before any translation matching. (Implementation: store enabled modifiers in settings; on each MIDI event, transform the event.)

2. **Matching:** For each incoming MIDI event, iterate through all `Translation` entries (in order). For each translation `t`:
   - If `t.active` is false, skip.
   - Check device: if `t.device` is set and does not match the event’s device, skip.
   - Check event type and number: if `t.event_type` ≠ event’s type, skip. If Note: check `note` matches; if CC: check `cc_number`.
   - Check channel: if specified and not match, skip.
   - If event is Note or CC, check value/velocity against `value_range` or `velocity_range` if present. For CC specifically, also apply the condition (e.g. only trigger on increasing value).
   - Check **Running/Focused/Not Running**: if `t.focused_apps` non-empty, verify at least one matches the current foreground process (using Win32 API GetForegroundWindow & GetProcessName). If none match, skip. If `t.running_apps` non-empty, ensure at least one is found in the list of running processes. If `t.not_running_apps` non-empty and any of those processes are running, skip.
   - If all conditions pass, this translation triggers.

3. **Output Execution:** Upon a match, execute the output action(s):
   - For `action_type = Key`: simulate a key press (potentially with modifiers). Use Windows SendInput or a Rust crate (e.g. [`enigo`](https://docs.rs/enigo) or [`rdev`](https://docs.rs/rdev/)) to send a virtual keydown/keyup. If it’s a chord, press modifiers first, then main key, then release in reverse order. For hold/release mode, we might separate the translation into two entries (one for down on press, one for up on release), or allow a “KeyDown/KeyUp” toggle (complicated).
   - For `KeyChain`: send each key in sequence with a slight delay (simulate typing or multiple hotkeys). This can be done with repeated SendInput or a helper.
   - For `Mouse`: call SetCursorPos and SendInput with MOUSEEVENTF flags (for click, scroll). E.g. to click: mouse_event(MOUSEEVENTF_LEFTDOWN), then UP.
   - For `MIDIOut`: send a MIDI message out. We must open a virtual MIDI output port (or let user pick one) and forward the event or a new event (e.g. send NoteOn with `t.out_note`, `t.value`). Use a MIDI output crate (midir or Windows MIDI API).
   - For `OSCOut`: use UDP socket (e.g. via `rosc` or `tokio-udp`) to send an OSC packet to the given address/port.
   - For `Script`: run an external script. For AHK, we could either: (a) spawn the AHK executable with `script_path` as argument; (b) embed an AHK COM interface if one exists; or (c) support only built-in “AHK run” action already in MIDIMaster (likely invoking a bundled AutoHotkey interpreter). We’ll need to see how MIDIMaster does it (maybe via Tauri command that launches a .ahk file). For custom JS, we might use a Rust JS engine (like `boa` or `quickjs`) to evaluate code, but we must restrict what it can do. This is advanced and could be optional (perhaps only allow it if we trust the code or run it in an isolated process).
   - **Chaining vs Short-circuit:** After triggering a translation, if `t.silence` is true, we should stop processing further translations and not forward the original event anywhere. If not silenced, we *could* continue checking other translations (allow multiple triggers on one event). However, we should probably decide: either allow only the first matching translation per event (like a shortcut) or allow multiple. Coyote’s UI suggests all active translations run unless silenced. We can allow multiple, but document this.

4. **Passthrough:** If the translation did not set `silence`, we should allow the original MIDI event to continue. MIDIMaster’s existing audio-binding code may also listen to MIDI events; if a translation ran and we want to let the original effect through, we do nothing. If silenced, we could drop the event entirely (useful if routing or blocking is desired).

This engine will run in the Rust backend, outside of any UI. We will register a Tauri *command* (and/or event listener) to capture a single MIDI event when the user is defining a translation (the “capture input” UI). In Tauri, we might have a command like `listenNextMidiEvent()` that blocks until a MIDI message is received, then returns its details to JS to populate the UI. Similarly, a command `sendTestOutput(ActionSpec)` could simulate the output when user is editing.

### Persistence

We will extend the app’s configuration (perhaps the existing settings JSON) to include our translations and modifiers. For example, add a section like:

```json
"coyoteTranslations": [
  {
    "label": "Mute Media",
    "active": true,
    "input": { "device": "MyMIDIKeyboard", "type": "Note", "note": 60, "channel": 1 },
    "output": { "type": "Key", "keys": ["Media_Mute"] },
    "focused": ["chrome.exe"],
    "silence": true
  },
  ...
],
"coyoteModifiers": [
  { "type": "Transpose", "semitones": 12 },
  ...
]
```

We should include a config version number so that if the structure changes, we can migrate old configs gracefully. We’ll likely use Serde (the app already uses it for existing settings) to load/save these.

## UI/UX Plan

We will create two new UI tabs/pages in the Tauri frontend: **Translations** and **Modifiers**.

- **Translations Page:** This page lists all translations. At the top, an “Add Translation” button. Possibly also “+ Add Folder” if we support grouping.  Each translation entry shows, at minimum:
  - A drag handle (for reordering).
  - An *Input* field/button: initially “Click to Record” (like Coyote), then showing e.g. `MIDI#2: CC#7 (Channel 1)`.
  - An arrow icon (`→`).
  - An *Output* field/button: e.g. `Ctrl+Alt+X` or `Mouse LClick` or `Run Script`.
  - An *Active* toggle switch.
  - A delete (trash) icon.
  - Maybe a “gear” for advanced options, or simply a row expands/collapses to show more fields.
  - A text label (editable) describing the translation.
  - *(Optional: profile/folder label, if grouping).*

  Clicking **Input** starts MIDI capture: the UI tells the user to move a fader or press a pad; once a MIDI message arrives (via a Tauri call to backend), we fill in the event type, number, channel, and device name. The user could then adjust fields (e.g. change from “Note” to “Note Off”, or set velocity range). For CCs, we should show the raw value and allow setting a subrange (0–127 slider). There should be a way to set the **Condition** (Any/Increase/Decrease/Exact) for CCs.
  
  Clicking **Output** opens a dialog or activates a “keystroke recorder”: maybe it waits for the user to press a key combination (Coyote’s UX). We’ll capture the virtual-key codes and store them. For mouse, maybe provide buttons for left/middle/right click or scroll up/down. For script, allow selecting a script file or entering text.
  
  In each translation’s advanced section (perhaps revealed by an arrow), include:
  - **Silence MIDI** checkbox (if checked, the original MIDI won’t pass through to audio outputs).
  - **Value Range** sliders or inputs (if event_type is CC or Note): two number fields [0–127] for min/max (default 0–127).
  - **Channel** dropdown (Any or 1–16).
  - **Application Filters:** Text boxes or dropdowns to select apps for “Focused” and “Running” (with instructions: list process exe names or use "Active Window" pickup).
  - **Cooldown** input (seconds).
  - Possibly **Modifiers** per translation (like “only on odd values” – too granular for now).
  
  This UI will mimic Coyote’s clean tab (see the screenshots in [13] and [9]). We will re-use or adapt MIDIMaster’s CSS styles for consistency. We should allow dragging to reorder translations (HTML drag&drop). A “Folder” row would be a collapsible container – possibly low priority to implement initially, but not hard: just a UI type that holds translations.

- **Modifiers Page:** Similar pattern: a list of modifier modules. An “Add Modifier” button that lets the user choose from a list (Transpose, Velocity Curve, Channel Map, etc.). Each module entry shows its name and parameters. For example, “Transpose +3” or “Velocity Curve (linear, exponent 1.5)”. We would limit initial modules to the most common:
  - **Transpose:** Add N semitones (with offset).
  - **Channel Map:** e.g. remap channel 1→2.
  - **Velocity Curve:** a few presets (linear, inverted, etc.) or a custom function.
  - **Filter by Device:** (if needed, but device routing could be per-translation).
  - **Split/Range:** e.g. “Only pass notes CC<5”.
  Each modifier can be toggled on/off. They will apply globally to all incoming MIDI before translation matching.

We should integrate these pages into the existing navigation. MIDIMaster’s UI likely has a sidebar or tabs for audio controls. We add “Translations” and “Modifiers” as new items. If using Tauri, these could be new HTML files (e.g. `translations.html`, `modifiers.html`) loaded by the frontend router. We also add corresponding JS scripts (`translations.js`, `modifiers.js`) to manage the settings and invoke Tauri commands.

## Backend Implementation (Rust/Tauri)

In `src-tauri/src/`, we will add modules such as `translation.rs` and `modifiers.rs`. Steps:

1. **Data Models:** Define `struct Translation` and `enum ActionType` in Rust. Derive `Serialize/Deserialize`. Add these to the app’s Settings. Possibly extend the existing settings struct (see where MIDIMaster stores bindings in code – likely a `Settings` struct loaded from JSON).

2. **Loading/Saving:** Extend the code that reads/writes settings (in `main.rs` or a config module) to include our new data. Tauri’s store plugin or simple file I/O can persist this to disk.

3. **Tauri Commands:** Expose new Tauri commands callable from JS:
   - `capture_midi_event` (or `waitForNextMidi`): Opens a handle to the selected MIDI input device and waits for one event. Returns a JSON describing the event (type, note/cc, channel, value, timestamp, device name). This is used to fill the Input fields in the UI.
   - `test_output_action(action_spec)` – for testing outputs in the UI without waiting for actual MIDI. When user sets an output (e.g. keys), a “test” button runs it.
   - `get_active_window` – to get the name of the current focused process (for UI autocompletion of the Focused app field). On Windows, use `GetForegroundWindow` + `GetWindowText` or process APIs.
   - Optionally `list_running_processes` – to populate a list of executables for Running/Not Running.

4. **MIDI Event Loop Integration:** The app must already be listening to MIDI input (it likely does for audio fader controls). We will intercept that. Possibly MIDIMaster has a MIDI callback (maybe in `main.rs`) – we add our code there. Whenever a MIDI message arrives, call `apply_modifiers()`, then `process_translations(event)`. For each matching translation, run its outputs. We should run this on a separate thread or asynchronously so as not to block the UI. Tauri’s command handlers run on the Rust side anyway. The existing app likely uses a Windows message loop or a thread to poll MIDI; we just join in.

5. **Action Execution:** Implement the output actions:
   - For **Keystrokes/KeyChains**: use the [`enigo`](https://docs.rs/enigo) crate (MIT licensed) or Win32 bindings. For example, `Enigo::key_down(key)` and `key_up`. For combos, do modifiers down then primary down/up then modifiers up. For sequences, loop with short delays (`std::thread::sleep` or timer).
   - For **Mouse**: Enigo also has `mouse_move_to`, `mouse_click`, `mouse_scroll_x`, etc. Use that for cross-plat (though Windows only here).
   - For **MIDI Out**: Use `midir::MidiOutput` to open a port (the user may select which output port; or create a virtual one like “Wolf MIDI Out”). Send `MidiMessage::NoteOn`, etc. This requires a list of output devices (like Coyote).
   - For **OSC**: Use a UDP socket (e.g. `tokio::net::UdpSocket`) and an OSC library (or build simple OSC bytes) to send to `hostname:port`.
   - For **Script/AHK**: Simplest: call `std::process::Command::new("autohotkey.exe").arg(script_path).spawn()`. Or if the app embeds AutoHotkey, maybe it has a command to run a script (see MIDIMaster’s code: there might be a plugin for AHK). If unknown, we can require AHK is installed and just launch it. For JS/MJS: we could embed `boa` or `quickjs` to run user JS code; but security is tough. We’ll likely skip full JS and only allow calling external scripts or AHK for now.

6. **Integration with existing code:** MIDIMaster has a concept of plugins that add *binding targets*. For example, it probably has built-in targets like “Set volume”, “Switch device”, “AHK script”. We are adding new binding targets (Keyboard/Mouse/Raw MIDI/OSC). We can either hook into the existing plugin system or treat translations as a separate list. Given complexity, it may be easier to implement directly rather than via a plugin. We will not remove audio binding code.

7. **Front-End Commands:** In our JS, use `tauri.invoke("commandName", args)` to talk to Rust. For example, when user clicks “Record Input”, we call `invoke("capture_midi_event")`, then populate the form fields with the result.

8. **Versioning/Migration:** Maintain a config version. If Wolf MIDI is an update of MIDIMaster, bump version number and handle older settings (which won’t have translations array). During startup, if no `translations` field, initialize it empty. Similarly for modifiers.

## Windows APIs and Libraries

- **Enumerating MIDI Devices:** We need to list MIDI input and output ports. On Windows, one can use the WinMM API (`midiInGetNumDevs`, `midiInGetDevCaps`, etc) or the newer WinRT Midi APIs, or use a cross-platform crate like [`midir`](https://docs.rs/midir). Midir is simple and uses WinMM on Windows. We will call something like `MidiInput::new().ports()` to list input devices, and similarly for `MidiOutput`.
- **Sending Key Events:** The Win32 `SendInput` API can synthesize key and mouse events. However, Tauri’s Rust context can call either Win32 FFI or use a crate like [Enigo](https://github.com/Enigo-rs/Enigo). Enigo is easier and cross-platform (though we only need Windows). It can send arbitrary Unicode or named keys. We must be careful with key codes (virtual-key codes vs scan codes). Tauri/Vue context probably uses code from [KeyCode](https://tauri.app/v2/api/js) but we are on Rust, so either we map char strings to Vk codes ourselves or rely on Enigo.
- **Mouse Moves/Clicks:** Similarly, use SendInput with `MOUSEEVENTF_MOVE`, `LEFTDOWN`, `LEFTUP`, etc. Again, Enigo has `mouse_click` which triggers left click. For precision, we could use `SetCursorPos(x,y)` and then click.
- **Foreground Window Detection:** Use Win32: `GetForegroundWindow()`, then `GetWindowThreadProcessId()` and `OpenProcess()` to get the exe name (or use `GetWindowText` to get the title and find the process). We may instead enumerate processes via the Windows API (`EnumProcesses` or the `sysinfo` crate) to match an exe name. Simpler: use the [`winapi`](https://docs.rs/winapi) crate to get the process path of the foreground window.
- **Running Processes:** Use Windows snapshot APIs (`CreateToolhelp32Snapshot`) or a crate like `sysinfo` to check if a given process name is running. Keep in mind names vs full paths.

- **Scripting Security:** Allowing user scripts is a risk. AHK scripts run with full user privileges (as do CoyoteScript in Coyote). We should at least warn users and optionally allow them to disable scripting. If we embed JS, we must decide: Tauri ships a V8 in WASM? Actually Tauri has no JS engine at runtime, so we'd need to embed one (e.g. [`boa`](https://docs.rs/boa) is a Rust JS engine). Boa/QuickJS could run JS code. To sandbox, we’d restrict available functions (no file I/O or network unless provided), but that’s complex. Possibly skip built-in JS engine. We can mention it as a future extension, but for now rely on external AHK or the simple “chain of key presses” mechanism as “macros”.

## UI/UX Details

We must blend the new tabs into the existing UI. The existing MIDIMaster UI (static HTML) likely has a sidebar or top menu. We’ll add icons or menu items for “Translations” and “Modifiers” (choose icons similar to others, avoid Coyote’s branding).  The theme (light/dark) should match.

Within the **Translations** tab, use a clean, scrollable list. We may mimic Coyote’s color scheme or use MIDIMaster’s. Provide tooltips explaining fields like Focused/Running apps.

Example flow: user clicks “+ Add Translation”. A blank row appears: “Input: [Click to Record] → [Click to Set Output]”.  They click Input, then press a key on the MIDI controller (say they move fader #1). The UI shows “CC #1 (Ch1) on [Device] (value=72)”. Now user clicks Output, then presses Ctrl+Shift+F on keyboard; UI shows “^+F” (or an icon). They optionally check “Silence MIDI” and select “Focused=notepad.exe”. They enter a label “Toggle Filter”. Done.

**Modifiers** tab: similar pattern. The user clicks “Add Modifier” and picks e.g. “Transpose”. They enter “+12 semitones” and enable it. Now all incoming notes are raised an octave.

## Testing and CI

We will extend MIDIMaster’s existing test suite. It already has end-to-end tests (`npm test`) that launch the app and a virtual-audio service. We should:
- Add test cases for the new UI: using Playwright, simulate adding a translation, capturing a MIDI event (using a fake or loopback device), then verifying that a key press occurs in response. For example, use the virtual MIDI loopback (loopMIDI) and send a CC, expect the app under test to send a keyboard event to a dummy target window (could be a test harness window).
- Unit tests in Rust: for the translation matching logic (we can write tests that create a Translation struct and feed it fake MIDI events, asserting that the output list is triggered).
- Test focus conditions: launch Notepad vs. another window, and ensure “Focused=notepad.exe” translations only fire when Notepad is active (this might be tricky to automate, but at least manual).
- Test that existing audio bindings still work with translations present.
- Run on a CI worker (Windows VM with WebView2).
- We should also test MIDI output: connect Wolf’s MIDI-out to a virtual MIDI loopback and verify messages appear. The existing virtual-audio service test suggests a pattern for isolating audio; maybe make a “virtual-midi” scenario.

The CI (`.github/workflows`) should be updated to include any new steps (e.g. Cargo tests if we add them).

## Packaging and Release

Building a Wolf MIDI release will follow MIDIMaster’s pipeline: `cargo tauri build` creates a signed Windows installer (NSIS or MSIX). We should set up a separate update feed (JSON) for Wolf so it doesn’t conflict with MIDIMaster’s update server. The new app will install under a distinct name (WolfMIDI.exe) and AppData (e.g. `com.wolfmidi.app`). We must update the `appId` and bundle identifiers in Tauri config.

Because MIDIMaster’s README says “change updater feed in build config”, we will adjust that (similar to InputMaster’s fork did). We should sign the installer with a certificate. Also update version to 1.0.0 for Wolf.

Documentation (README, website) must be updated to describe the new features (Translations, Modifiers). We will credit Coyote only in spirit, not by name or logo (e.g. “inspired by popular MIDI-to-key utilities”).

## Risks and Licensing

- **IP/Trademark:** CoyoteMIDI is proprietary. We must not use its code, images, or exact UI design. We can **reimplement** similar behaviors (ideas are not copyrightable). We should avoid calling our app “Coyote” or using their logo.
- **Third-party libraries:** Enigo/Midir/etc are open-source (MIT/Apache), so okay. AHK is free but not open-source; we’re just calling an external program, which should be fine (we could bundle a free AHK runtime).
- **Security:** Scripts (AHK or JS) can do anything. We should warn users that enabling scripts is untrusted code execution. Possibly provide a whitelist or run them with user’s discretion.
- **Stability:** Adding many features risks bugs. We should roll out incrementally: first translations with keys only, test thoroughly, then add mouse, MIDI out, etc.
- **Complexity:** CoyoteScript-level macros are extremely complex. We will likely *not* implement a full scripting engine immediately. For now, rely on AHK (which is powerful enough for most).

## Next Steps (Action Plan)

1. **Repo Setup:** Clone prgmitchell/MIDIMaster (or our fork) and set up dev environment (Rust, Node22+, WebView2). Ensure build/test passes as-is.
2. **Design UI Mockups:** Sketch the Translations and Modifiers pages (for reference).
3. **Add Data Models:** In Rust, define `Translation` and `Modifier` structs. Extend settings to load/save them.
4. **Create UI Tabs:** Add new HTML/JS pages (translations.html/js, modifiers.html/js). Link them in the navigation.
5. **Implement “Add Translation” UI:** Allow adding rows and capturing input (use a Tauri command to get next MIDI event).
6. **Implement Output Recording:** Capture keyboard combinations in the browser (there are JS libraries or raw events for this) to fill the output.
7. **Store/Load:** Save the translation entries to config on change; load them on startup and populate the list.
8. **MIDI Handling:** Write Rust code to listen to MIDI inputs (or extend existing). On event, call translation matching logic.
9. **Action Execution:** Implement simple outputs (key press, key chain) first. Test by hand (or with automated UI).
10. **Modifiers:** Add one modifier (Transpose) end-to-end. Then add UI to toggle it.
11. **App Conditions:** Add “Focused” filter to Translation and implement checking via Win32.
12. **Testing:** Create a sample translation (e.g. Map CC1→Spacebar). Use a virtual MIDI device to send CC and see if Space is sent. Add unit tests for matching logic.
13. **Expand Outputs:** Add mouse click output. Add MIDI out (e.g. map NoteOn to another device). Add OSC if feasible.
14. **Refine UI:** Improve list visuals, add drag/reorder, edit dialogs, folders (if time).
15. **Testing/CI:** Extend Playwright tests to cover new tabs. Verify existing tests still pass.
16. **Release Prep:** Update name “WolfMIDI”, update Tauri IDs, create installer, sign, test on clean Windows VM.
17. **Documentation:** Write user guide for translations (like the Comparison provided). Publish release notes.

By following this plan, we will transform MIDIMaster into **Wolf MIDI** with full parity with CoyoteMIDI’s free features (except recording/mac).  The core challenge is building a robust, flexible mapping pipeline in Rust and a user-friendly UI for creating translations.  All new functionality will be additive and optional, so that existing audio-related bindings remain unaffected. 

**Sources:** The above design draws on MIDIMaster’s architecture (Tauri, plugin system) and authoritative CoyoteMIDI documentation to ensure we meet the specified requirements.