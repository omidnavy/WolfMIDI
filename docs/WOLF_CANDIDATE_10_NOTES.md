# Wolf development candidate 10

## Macro runtime safety

- Added a five-minute wall-clock execution budget for each macro invocation.
- The budget is checked before each top-level step and within repeated action groups.
- Wait steps and repeat intervals are capped to the remaining budget instead of allowing configured delays to extend a macro indefinitely.
- A budget overrun is logged and reported through the existing macro-completed-with-warnings event.
- Added a Rust unit test for the finite initial runtime budget.

## Verification status

- JavaScript syntax checks: passed in the available Node.js runtime.
- `package.json` and Tauri configuration JSON parsing: passed.
- Rust formatting, compilation, and unit tests: not run; this environment does not have the Rust toolchain installed.
- Windows behavior and MIDI hardware tests: not run.

This is a development candidate, not a release. It now includes an embedded Rhai runtime for MIDI translation scripts, separate from external AutoHotkey/process launching. The runtime and Windows build still require compilation and runtime verification.
