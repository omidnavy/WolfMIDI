# WolfMIDI 1.0 — Release Acceptance Criteria

See [the current release audit](WOLFMIDI_1_0_RELEASE_AUDIT.md) for source-confirmed capabilities, known gaps, and environment-specific blockers.

This document is the release gate for WolfMIDI 1.0. Implementation progress alone does not establish completion. Every applicable criterion must be demonstrated by tests or a documented manual verification. Features explicitly excluded from the product are not required.

## Product scope and exclusions

- Windows desktop application only.
- No retrospective MIDI recording functionality.
- No macOS support.
- Preserve existing MIDIMaster audio, device, plugin, and profile functionality while adding the independent translation subsystem.

## Priority 1 — Complete the user experience

- [ ] Proper translation creation and editing.
- [ ] MIDI input capture directly from the controller.
- [ ] Keyboard shortcut recording.
- [ ] Output preview and test buttons.
- [ ] Clear editing of value ranges, thresholds, curves, and directions.
- [ ] Application selection and process detection.
- [ ] Reordering and organizing translations.

## Priority 2 — Finish scripting

- [ ] Dedicated script editor.
- [ ] Direct MIDI output functions.
- [ ] OSC functions.
- [ ] Better error reporting and script diagnostics.
- [ ] Script examples and API documentation.
- [ ] Test scripts against simulated MIDI events.

## Priority 3 — Complete modifiers

- [ ] Proper Modifiers management page.
- [ ] Transpose, velocity curves, and channel remapping controls.
- [ ] Device filtering and routing.
- [ ] Split and zone configuration.
- [ ] Tests proving modifiers do not accidentally change existing audio bindings.

## Priority 4 — Reliability and compatibility

- [ ] Test all MIDI message types and devices.
- [ ] Test simultaneous translations.
- [ ] Test overlapping key and mouse holds.
- [ ] Test focus changes and profile replacement.
- [ ] Test MIDI input and output under sustained load.
- [ ] Test malformed OSC packets and network exposure.
- [ ] Test existing audio features after all additions.

## Priority 5 — Release engineering

- [ ] Regenerate and commit `Cargo.lock`.
- [ ] Build and test on Windows.
- [ ] Change the product name and application identifiers safely.
- [ ] Configure a separate Wolf updater feed.
- [ ] Test upgrades and settings migration.
- [ ] Produce and test a clean Windows installer.
- [ ] Complete user documentation.

## Evidence required before declaring 1.0

- Rust unit-test results from the release source revision.
- Frontend and desktop E2E test results from Windows.
- Windows installer artifact and successful installation evidence.
- Clean-install and in-place-upgrade results, including preservation of original audio bindings and settings.
- MIDI input/output test results covering supported message types and sustained operation.
- A clear list of any unsupported or intentionally excluded behaviors.

A checkbox must remain unchecked until its evidence exists. Lack of a Windows environment, MIDI hardware, updater endpoint, or signing credentials must be recorded as an unverified release blocker, not treated as a pass.
