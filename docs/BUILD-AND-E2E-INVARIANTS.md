# WolfMIDI build and E2E invariants

Keep these conditions in every source archive and every Windows build. They are required test setup, not optional cleanup.

## Hue Manual IP / pairing E2E scenario

The Hue state-transition scenario must always establish its own starting state rather than relying on state left by an earlier test run:

1. Read the active profile and save Hue settings with an empty `bridge_ip`, empty `username`, and `auto_connect: false`.
2. Select the Hue connection tab and wait until the tab is active and both its Manual IP mode control and `bridge-ip` input are mounted.
3. Inspect the live pairing action. If it says `Unpair`, click it through the real UI and wait for `Start pairing` plus persistence of the empty username in the active profile.
4. Select Manual IP mode and wait until the manual row is displayed and the input is visible and unobstructed.
5. Focus the Manual IP input, type the local test bridge address, and assert the input still contains that exact address after asynchronous profile notifications/discovery refreshes.
6. Assert the action is `Start pairing`; click it; assert the action becomes `Pairing...`; then wait for the Hue pairing panel.
7. Repeat the same unpair/manual-mode preconditions after plugin disable/re-enable. Do not rely on profile mutation alone to reconcile the live plugin instance.
8. On failure, include diagnostics for active navigation tab, active connection pane, mount errors, pair-action text, Manual IP mode, setup section display, manual row display, input visibility, and current input value.

Never weaken these checks to a generic sleep or a broad timeout. Keep the fixture independent from persisted credentials and from prior E2E runs.

## MIDI keyboard action semantics

The output keyboard stroke types are `Stroke`, `Down`, `Up`, and `Hold`. `Hold` has `Match`, `Toggle`, and `Duration` release modes. A legacy `keyChord` without the new mode fields must deserialize as `Stroke` / `Match` / 100 ms so existing profiles remain compatible.

Windows reserves Alt+Tab for task switching, so the recorder may not receive the chord. The keys field must accept typed `ALT+TAB` and the UI must offer a preset. Parse both plus-separated chords and comma-separated legacy lists into individual key tokens before saving.

## Required validation

The Windows build script must run the Hue Manual IP guard, repeated MIDI value-pair regression, instant key-burst regression, keyboard output-mode/Alt+Tab regression, architecture check, Rust tests, and desktop E2E suite before producing the installer.

## MIDI profile persistence and autosave

MIDIMaster binding/settings saves and WolfMIDI MIDI Action saves must preserve all fields they do not own by reading the latest full active profile and merging only their own updates. All profile writes must use the shared serialized profile-save queue, including MIDI route reconciliation. MIDI Actions and modifiers autosave after edits; manual Save, Reload, profile switch, export, and import must flush or safely cancel pending saves before replacing editor state. A failed save must never silently discard the current editor contents.

## Unified Bindings workspace

All MIDI binding configuration belongs inside the single Bindings navigation destination. The internal views are `Device bindings`, `MIDI actions`, and `Signal processing`. MIDI Actions and Modifiers must not be reintroduced as separate sidebar destinations. Device Bindings is the default view and must remain the original MIDIMaster editor, retaining its filters, search, add, density, and editing controls. The experimental combined All Bindings inventory was removed; do not restore `#bindings-view-all`, `#bindings-unified-overview`, or its profile-refresh/layout code unless a complete, verified replacement is designed and tested. Signal processing contains both the profile-level MIDI input mute/filter list and the ordered MIDI modifiers.

The Windows build script runs `npm run check:bindings-workspace`. Desktop E2E tests navigate to MIDI Actions through `#bindings-view-actions`, not a separate sidebar destination. Tests exercising original device-binding table controls use `showDeviceBindings(app)` from `scripts/e2e/helpers/bindings-view.mjs`. The workspace E2E check verifies that only three focused views exist and that Device Bindings is available immediately on opening the page. The active workspace state is stored on `#main-screen` using `data-bindings-view`, so any tab count or tab discovery must be scoped to `#bindings-workspace-tabs [role=tab][data-bindings-view]`; an unscoped `[data-bindings-view]` selector also counts the root container after initialization and falsely reports four tabs.

MIDI Action cards show live input activity on their small rule-number badge. Activity matches the configured message type and any specified device, channel, and controller; wildcard fields match any corresponding incoming value. The indicator reflects signal reception (not value-condition success) and fades shortly after the last matching event. Event visualization must not alter MIDI routing, batching, profile persistence, or rule execution.

For keyboard output `Down`, the first matching event presses the complete chord and keeps it held. Each subsequent matching discrete event for that same rule sends another primary-key DOWN event without sending KEYUP; modifier keys remain down. Windows documents repeated `WM_SYSKEYDOWN` messages before a single key-up, which is the intended ALT+TAB behavior: the first event opens the task switcher, subsequent events advance it, and a separate mapped key may select the highlighted window. Do not release ALT or TAB during this repeat path.


### MIDI editor architecture size budget

The MIDI Action editor stays under a stricter 680-line source budget (the shared architecture checker exception is now capped at 700 implementation lines, reduced from 820). Built-in example actions and live-input badge timing are kept in focused sibling modules (`editor_examples.js` and `live_input_badges.js`) instead of expanding `editor.js`. `check:midi-editor-robustness` enforces the 680-line reserve before the architecture check runs in `build-windows.bat`. Do not raise either limit to make a build pass; extract a cohesive editor responsibility instead.

The live badge's activity timestamps and DOM-state helper are private to `live_input_badges.js`. The editor must only use the controller returned by `initializeLiveInputBadges()` (`syncBadge()` for newly rendered cards); it must never reference internal map names or badge helper names directly. The runtime regression exercises an incoming event, card re-render while active, and pulse expiry. This also protects the architecture check from unresolved globals introduced by a partial module extraction.


The instant MIDI keyboard-burst path must preserve event order without artificial inter-key delays. Ready key taps are drained from the FIFO queue and emitted through a single Windows `SendInput` batch. Key sequences with all `delay_ms` values set to zero take the immediate batch path; sequences with explicit delays retain their configured timing. New and legacy key-sequence steps default to zero delay. Runtime dispatch chooses the zero-delay path in `runtime_midi.rs`; the `send_translation_key_sequence_now` helper is implemented in `translation_key_queue.rs`, which maps the ordered steps to chords and submits one batch. The `midi-key-batch` regression must validate both sides of this module boundary and must not expect the helper definition inside `runtime_midi.rs`. The runtime dispatch decision remains in `runtime_midi.rs`; the `send_translation_key_sequence_now` batch implementation is owned by `translation_key_queue.rs`. `scripts/checks/midi-key-batch.mjs` must inspect each responsibility in its actual module rather than assume the helper is defined in the runtime dispatcher.
