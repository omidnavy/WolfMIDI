import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getActionEditorFields, parseShortcutText } from "../../src/features/translations/editor-fields.js";

assert.deepEqual(parseShortcutText("ALT+TAB"), ["ALT", "TAB"]);
assert.deepEqual(parseShortcutText("CTRL + SHIFT + S"), ["CTRL", "SHIFT", "S"]);
assert.deepEqual(parseShortcutText("ALT, TAB"), ["ALT", "TAB"]);
assert.deepEqual(parseShortcutText("  CTRL + A, F5 "), ["CTRL", "A", "F5"]);

const strokeFields = getActionEditorFields({ type: "keyChord", keys: ["ALT", "TAB"], stroke_type: "stroke" });
assert.deepEqual(strokeFields.map(([key]) => key), ["keys", "stroke_type"]);
const holdMatchFields = getActionEditorFields({ type: "keyChord", keys: ["SPACE"], stroke_type: "hold", hold_mode: "match" });
assert.deepEqual(holdMatchFields.map(([key]) => key), ["keys", "stroke_type", "hold_mode"]);
const holdDurationFields = getActionEditorFields({ type: "keyChord", keys: ["SPACE"], stroke_type: "hold", hold_mode: "duration", hold_duration_ms: 500 });
assert.deepEqual(holdDurationFields.map(([key]) => key), ["keys", "stroke_type", "hold_mode", "hold_duration_ms"]);

const [model, keyActions, durationQueue, helpers, keyInput, editorFields, invariants, build] = await Promise.all([
  readFile(new URL("../../src-tauri/src/model/translations.rs", import.meta.url), "utf8"),
  readFile(new URL("../../src-tauri/src/runtime_midi/key_actions.rs", import.meta.url), "utf8"),
  readFile(new URL("../../src-tauri/src/translation_key_queue.rs", import.meta.url), "utf8"),
  readFile(new URL("../../src-tauri/src/runtime_helpers.rs", import.meta.url), "utf8"),
  readFile(new URL("../../src-tauri/src/translation_key_input.rs", import.meta.url), "utf8"),
  readFile(new URL("../../src/features/translations/editor-fields.js", import.meta.url), "utf8"),
  readFile(new URL("../../docs/BUILD-AND-E2E-INVARIANTS.md", import.meta.url), "utf8"),
  readFile(new URL("../../build-windows.bat", import.meta.url), "utf8"),
]);
for (const mode of ["Stroke", "Down", "Up", "Hold"]) assert.match(model, new RegExp(`\\b${mode}\\b`));
for (const mode of ["Match", "Toggle", "Duration"]) assert.match(model, new RegExp(`\\b${mode}\\b`));
for (const mode of ["KeyStrokeType::Stroke", "KeyStrokeType::Down", "KeyStrokeType::Up", "KeyStrokeType::Hold"]) assert.ok(keyActions.includes(mode), `keyboard action runtime missing ${mode}`);
assert.match(helpers, /"ALT"\s*\|\s*"OPTION"\s*=>\s*Some\(0x12\)/);
assert.match(helpers, /"TAB"\s*=>\s*Some\(0x09\)/);
assert.match(helpers, /fn alt_tab_is_a_valid_two_key_chord/);
assert.match(keyActions, /KeyStrokeType::Down[\s\S]*?repeat_translation_key_primaries\(keys\)/,
  "repeated KeyStrokeType::Down events must repeat primary key-down events while keeping modifiers held");
assert.match(keyInput, /pub\(crate\) fn repeat_translation_key_primaries/);
assert.match(keyInput, /filter\(\|vk\| !hotkey_vk_is_modifier\(\*vk\)\)/,
  "the repeat helper must not release modifier keys such as ALT");
const repeatFunction = keyInput.match(/pub\(crate\) fn repeat_translation_key_primaries[\s\S]*?(?=\n#\[cfg\(not\(target_os = "windows"\)\)\])/ )?.[0] ?? "";
assert.ok(repeatFunction, "the repeated key-down helper must exist");
assert.doesNotMatch(repeatFunction, /KEYEVENTF_KEYUP|key_up|key_event\([^)]*true/,
  "repeated ALT+TAB must inject another primary key-down without releasing it");
assert.match(repeatFunction, /filter\(\|vk\| !hotkey_vk_is_modifier\(\*vk\)\)/,
  "repeat events must target primary keys and leave ALT held");
assert.match(durationQueue, /repeated_duration_trigger_extends_the_same_hold_without_repressing/);
assert.match(durationQueue, /shared_duration_chord_releases_only_after_its_last_owner_expires/);
assert.match(editorFields, /Use Alt\+Tab/);
assert.match(editorFields, /Windows reserves Alt\+Tab/);
assert.match(invariants, /Hue Manual IP \/ pairing E2E scenario/);
assert.match(build, /check:midi-key-output-modes/);

console.log("MIDI keyboard output modes passed: Stroke/Down/Up/Hold, Match/Toggle/Duration, repeated ALT+TAB key-down without key-up, repeat-extended timers, parsing, and Hue build invariants.");
