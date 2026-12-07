# Wolf development notes

This source tree is still based on WolfMIDI. It is a development candidate, not a release claiming full CoyoteMIDI parity.

## Changes in this candidate

- Added profile-owned ordered MIDI modifiers for device/channel/controller/message matching, remapping, note transposition, normalized value transforms, and translation-only event suppression.
- Kept modifier processing isolated from existing audio bindings: the translation engine receives the modified copy, while existing audio bindings receive the original event.
- Added modifier validation, duplicate-ID checks, a 128-rule profile limit, and unit tests for note transposition, suppression, and 14-bit preservation.
- Added a JSON modifier editor and example insertion to the Translations page; saving now persists translations and modifiers together.
- Added Channel Pressure input parsing and parser tests.
- Added `build-windows.bat` to run locked Node installation, plugin and architecture checks, Rust formatting/tests, Windows desktop E2E tests, and the NSIS bundle build.

## Verification status

- JavaScript syntax checks: passed with Node 22.16.0.
- ZIP integrity: checked when packaging this candidate.
- Rust formatting, compilation, and unit tests: not run; this environment does not contain `cargo`, `rustc`, or `rustfmt`.
- Plugin/architecture checks: not run to completion; dependency installation timed out and left `esbuild` unavailable.
- Windows desktop E2E, MIDI hardware, installer, and app-identity migration: not tested.

Do not distribute this candidate as a production release. Run `build-windows.bat` on a Windows 10/11 machine with MSVC, WebView2, Node 22+, and Rust stable before evaluating it as a build candidate.

## Candidate 3: paired 14-bit CC input

- Added per-input-route state for standard MIDI CC 14-bit pairs (MSB controllers 0–31, corresponding LSB controllers 32–63).
- Once both halves are observed, the MSB controller event carries the combined 0–16383 value. LSB changes refresh the paired MSB event so continuous translations see fine-grained movement.
- Original 7-bit MSB values and original LSB controller events are retained, preserving existing controller-number matching and the legacy audio-binding path.
- Added unit tests for pair assembly, LSB refresh behavior, and per-channel isolation.
- Updated `docs/MIDI_TRANSLATIONS.md` with the pairing rules and configuration guidance.
- Verification in this environment: JavaScript syntax and JSON parsing are available; Rust toolchain (`cargo`/`rustfmt`) is not installed, so Rust compilation and unit tests remain unverified. No Windows MIDI hardware test was possible.

## Candidate 6 work — keyboard state safety

- Added shared virtual-key reference counting for stateful key holds. One translation releasing a key no longer releases a modifier/key still held by another translation.
- Ignored unmatched key-up transitions and reconciled unsent suffixes when Windows `SendInput` reports a partial batch, avoiding stale internal ownership counts.
- Serialized key sequences per translation to prevent rapid retriggers from interleaving key chains. Different translations remain independent.
- Added Rust unit tests for shared ownership and unmatched releases. These tests are authored but remain unexecuted in this environment because Cargo/rustc are unavailable.
- Existing audio-specific MIDI binding dispatch remains on the original event path; translation modifiers and keyboard outputs remain isolated from it.

## Candidate 7 work — expanded Windows mouse control

- Added absolute virtual-desktop cursor positioning from a normalized continuous input (`mousePosition`), with independent horizontal and vertical axes. This supports multi-monitor virtual desktop layouts, including negative-origin monitors.
- Preserved existing relative movement (`mouseMove`) and vertical/horizontal wheel (`mouseWheel`) actions.
- Added edge-triggered mouse clicks (`mouseClick`) and expanded held/clickable buttons to Left, Right, Middle, X1, and X2. A held button can be combined with the two absolute-position rules for fader-controlled dragging.
- Added a visual-editor example that inserts paired absolute X/Y mappings and exposed the new action fields in the visual editor.
- Documented mouse positioning, relative movement, wheel, click, and drag configuration in `docs/MIDI_TRANSLATIONS.md`.
- JavaScript syntax and JSON checks pass. Rust compilation, Windows SendInput behavior, and multi-monitor/hardware tests remain unverified because this environment lacks the Rust toolchain and Windows desktop runtime.

## Candidate 8 work — shared mouse-button ownership

- Added per-button ownership tracking for translation-held mouse buttons. Multiple MIDI controls can hold the same mouse button without one control's release cancelling another control's hold.
- Routed edge-triggered clicks through a transient owner so a click cannot release a mouse button held by a different translation.
- Translation disablement and application-scope changes release only that translation's hold.
- Added unit tests for multiple owners, duplicate presses, unmatched releases, and click-versus-hold interaction. Tests are authored but unexecuted because Cargo/rustc are unavailable in this environment.
- Existing MIDI audio-binding dispatch is unchanged.

## Candidate 9 development notes

- Added a sequential repeat macro step with a bounded repeat count (1–20), up to eight actions per repeated group, and a bounded interval (0–10 seconds) between iterations.
- Added repeat-step authoring to the macro editor, including repeat count, interval, and child action editing/reordering.
- Repeat actions run sequentially per iteration; the existing `Parallel` macro step remains concurrent and unchanged.
- Repeat steps are normalized before execution; invalid/empty repeat groups are retained as editable drafts but excluded from executable macros.
- Added Rust unit tests for repeat draft clamping and empty executable-repeat rejection. These tests have not been run in this environment because Cargo is unavailable.

- Hue manual bridge selection now treats the visible Manual IP field as authoritative while Manual IP mode is active, preventing a previously discovered address from overriding what the user typed. The Hue pairing E2E scenario explicitly clears saved pairing credentials, verifies the test IP, and asserts the action enters `Pairing...` before waiting for the pairing panel.
