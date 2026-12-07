# Wolf MIDI — All-in-one Windows development build

This source package consolidates the currently implemented Wolf work into one Windows NSIS build. It is not a set of separately installed feature packs: the existing WolfMIDI audio-binding application and the added translation/runtime features are compiled together.

## Included in this source snapshot

- Existing WolfMIDI audio/device bindings and profile persistence.
- MIDI translations with continuous value mapping, ranges, curves, deadzones, direction filters, and global/application scopes.
- Ordered profile MIDI modifiers, including channel/controller remapping, note transposition, value transforms, and optional suppression of matching translation input.
- Standard 14-bit CC pair handling, while retaining the original 7-bit events for the existing binding path.
- MIDI output actions including CC, pitch bend, notes, Program Change, and SysEx.
- OSC UDP input (opt-in via `WOLF_OSC_LISTEN_PORT`, loopback-only by default with explicit LAN binding via `WOLF_OSC_BIND_ADDR`) and OSC float output. The input decoder supports bounded OSC bundles (up to four nested levels and 64 messages per packet), with supported scalar arguments. Only the OSC immediate timetag is accepted; scheduled bundles are rejected rather than fired early. OSC input is rate-limited by a token bucket at 4,096 decoded events per second with a maximum burst of 4,096 events, dropping whole packets rather than partially delivering an over-budget bundle.
- Keyboard chords, holds, sequences, value bands, and shared held-key ownership. Key sequences are cancelled on translation scope loss, disablement, profile replacement, and application shutdown; their waits are interruptible.
- Mouse positioning, relative movement, wheel, click, held-button actions, and shared mouse-button ownership.
- Macro action, wait, parallel, and bounded repeat steps, with a five-minute macro execution budget and cooperative cancellation during shutdown, profile replacement, and app-data reset.
- External AutoHotkey and configured executable/script launching.
- Embedded Rhai translation scripts with normalized/raw MIDI context, bounded keyboard/mouse/MIDI/OSC/logging APIs, syntax validation without execution, a bounded 128-entry compiled-script cache, strict interpreter limits, and disabled file imports/dynamic eval. Embedded scripts are limited to 60 executions per second to retain responsive fader updates; external process launches have a separate 20-starts-per-second budget.
- Windows build script that runs dependency, architecture, formatting, Rust test, and desktop E2E checks before producing one NSIS installer.

## Not yet implemented / not claimed

- Full CoyoteMIDI feature parity has not been independently verified.
- OSC authentication and a guided OSC configuration UI are not included. Scheduled OSC bundles and multi-argument OSC messages are not supported.
- The translation UI has visual editing, MIDI learn, shortcut recording, reorder controls, application executable browsing/process checks, output summaries, a mapped-value dry-run preview, and a live MIDI output tester for CC, Pitch Bend, Program Change, Note On/Off, and confirmed SysEx sends.
- Note split/zones can be composed from multiple ordered MIDI modifier rules. Each rule can filter an inclusive note range and apply its own channel and semitone mapping. This is a rule-based zone system, not a graphical keyboard-split diagram or a dedicated multi-port routing matrix.
- The embedded script API exposes bounded direct MIDI output (CC, pitch bend, Program Change, Note On/Off, SysEx) and explicit OSC scalar UDP sends (float, integer, string). The Translations page includes a simulated-MIDI script test that executes with bounded dry-run output (no actual keyboard, mouse, MIDI, or OSC sends). See `docs/WOLFMIDI_SCRIPTING.md` for the exact current API.
- Full CoyoteMIDI feature parity has not been independently verified. OSC authentication/guided setup, scheduled bundles, and multi-argument OSC messages are not supported.
- The current Windows CI candidate has passed Rust compilation, formatting, clippy, unit tests, desktop E2E tests, dependency auditing, and NSIS installer generation. Physical MIDI hardware tests, sustained-load tests, clean installation, and in-place upgrade/migration still require manual verification.
- WolfMIDI's own updater endpoint/signing key, plugin catalog/trust root, and telemetry endpoint are not provisioned. Those upstream MIDIMaster services are disabled; the inherited release-publishing workflows are also disabled until WolfMIDI infrastructure exists.

## Build on Windows

1. Install Node.js 22+, Rust stable with `x86_64-pc-windows-msvc`, and Visual Studio 2022 Build Tools with the Desktop development with C++ workload and Windows SDK.
2. Open **x64 Native Tools Command Prompt for VS 2022**.
3. Run `build-windows.bat` from the repository root.
4. The script runs checks and creates the unified NSIS installer under `src-tauri\target\release\bundle\nsis\`.

The build script intentionally stops on the first failed check. It runs `cargo metadata` before formatting and tests so Cargo can resolve the new Rhai dependency and update `src-tauri/Cargo.lock`. The development environment used to prepare this source package has no Rust toolchain, so that lockfile refresh has not been performed here. Review and commit the generated lockfile after the first successful Windows dependency resolution. A successful ZIP integrity check is not a substitute for a successful Windows build.


### Macro lifecycle safety

Shutdown now atomically closes macro admission before cancelling registered workers. A MIDI event racing with shutdown cannot register a fresh macro after cleanup has begun. This is a shutdown-only latch; it is not reset during the process lifetime.


### Shutdown behavior

Application shutdown explicitly cancels active macro workers and MIDI key-sequence workers before profile translation holds are released and MIDI is stopped. Replacing or updating the active profile also cancels macros started by the outgoing profile without permanently closing macro admission; resetting app data cancels macros and key-sequence workers before clearing profile state. Key-sequence workers observe cancellation between keypresses and during their interruptible delays. This is cooperative cancellation: an OS input call already in progress cannot be retroactively interrupted.


### Embedded scripting runtime (new)

Wolf includes an embedded Rhai runtime for translation actions (`type: "script"`). It exposes normalized/raw MIDI context plus bounded keyboard, mouse, MIDI, OSC, and logging functions. It has operation, call-depth, source-size, container-size, per-translation cooldown, and global execution-rate limits. It does not expose arbitrary filesystem, process, socket, or Tauri APIs; OSC is limited to explicit scalar-send functions. See `docs/WOLFMIDI_SCRIPTING.md` for the API and examples.

### Embedded Rhai scripts

MIDI translation actions support embedded Rhai scripts through `TranslationAction::Script`. The runtime exposes normalized and raw MIDI values, previous-value context, channel/controller/device identifiers, bounded keyboard/mouse/MIDI/OSC actions, and logging. Scripts are limited to 16 KiB, 20,000 interpreter operations, 32 call levels, 32 system actions per execution, and the global runtime rate budget. Script syntax is now checked when a profile is validated, before it is saved or activated; runtime limits remain in force when the script executes.

The current script API is intentionally restricted: it does not expose arbitrary filesystem, process, network-socket, Tauri, or module-import access. Only explicit OSC scalar-send functions can transmit UDP packets. The script editor is part of the MIDI Translations visual editor; **Validate selected script** checks syntax, while **Test with simulated MIDI** executes a synthetic event with all side effects suppressed. Direct MIDI/OSC script functions are available with per-execution action limits.


## WolfMIDI identity and migration

- The desktop product name and Tauri bundle identifier are now `WolfMIDI` and `com.wolfmidi.desktop`.
- The Rust application crate and Node development package are named `wolfmidi` / `wolfmidi-development-tools`.
- The historical `%APPDATA%\MIDIMaster` data directory is intentionally retained so existing profiles, settings, plugins, and audio configuration remain available after the rebrand. The old Tauri identifiers are recognized during first-run path migration.
- The Windows startup shortcut and install marker use WolfMIDI names; cleanup also removes the old MIDIMaster startup shortcut and Run value.
- The old MIDIMaster update endpoint has been removed. Updates are deliberately disabled until WolfMIDI has its own HTTPS endpoint, release signing key, and verified update metadata. Do not ship an updater endpoint or key copied from MIDIMaster.
- The current icon artwork is a temporary copy of the inherited application icon. A new WolfMIDI logo, icon family, and visual brand system are explicitly deferred until the functionality work is complete.

The rebrand is not yet a 1.0 release. Cargo.lock still needs to be regenerated by Cargo after the Rhai dependency is included, and Windows compilation, installer, clean-install, and upgrade tests remain required.

- The inherited MIDIMaster plugin catalog and device-inventory telemetry endpoints are also disabled. WolfMIDI will not query the upstream Store or send device inventory to upstream telemetry. Re-enable either only after Wolf-owned service endpoints and signing/trust configuration are provisioned.
