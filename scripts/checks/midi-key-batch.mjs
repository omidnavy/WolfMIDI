import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [queue, keyInput, runtime, model, fields, quickBuilder] = await Promise.all([
  readFile("src-tauri/src/translation_key_queue.rs", "utf8"),
  readFile("src-tauri/src/translation_key_input.rs", "utf8"),
  readFile("src-tauri/src/runtime_midi.rs", "utf8"),
  readFile("src-tauri/src/model/translations.rs", "utf8"),
  readFile("src/features/translations/editor-fields.js", "utf8"),
  readFile("src/features/translations/quick-builder.js", "utf8"),
]);

assert.match(queue, /while let Ok\(keys\) = receiver\.try_recv\(\)/, "ready queued taps should be drained in FIFO order");
assert.match(queue, /send_translation_hotkeys_batch\(&batch\)/, "worker must submit a burst as one batch");

const batchStart = keyInput.indexOf("pub(crate) fn send_translation_hotkeys_batch");
const batchEnd = keyInput.indexOf("#[cfg(not(target_os = \"windows\"))]", batchStart);
assert.ok(batchStart >= 0 && batchEnd > batchStart, "Windows batch sender must exist");
const batchSender = keyInput.slice(batchStart, batchEnd);
assert.equal((batchSender.match(/SendInput\(/g) ?? []).length, 1, "a ready burst must use one SendInput call");
assert.doesNotMatch(batchSender, /thread::sleep|sleep\s*\(|Duration::/, "instant batch sender must not add delays");

assert.match(runtime, /steps\.iter\(\)\.all\(\|step\| step\.delay_ms == 0\)/, "zero-delay sequences must take the batch fast path");
assert.match(runtime, /translation_key_queue::send_translation_key_sequence_now\(&steps\)/, "runtime must route zero-delay sequences through the queue batch helper");
// The fast-path implementation intentionally lives in translation_key_queue.rs,
// not runtime_midi.rs. Keep the test following the helper's real module owner.
assert.doesNotMatch(runtime, /pub\(crate\) fn send_translation_key_sequence_now/, "sequence batch implementation belongs to the queue module");
const sequenceBatchStart = queue.indexOf("pub(crate) fn send_translation_key_sequence_now");
const sequenceBatchEnd = queue.indexOf("#[cfg(not(target_os = \"windows\"))]", sequenceBatchStart);
assert.ok(sequenceBatchStart >= 0 && sequenceBatchEnd > sequenceBatchStart, "sequence batch helper must exist in the queue module");
const sequenceBatch = queue.slice(sequenceBatchStart, sequenceBatchEnd);
assert.match(sequenceBatch, /steps\.iter\(\)\.map\(\|step\| step\.keys\.clone\(\)\)/, "zero-delay sequence must preserve ordered chord steps");
assert.match(sequenceBatch, /send_translation_hotkeys_batch\(&chords\)/, "zero-delay sequence must be sent as one keyboard batch");
assert.doesNotMatch(sequenceBatch, /thread::sleep|sleep\s*\(|Duration::from_millis/, "instant sequence helper must not add inter-step sleeps");
assert.match(model, /fn default_step_delay\(\) -> u16 \{ 0 \}/, "legacy steps without a delay should default to instant");
assert.match(fields, /row\.delay_ms \?\? 0/, "new editor rows should default to zero delay");
assert.match(fields, /Make sequence instant \(set all delays to 0 ms\)/, "existing sequences need a one-click instant option");
assert.match(quickBuilder, /keySequence: \{ steps: \[\{ keys: \[\"LEFT\"\], delay_ms: 0 \}\] \}/, "quick builder sequence should default to zero delay");

console.log("Instant MIDI key-burst regression passed: zero sleeps, ordered FIFO queue batch, one SendInput call, and zero-delay sequence fast path.");
