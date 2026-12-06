import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [html, workspace, styles, bindingsCss, e2e, translationEditor, translationCss, backendEvents, activityModule, badgeModule, helperSource, scenarios] = await Promise.all([
  read("../../src/index.html"),
  read("../../src/features/bindings/workspace.js"),
  read("../../src/styles/bindings/workspace.css"),
  read("../../src/styles/bindings/workspace.css"),
  read("../e2e/editors.mjs"),
  read("../../src/features/translations/editor.js"),
  read("../../src/styles/translations.css"),
  read("../../src/app/controllers/backend_events.js"),
  read("../../src/features/translations/live_input_activity.js"),
  read("../../src/features/translations/live_input_badges.js"),
  read("../e2e/helpers/bindings-view.mjs"),
  read("../e2e/scenarios.mjs"),
]);

// Keep one Bindings destination, but do not ship the experimental combined
// inventory: the familiar MIDIMaster Device Bindings editor is the startup view.
assert.match(html, /<section id="main-screen"[^>]*data-page-panel="bindings"/);
assert.match(html, /id="bindings-workspace-tabs"[^>]*role="tablist"/);
for (const view of ["hardware", "actions", "processing"]) {
  assert.match(html, new RegExp(`data-bindings-view="${view}"`));
  assert.match(html, new RegExp(`data-bindings-view-panel="${view}"`));
  assert.match(workspace, new RegExp(`\\"${view}\\"`));
}
assert.equal([...html.matchAll(/data-bindings-view="[^"]+"/g)].length, 3, "there must be exactly three workspace tabs");
assert.match(html, /id="bindings-view-hardware"[^>]*is-active[^>]*aria-selected="true"/);
assert.match(html, /id="bindings-workspace-content"[^>]*data-view="hardware"/);
assert.match(html, /id="bindings-hardware-view" class="bindings-workspace-view"/);
assert.doesNotMatch(html, /bindings-view-all|bindings-unified-overview|bindings-unified-list|bindings-overview-/);
assert.doesNotMatch(workspace, /bindings-view-all|bindings-unified-overview|get_active_profile|localStorage/);
assert.match(workspace, /applyView\("hardware"\)/);
assert.match(workspace, /wolfmidi:bindings-view-changed/);
assert.doesNotMatch(bindingsCss, /data-bindings-view="all"|bindings-unified|bindings-overview/);
assert.match(styles, /#main-screen\[data-bindings-view="hardware"\] #bindings-hardware-view/);
assert.match(html, /id="translations-page"[^>]*data-bindings-view-panel="actions"/);
assert.match(html, /id="modifiers-page"[^>]*data-bindings-view-panel="processing"/);
assert.match(html, /id="translations-mute-add"/);
assert.match(html, /id="translations-mute-list"/);
assert.doesNotMatch(html, /data-page="translations"|data-page="modifiers"/);
assert.doesNotMatch(html, /data-page-panel="translations"|data-page-panel="modifiers"/);
assert.match(html, /features\/bindings\/workspace\.js/);
assert.match(workspace, /querySelectorAll\("#bindings-workspace-tabs \[role=tab\]\[data-bindings-view\]"\)/, "workspace must enumerate only actual tab buttons");
assert.match(e2e, /#bindings-workspace-tabs \[role=tab\]\[data-bindings-view\]/, "E2E must count actual tab buttons, not root active-view state");
assert.match(e2e, /broken combined overview is removed/);
assert.match(scenarios, /focused Device Bindings editor is the stable default view/);
assert.match(helperSource, /#bindings-view-hardware/);
assert.match(helperSource, /#binding-search/);

// The live badge reflects the input signal rather than the configured value
// condition, with independent filtering for concrete fields and wildcard fields.
const { midiInputMatchesEvent, matchingMidiRuleIndexes } = await import("../../src/features/translations/live_input_activity.js");
const incoming = { device_id: "midi-device-a", channel: 2, controller: 48, msg_type: "ControlChange", value: 1 };
assert.equal(midiInputMatchesEvent({ device_id: "midi-device-a", channel: 2, controller: 48, message_type: "ControlChange" }, incoming), true);
assert.equal(midiInputMatchesEvent({ device_id: null, channel: null, controller: null, message_type: "ControlChange" }, incoming), true, "null input fields are wildcards");
assert.equal(midiInputMatchesEvent({ device_id: "other-device", channel: 2, controller: 48, message_type: "ControlChange" }, incoming), false);
assert.equal(midiInputMatchesEvent({ device_id: "midi-device-a", channel: 1, controller: 48, message_type: "ControlChange" }, incoming), false);
assert.equal(midiInputMatchesEvent({ device_id: "midi-device-a", channel: 2, controller: 49, message_type: "ControlChange" }, incoming), false);
assert.equal(midiInputMatchesEvent({ device_id: "midi-device-a", channel: 2, controller: 48, message_type: "Note" }, incoming), false);
const rules = [
  { id: "match-exact", input: { device_id: "midi-device-a", channel: 2, controller: 48, message_type: "ControlChange" } },
  { id: "match-wildcard", input: { device_id: null, channel: null, controller: null, message_type: "ControlChange" }, value_match: { mode: "range", min: 90, max: 127 } },
  { id: "not-match", input: { device_id: "midi-device-b", channel: 2, controller: 48, message_type: "ControlChange" } },
];
assert.deepEqual(matchingMidiRuleIndexes(rules, incoming), [0, 1], "live badge must show received input even when a value condition does not match");
assert.match(backendEvents, /wolfmidi:midi-event-received/);
assert.match(translationEditor, /initializeLiveInputBadges\(/);
assert.match(translationEditor, /dataset\.inputActivityBadge = "true"/);
assert.match(badgeModule, /matchingMidiRuleIndexes\(rules, event\?\.detail\)/);
assert.match(badgeModule, /activityDurationMs = 520/);
assert.match(translationCss, /\.translation-rule-order-number\.is-receiving/);
assert.match(translationCss, /\.translation-rule-order-number\.is-receiving::after/);

// Preserve the editor's existing selector semantics and avoid duplicate IDs.
assert.match(translationEditor, /actionSelect\.dataset\.role\s*=\s*["']translation-action-type["']/);
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const seen = new Set();
const duplicates = new Set();
for (const id of ids) {
  if (seen.has(id)) duplicates.add(id);
  seen.add(id);
}
assert.deepEqual([...duplicates], [], `Duplicate IDs: ${[...duplicates].join(", ")}`);

console.log("Bindings workspace check passed: All Bindings removed, Device Bindings is the startup view, three focused tabs remain, and MIDI Actions live-input matching/badges are covered.");
