import assert from "node:assert/strict";
import {
  buildLeftRightValuePair,
  parseRawMidiValueList,
} from "../../src/features/translations/quick-builder.js";

const [left, right] = buildLeftRightValuePair({
  controller: 48,
  channel: 0,
  cooldownMs: 125,
  deviceId: "test-midi-device",
  idPrefix: "test-cc48",
});

assert.equal(left.input.message_type, "ControlChange");
assert.equal(left.input.controller, 48);
assert.equal(right.input.controller, 48);
assert.equal(left.input.device_id, "test-midi-device");
assert.equal(left.input.direction, "any");
assert.equal(right.input.direction, "any");
assert.equal(left.cooldown_ms, 125);
assert.equal(right.cooldown_ms, 125);
assert.deepEqual(left.value_match, { mode: "oneOf", values: [0, 1] });
assert.deepEqual(right.value_match, { mode: "oneOf", values: [126, 127] });
assert.deepEqual(left.action, { type: "keyChord", keys: ["LEFT"] });
assert.deepEqual(right.action, { type: "keyChord", keys: ["RIGHT"] });

const incoming = [0, 0, 0, 1, 1, 1, 126, 127, 126, 1, 0];
const leftTriggers = incoming.filter((value) => left.value_match.values.includes(value));
const rightTriggers = incoming.filter((value) => right.value_match.values.includes(value));
assert.equal(leftTriggers.length, 8);
assert.equal(rightTriggers.length, 3);
assert.deepEqual(parseRawMidiValueList("0, 1", 127), [0, 1]);
assert.deepEqual(parseRawMidiValueList("126 127", 127), [126, 127]);
assert.deepEqual(parseRawMidiValueList("1 1 0 0 0 1 126 126 127 127", 127), [1, 0, 126, 127]);
assert.deepEqual(parseRawMidiValueList("0, 0", 127), [0]);
assert.throws(() => buildLeftRightValuePair({ controller: 48, cooldownMs: -1 }), /Cooldown/);

console.log("CC48 value-pair regression passed: 8 LEFT triggers, 3 RIGHT triggers.");
