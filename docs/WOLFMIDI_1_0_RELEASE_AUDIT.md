# WolfMIDI 1.0 — Release audit for the current source candidate

**Audit date:** 2026-11-21  
**Disposition:** NOT RELEASE-READY — development source candidate only

This audit records what was directly inspected in this source tree and what remains unverified. It intentionally does not convert implementation presence into a release pass.

## Confirmed in source

- Tauri product name is `WolfMIDI`; bundle identifier is `com.wolfmidi.desktop`.
- The Rust package is named `wolfmidi`.
- The original MIDIMaster settings location is retained by the migration/compatibility code; do not remove it without a tested migration plan.
- The translation engine has continuous input/output ranges, curves, deadzones, direction filtering, global/application scopes, and multiple action types.
- The script engine embeds Rhai and exposes bounded keyboard/mouse actions, MIDI CC, pitch bend, Program Change, Note On/Off, SysEx, and scalar OSC float/integer/string helpers.
- `test_embedded_script` runs a simulated MIDI context with script output functions in dry-run mode. The current UI uses fixed sample values rather than exposing a complete custom event simulator.
- MIDI modifiers support input filters, output device/channel/controller remapping, note transpose, value scaling/offset, inversion, linear/exponential/logarithmic curves, and suppression.
- Modifier processing uses a private event copy for the translation pipeline; the legacy audio-binding path receives the original event.
- A Windows build script runs dependency installation, plugin/architecture checks, Cargo metadata/lock resolution, formatting, Rust tests, E2E tests, and NSIS packaging.
- The ZIP archive passed `unzip -t` integrity validation.
- All JavaScript files under `src/` and `scripts/` passed `node --check` in the available environment. JSON and TOML files parsed successfully.

## Known implementation gaps

- The translation list still exposes an advanced JSON editor; this is not yet the complete polished translation workflow in the acceptance criteria.
- The translation test experience is not a general real-output preview/test harness for every action type. The script simulator is a dry-run tool only.
- The Modifiers page still includes an advanced JSON editor and does not implement split/zone configuration.
- Modifier output-device fields are data-model remapping; this must not be represented as a fully verified device-routing/port-forwarding subsystem without end-to-end tests.
- The script simulator currently supplies a fixed sample event from the UI; arbitrary configurable simulated events and richer diagnostics remain outstanding.
- OSC script helpers support scalar arguments only; OSC arrays, bundles, blobs, and scheduled timetags are not supported by the current API.
- No test evidence from physical MIDI hardware or a Windows runtime is included in this source package.

## Release blockers

1. `src-tauri/Cargo.lock` does not contain a `rhai` package entry even though `Cargo.toml` declares Rhai. Cargo must regenerate the lockfile on a machine with the supported toolchain and commit the result.
2. Rust/Cargo are not installed in the audit environment, so Rust formatting, compilation, unit tests, and Tauri packaging were not run here.
3. `npm ci` did not complete in the audit environment; frontend E2E and architecture checks could not be run. The direct JavaScript syntax checks did pass.
4. The updater configuration has an empty endpoint list and updater artifact generation is disabled. WolfMIDI therefore does not yet have a functioning independent update feed.
5. No WolfMIDI signing credentials, release endpoint, or published update manifest are configured in this source package.
6. No Windows NSIS installer artifact, clean-install test, or in-place MIDIMaster-to-WolfMIDI settings migration test is included.
7. No Windows desktop E2E results or sustained physical/virtual MIDI load results are included.

## Required next release verification

Run `build-windows.bat` on a clean Windows 11 x64 MSVC machine with Rust stable, Node.js 22+, WebView2, and Visual Studio 2022 C++ Build Tools. Resolve and commit `src-tauri/Cargo.lock`; do not hand-edit it. Then retain the logs and artifacts for Cargo tests, frontend/desktop E2E tests, and NSIS packaging. Separately configure Wolf-owned updater hosting and signing credentials, then test clean installation and upgrade/migration while confirming the original audio bindings and settings remain intact.

Only after those results exist should the release checklist be checked off and this source be labelled WolfMIDI 1.0.

## Follow-up implementation pass (2026-11-21)

The current development tree now includes:
- Configurable simulator controls for normalized value, previous value, raw MIDI value, channel, controller/note, and device ID. Embedded-script simulation remains dry-run only.
- A per-translation dry-run preview that applies the input range, deadzone, curve, and output-range mapping formula, then describes the configured output action (including mapped MIDI CC/pitch-bend values, OSC float values, mouse position, thresholds, and process/script actions). This is explanatory only; it does not send hardware or OS output.
- Note-zone modifier fields: inclusive note minimum/maximum, optional zone output channel, and zone-specific semitone offset. Legacy JSON remains compatible through serde defaults. These zone fields apply to Note messages; existing generic transpose remains available.
- Visual modifier controls for the new note-zone fields.

Still not release verified:
- Rust compilation/tests and Cargo.lock regeneration (Cargo is unavailable in this build environment).
- A true universal output test that safely dispatches each action family through a backend dry-run executor; the new general preview computes the mapped value and describes the configured action but does not execute it.
- Windows installer, install/upgrade migration, sustained MIDI, and updater signing/feed verification.
