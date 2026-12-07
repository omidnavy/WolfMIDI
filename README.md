<p align="center">
  <img src="src/assets/WolfMIDI.png" alt="WolfMIDI logo" width="220">
</p>

<h1 align="center">WolfMIDI</h1>

<p align="center">
  <strong>Make your MIDI controller do more.</strong><br>
  A Windows desktop app for turning faders, knobs, and buttons into audio controls,<br>
  keyboard and mouse actions, MIDI/OSC messages, macros, and custom workflows.
</p>

<p align="center">
  <strong>Windows only</strong> · Tauri v2 · Rust · MIT License
  <a href="https://omid.navy/wolfmidi">Official Website</a>
</p>

---

## What is WolfMIDI?

WolfMIDI brings two kinds of MIDI control together:

- **Hands-on audio control:** map hardware controls to system volume, individual applications, audio sessions, playback and recording devices, and supported integrations. Motorized faders and LEDs can receive feedback from the app.
- **Flexible MIDI actions:** use the same faders, knobs, and buttons to trigger keyboard shortcuts, mouse actions, macros, scripts, MIDI messages, OSC messages, and more.

The two systems work side by side. A fader can continue controlling an audio target while its MIDI value also drives a separate action. You do not have to turn a continuous control into a button to make it useful for something else.

WolfMIDI is built on the open-source [MIDIMaster](https://github.com/prgmitchell/MIDIMaster) codebase. It keeps the original audio-binding workflow while expanding the ways MIDI input can be interpreted and used.

## Why WolfMIDI exists

I started out as a CoyoteMIDI user. I was using the free tier with a **Hercules DJControl Compact**, and its 20-translation limit was workable for my setup. A few buttons had to remain unused, but that was not what made me look for another application.

One day, CoyoteMIDI began interpreting some of my MIDI input unpredictably. I removed the settings and reinstalled it, but the problem remained. That sent me looking for an open-source alternative, and that is how I found MIDIMaster.

MIDIMaster looked like a great foundation. It already did many things I wanted for audio control, and I especially liked features such as volume and screen-brightness control. But its fader assignments were mainly designed around those audio and system targets. I wanted to keep those strengths and also have the flexible, value-aware MIDI actions I appreciated in CoyoteMIDI.

**That combination became WolfMIDI:** MIDIMaster's audio-control foundation, extended with the MIDI mapping and automation capabilities I wanted for my own controller and workflows.

CoyoteMIDI was an inspiration for the workflow and ideas I wanted to bring into the project; WolfMIDI's codebase is derived from MIDIMaster. This is not a claim of complete CoyoteMIDI feature parity. The retrospective MIDI recorder is intentionally not part of WolfMIDI's scope.

## Features

### Audio and device bindings

- Map faders, knobs, and buttons to system master volume, the focused audio session, individual applications, and audio sessions.
- Control playback and recording devices, including switching the default device from a button binding.
- Use absolute or relative control modes.
- Combine multiple targets in one binding.
- Use Profiles to keep bindings, MIDI routes, OSD settings, and plugin settings together.
- Send MIDI feedback to motorized faders and supported controller LEDs.
- Choose value-following, audio-reactive, or always-on LED behavior where supported.
- Use utilities such as media controls, hotkeys, application launch, AutoHotkey scripts, profile switching, macros, and the Soundboard.

### Value-aware MIDI Actions

MIDI Actions are evaluated alongside the original audio bindings. Each rule can match a MIDI device, channel, controller or note, and message type. Unset selectors can act as wildcards.

- Run multiple independent actions from the same MIDI input.
- Map continuous values through input/output ranges, curves, deadzones, and direction filters.
- Trigger on raw MIDI values using exact values, sets of values, ranges, or greater-than/less-than conditions.
- Preserve repeated discrete events: repeated matching values can trigger repeatedly, even when the raw value has not changed.
- Set a per-rule cooldown, consume an event to stop later MIDI Actions from receiving it, or mute a signal before the other MIDI processing paths.
- Choose global rules or application-aware rules that depend on whether an application is focused, running, or not running.
- See live input activity on matching MIDI Action cards.

### Keyboard, mouse, MIDI, and OSC output

MIDI Actions can produce:

- **Keyboard:** key chords, Stroke/Down/Up/Hold modes, Match/Toggle/Duration hold policies, ordered key sequences, and value-band key triggers.
- **Mouse:** pointer movement, wheel movement, clicks, and held mouse buttons.
- **MIDI:** Control Change, pitch bend, notes, Program Change, and validated SysEx output.
- **OSC:** OSC float output, plus optional OSC-over-UDP input.
- **Automation:** existing macros, embedded Wolf scripts, configured executable launches, and AutoHotkey scripts.

The keyboard engine supports stateful shortcuts such as holding `ALT` while repeated `TAB` key-down events advance the Windows task switcher. Zero-delay key sequences can be sent as one ordered input batch rather than being artificially paced with sleeps.

### MIDI signal processing

The **Processing & filters** view lets you transform or filter incoming MIDI before it reaches MIDI Actions and the standard binding path. Supported processing includes input filtering and muting, channel/controller remapping, note transposition, value scaling and offsets, inversion, curves, and suppression options.

Standard paired 14-bit Control Change input is also recognized while preserving the original 7-bit events for the existing binding path.

### Plugins and integrations

WolfMIDI includes a runtime plugin system. Plugins can add targets, connection interfaces, runtime behavior, and feedback without requiring the main application to be rebuilt.

Bundled integrations include:

- **OBS Studio** — audio input volume controls.
- **Wave Link** — channel and mix controls.
- **Voicemeeter** — strips, buses, routing, hardware devices, MacroButtons, and presets.
- **FxSound** — EQ, effects, processing, and presets.
- **Philips Hue** — light and group brightness and on/off controls.

Third-party plugins can be packaged as `.midimaster` files. The [Plugin Developer Guide](docs/PLUGIN_DEVELOPER_GUIDE.md) documents the plugin API and starter template.

## Platform and project status

WolfMIDI currently supports **Windows only**. This is a deliberate scope decision; macOS support is not part of this project.

The project retains the historical MIDIMaster settings location for compatibility with existing profile and audio-binding data. Back up important settings before testing development builds or changing application versions.

This repository provides source code and build tooling. WolfMIDI's own update feed, online plugin catalogue, and signing/trust configuration are not provisioned in this source snapshot, so in-app self-updates and the online catalogue are not available. The inherited MIDIMaster update, catalogue, and telemetry services are not reused.

## Getting started

### Run from source

Requirements:

- Windows with the WebView2 Runtime.
- Rust stable and Cargo, with the `x86_64-pc-windows-msvc` target.
- Visual Studio 2022 Build Tools with **Desktop development with C++**, the MSVC v143 toolset, and a Windows SDK.
- Node.js 22+ and npm for the project checks and automated build.
- Tauri CLI v2.

Install the Tauri CLI if it is not already available:

```powershell
cargo install tauri-cli --version "^2" --locked
```

From the repository root, start the desktop app:

```powershell
cargo tauri dev
```

### Build and validate the Windows installer

Open **x64 Native Tools Command Prompt for VS 2022**, change to the repository directory, and run:

```bat
build-windows.bat
```

The script installs the locked Node dependencies, runs the plugin, MIDI regression, editor, workspace, architecture, Rust formatting, Rust test, and desktop E2E checks, then creates the NSIS installer. It stops at the first failed check. The installer is written under:

```text
src-tauri\target\release\bundle\nsis\
```

### Run the desktop E2E tests separately

With the Windows build prerequisites installed:

```powershell
npm ci
npm test
```

The E2E suite launches the real desktop application and an isolated virtual-audio service. It uses separate application data and private network/pipe endpoints; test results and failure evidence are written under `test-results/desktop-<timestamp>/`.

Physical MIDI hardware, live vendor integrations, clean installation, upgrades, and installer workflows still need validation on the target Windows environment.

## Documentation

| Guide | What it covers |
|---|---|
| [User Guide](docs/USER_GUIDE.md) | MIDI routes, profiles, device bindings, feedback, soundboard, targets, plugins, and troubleshooting |
| [MIDI Actions Quick Start](docs/MIDI_ACTIONS_QUICKSTART.md) | Getting started with value-based MIDI actions and common mappings |
| [MIDI Translations](docs/MIDI_TRANSLATIONS.md) | Input matching, raw-value conditions, scopes, output actions, modifiers, and event behavior |
| [Wolf scripting guide](docs/WOLFMIDI_SCRIPTING.md) | Embedded script API, limits, and examples |
| [Plugin Developer Guide](docs/PLUGIN_DEVELOPER_GUIDE.md) | Runtime plugin API, packaging, and development |
| [MIDI device inventory privacy](docs/MIDI_DEVICE_INVENTORY_PRIVACY.md) | Device inventory and privacy behavior |
| [Build and E2E invariants](docs/BUILD-AND-E2E-INVARIANTS.md) | Regression requirements that must remain protected during development |

## Safety notes

Embedded Wolf scripts use a restricted Rhai runtime with execution and resource limits. They do not have arbitrary filesystem, process, network-socket, or Tauri-command access. External executable and AutoHotkey actions are different: they launch programs or scripts that you configure. Only use executables and scripts you trust.

Optional OSC input is disabled unless configured. When enabled without a custom bind address, it listens on loopback by default. See the MIDI Translations guide before exposing OSC input to a network.

## Credits and trademarks

WolfMIDI is derived from [MIDIMaster](https://github.com/prgmitchell/MIDIMaster) by Mitchell and is distributed under the MIT license. Many thanks to the original project for providing the open-source foundation that made WolfMIDI possible.

[CoyoteMIDI](https://coyotemidi.com/) inspired parts of WolfMIDI's MIDI-action workflow. WolfMIDI is an independent project and is not affiliated with or endorsed by CoyoteMIDI or its developers.

Third-party product names, trademarks, and logos belong to their respective owners and are used only to identify supported products and integrations. WolfMIDI is not affiliated with, endorsed by, or sponsored by OBS Project, Elgato, VB-Audio, Signify, or other integration vendors.

## License

WolfMIDI is released under the [MIT License](LICENSE). The MIT license and its required copyright notice are retained from the MIDIMaster codebase.

  <a target="_blank" href="https://omid.navy/posts/488/wolfmidi-open-source-midi-control-app">Learn more about WolfMIDI story</a>
