# WolfMIDI — integrated build/test fixes (24 November 2026)

This complete source package includes the recent fixes directly in the project; no patch script or manual file merging is required.

## Integrated fixes

- Corrected `matcher_checks_message_and_controller`: an omitted controller filter is intentionally a wildcard, so the test now sets `controller: Some(7)` before asserting that controller 8 does not match. It also verifies that a different MIDI message type is rejected.
- Reordered embedded-script validation so the 16 KiB byte limit is checked before the empty/whitespace-only check. Oversized whitespace-only scripts now report the size-limit error consistently in both validation and execution.
- Corrected Windows X1/X2 mouse-button data: `XBUTTON1` and `XBUTTON2` are data values (`0x0001`, `0x0002`), not `MOUSEEVENTF_*` event flags. The event flags remain `MOUSEEVENTF_XDOWN` / `MOUSEEVENTF_XUP`.
- Fixed the OSC input loop's mutex-guard temporary lifetime by dropping the `if let` expression before the closure returns; removed an unnecessary `mut` from its shutdown receiver.
- Updated `build-windows.bat` to run `cargo fmt --all` automatically before checking formatting and running tests. The build script no longer requires a separate manual formatting step.

## Build

Run `build-windows.bat` from the project root in an x64 Native Tools Command Prompt for Visual Studio 2022. The script installs locked Node dependencies, checks plugins and architecture rules, formats and checks Rust, runs Rust and desktop E2E tests, then builds the NSIS installer.

The changes above were reviewed against the failing test output and source. This packaging environment does not have Cargo/Rust installed, so the Rust test suite and Windows installer were not executed here. The first Windows build is the verification step.

## Follow-up: updater E2E retry and MIDI modifier warning

- The updater retry E2E now verifies that a manual retry actually invokes `check_for_updates`, leaves the button usable, and correctly retains the configuration error while the WolfMIDI release endpoint/signing key are not provisioned. It no longer expects a successful check from a deliberately disabled updater.
- MIDI modifier transpose validation now uses the inclusive `-127..=127` range. This preserves rejection of `i8::MIN`, accepts both supported boundaries, and removes the useless `i8 > 127` comparison warning.


## Follow-up: connection-tab selection race (26 November 2026)

- Fixed an asynchronous mounting race in `src/app/connections_panel.js`. The requested tab is captured before plugin/browser tab discovery completes; previously, the late completion could overwrite a newer tab selected by the user and reactivate the stale tab.
- Added a user-selection revision so both the normal mount path and the unchanged-signature fast path preserve the latest user selection after asynchronous work. Opening a plugin panel from a browser card is included in the same selection tracking.
- Strengthened the Hue pairing E2E scenario to wait for the Hue tab to remain selected, use the Hue pane directly, and assert that Manual IP is visible before entering an address. This makes the test diagnose tab selection and panel visibility separately.
- JavaScript syntax checks passed across the source, scripts, and bundled plugin modules. The Windows desktop E2E suite and architecture check were not run in this packaging environment; the E2E suite requires Windows/WebView2, and the architecture checker requires the locked npm dependencies (`acorn`).

## Follow-up: binding search E2E reliability (26 November 2026)

- Registered the binding search control in the list-controls owner and refreshes filtering for both `input` and native `search` events. This keeps live typing and the search field's native clear/submit interactions on the same refresh path.
- Added a deterministic WebView2 E2E helper that uses the native input value setter and dispatches a bubbling `InputEvent`; this avoids making the filter test depend on the test host's keyboard-layout behavior.
- Updated the search scenario to assert the actual input value and the exact `perf-binding-49` row, rather than relying only on a rendered-row count.
- Confirmed that the synthetic 50-binding fixture resolves `Performance binding 49` to exactly `perf-binding-49` and that the button filter returns 13 bindings. JavaScript syntax checks passed across all source and script modules.
- The Windows/WebView2 desktop E2E suite was not executable in this packaging environment. Re-run it on Windows to verify the full native interaction path.

## Follow-up: MIDI translation cooldown and burst responsiveness (3 December 2026)

- Added a per-translation `cooldown_ms` setting, exposed in both the quick builder and the rule editor as **Cooldown after trigger (seconds)**. Zero is the default and does not suppress repeated matching messages. The setting is backward-compatible with existing profiles and validated from 0 to 3600 seconds.
- Cooldown timestamps are tracked per translation and cleared when a profile is activated or MIDI routes are reconfigured. Stateful key/mouse holds still release as soon as their input condition ends.
- Marked the queue's compatibility `enqueue` helper as test/performance-audit-only, removing the unused method from normal library builds while retaining the test and benchmark paths.
- Increased the preserved discrete-event queue capacity to 4096 and added a 1000-event burst regression test. The queue retains FIFO order for discrete raw-value rules while unfiltered continuous CC traffic still uses latest-value coalescing.
- Moved translation hotkey output to a dedicated bounded FIFO worker. Each translation chord is injected as one ordered Windows `SendInput` batch without per-event sleeps; the existing MIDIMaster-compatible hardware binding path keeps its original conservative key timing.
- Added cooldown boundary tests, extended the CC 48 value-pair check to validate cooldown propagation, and documented the CoyoteMIDI-style cooldown behavior.
- JavaScript syntax checks passed for 220 files, the standalone CC 48 / cooldown regression passed, and a manual architecture line-limit inventory passed. The full architecture checker and bundled-plugin check could not run here because the locked npm dependencies were unavailable; Rust compilation/tests also remain to be verified on Windows.

## Follow-up: Hue Manual IP mode E2E state isolation (4 December 2026)

- The Hue pairing scenario now checks the live plugin pairing action before entering Manual IP mode. If the running plugin still has a pairing credential (for example after a profile fixture update or a plugin reload), the test unpairs through the actual Hue UI and waits for the profile save to complete.
- Manual IP mode is verified as a complete UI state: the Manual IP button must be active, its row must be rendered, and the input itself must be visible. A failed transition now reports the pane's pairing label, setup visibility, Manual IP button state, and row display state rather than a generic visibility timeout.
- Applied the same setup helper before the first pairing attempt and after disabling/re-enabling the Hue plugin. This ensures both lifecycle paths start from an explicitly unpaired runtime state.
- JavaScript syntax checks passed for 271 source, plugin, and script files. The Hue Manual IP guard, repeated CC 48 value-pair regression, and instant MIDI keyboard-burst regression passed. The Windows/WebView2 E2E run remains to be verified on the user's machine.
