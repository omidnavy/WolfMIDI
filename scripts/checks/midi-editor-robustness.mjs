import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPersistence } from "../../src/features/profiles/controllers/persistence.js";
import { createEditorAutosave } from "../../src/features/translations/editor_autosave.js";
import { saveTranslationsToProfile } from "../../src/features/translations/profile_persistence.js";
import { initializeTranslationExamples } from "../../src/features/translations/editor_examples.js";
import { initializeLiveInputBadges } from "../../src/features/translations/live_input_badges.js";
import { initializeMidiOutputTester } from "../../src/features/translations/output_test.js";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [html, editor, quickBuilder, styles, bindingsCss, workspace, persistence, profileLoading, keyActions, keyInput, invariants, build, profilePersistence, autosaveModule, importExport, e2eEditors, activityModule, badgeModule, outputTestModule, examplesModule, backendEvents, folderModule, ruleModalModule] = await Promise.all([
  read("../../src/index.html"),
  read("../../src/features/translations/editor.js"),
  read("../../src/features/translations/quick-builder.js"),
  read("../../src/styles/translations.css"),
  read("../../src/styles/bindings/workspace.css"),
  read("../../src/features/bindings/workspace.js"),
  read("../../src/features/profiles/controllers/persistence.js"),
  read("../../src/features/profiles/controllers/profile_loading.js"),
  read("../../src-tauri/src/runtime_midi/key_actions.rs"),
  read("../../src-tauri/src/translation_key_input.rs"),
  read("../../docs/BUILD-AND-E2E-INVARIANTS.md"),
  read("../../build-windows.bat"),
  read("../../src/features/translations/profile_persistence.js"),
  read("../../src/features/translations/editor_autosave.js"),
  read("../../src/features/profiles/controllers/import_export.js"),
  read("../e2e/editors.mjs"),
  read("../../src/features/translations/live_input_activity.js"),
  read("../../src/features/translations/live_input_badges.js"),
  read("../../src/features/translations/output_test.js"),
  read("../../src/features/translations/editor_examples.js"),
  read("../../src/app/controllers/backend_events.js"),
  read("../../src/features/translations/translation_folders.js"),
  read("../../src/features/translations/translation_rule_modal.js"),
]);

// A MIDIMaster settings save must merge only its owned fields into the active
// full profile, serialized with the translation editor's own autosaves.
assert.match(persistence, /enqueueProfileSave\(async \(\) =>/);
assert.match(persistence, /enqueueProfileSave\(\(\) =>[\s\S]*?start_midi_device_routes/);
assert.match(persistence, /const activeProfile = await invoke\("get_active_profile"\)/);
assert.match(persistence, /\.\.\.activeProfile/);
assert.match(persistence, /midi_device_preference_set: true/);
assert.match(profilePersistence, /enqueueProfileSave\(async \(\) =>/);
assert.match(profilePersistence, /profile\.translations = translationsSnapshot/);
assert.match(profilePersistence, /profile\.midi_modifiers = modifiersSnapshot/);
assert.match(profilePersistence, /profile\.midi_input_mutes = mutesSnapshot/);
assert.match(profilePersistence, /profile\.translation_folders = foldersSnapshot/);
assert.match(editor, /createTranslationRuleModal/);
assert.match(editor, /folderManager\.renderGroups/);
assert.match(editor, /inputMutes\.addFromRule/);
assert.match(editor, /modal\.destroy\(\)/);
assert.match(editor, /ruleEditModalControllers\.clear\(\)/);
assert.match(ruleModalModule, /removeEventListener\("midimaster:locale-changed", applyLocale\)/);
assert.match(folderModule, /t\("translations\.folders\.unfiled"\)/);
assert.match(folderModule, /t\("translations\.folders\.nameExists"\)/);
assert.match(folderModule, /midimaster:locale-changed[\s\S]*?onChange\(\)/);
assert.match(html, /<dialog id="translations-quickstart"/);
assert.match(html, /id="translations-folder-toolbar"/);
assert.match(autosaveModule, /function schedule\(\)/);
assert.match(autosaveModule, /async function flush\(\)/);
assert.match(autosaveModule, /if \(!getProfileName\(\)\) return true/);
assert.match(editor, /!editorProfileName && autosave\.hasPendingChanges\(\)/);
assert.match(editor, /const commit = \(\) => \{[\s\S]*?scheduleAutoSave\(\);/);
assert.match(editor, /forceReload && editorProfileName === profile\.name/);
assert.match(editor, /currentTranslations\.length > storedTranslations\.length/);
assert.match(editor, /forceMidiEditorReload/);
assert.match(editor, /window\.__wolfmidiFlushMidiEditorAutosave = autosave\.flush/);
assert.match(profileLoading, /__wolfmidiFlushMidiEditorAutosave/);
assert.match(profileLoading, /wolfmidi:profile-loaded/);
assert.match(profileLoading, /forceMidiEditorReload: options\.forceMidiEditorReload === true/);
assert.match(importExport, /flushMidiEditorAutosave/);
assert.match(importExport, /forceMidiEditorReload: true/);
assert.match(importExport, /enqueueProfileSave\(\(\) => invoke\("save_profile"/);
assert.match(editor, /addEventListener\("wolfmidi:profile-loaded"/);
assert.doesNotMatch(workspace, /wolfmidi:profile-loaded/, "the removed combined overview must not keep an extra profile observer");

// The quick builder now presents only the controls relevant to the selected
// condition, exposes Learn at the start of the input-signal step, and has no
// generated left/right pair button.
assert.doesNotMatch(html, /id="translations-quick-pair"/);
assert.doesNotMatch(quickBuilder, /translations-quick-pair|createLeftRightValuePair/);
const learnAt = html.indexOf('id="translations-quick-learn"');
const inputStepAt = html.indexOf('class="translations-quick-step translations-input-signal-step"');
const conditionAt = html.indexOf('id="translations-quick-condition"');
assert.ok(inputStepAt >= 0 && learnAt > inputStepAt && learnAt < conditionAt, "MIDI Learn must be inside the first Input Signal step");
assert.match(html, /id="translations-quick-range-min-label" class="hidden"/);
assert.match(html, /id="translations-quick-range-max-label" class="hidden"/);
assert.match(styles, /\.translations-quick-fields > label\.hidden[\s\S]*?display: none !important/);
assert.match(styles, /\.translations-quick-action-fields\.hidden[\s\S]*?display: none !important/);

// The broken All Bindings view is deliberately removed; the original Device
// Bindings editor is the only startup/default view and no combined-list CSS or
// profile-refresh observer remains.
assert.doesNotMatch(html, /bindings-view-all|bindings-unified-overview|bindings-unified-list/);
assert.doesNotMatch(bindingsCss, /data-bindings-view="all"|bindings-unified|bindings-overview/);
assert.match(workspace, /applyView\("hardware"\)/);
assert.match(workspace, /VALID_VIEWS = new Set\(\["hardware", "actions", "processing"\]\)/);

// A live activity pulse is driven from each actual midi_event event and is
// attached to the rule-number badge, without changing value-match behavior.
assert.match(backendEvents, /wolfmidi:midi-event-received/);
assert.match(editor, /const liveInputBadges = initializeLiveInputBadges\(/);
assert.match(editor, /liveInputBadges\.syncBadge\(orderNumber/);
assert.doesNotMatch(editor, /liveInputActivityUntil|setInputActivityBadgeState/, "the editor must not reach into the badge module's private state");
assert.match(badgeModule, /return \{ syncBadge \}/);
assert.match(editor, /dataset\.inputActivityBadge = "true"/);
assert.match(badgeModule, /matchingMidiRuleIndexes\(rules, event\?\.detail\)/);
assert.match(badgeModule, /activityDurationMs = 520/);
assert.match(activityModule, /export function midiInputMatchesEvent/);
assert.match(activityModule, /export function matchingMidiRuleIndexes/);
assert.match(styles, /\.translation-rule-order-number\.is-receiving/);
assert.match(editor, /initializeTranslationExamples\(/);
assert.match(editor, /initializeMidiOutputTester\(/);
assert.match(html, /id="translations-midi-output-test"/);
assert.match(outputTestModule, /invoke\("test_midi_output"/);
assert.match(outputTestModule, /windowRef\.confirm/);
assert.match(outputTestModule, /list_midi_output_devices/);
assert.ok(html.includes('<label><span data-i18n="translations.outputTest.messageType">Message type</span>'), "the MIDI output tester message-type label must be localized");
assert.match(examplesModule, /translations-add-empty/);
assert.match(examplesModule, /validate_embedded_script/);
assert.ok(editor.split(/\r?\n/).length <= 680, `editor.js must stay under its reserved 680-line budget (actual: ${editor.split(/\r?\n/).length})`);

// Repeated Down events inject another primary-key DOWN without key-up while ALT remains held.
assert.match(keyActions, /KeyStrokeType::Down[\s\S]*?repeat_translation_key_primaries\(keys\)/);
assert.match(keyInput, /filter\(\|vk\| !hotkey_vk_is_modifier\(\*vk\)\)/);
const repeatFunction = keyInput.match(/pub\(crate\) fn repeat_translation_key_primaries[\s\S]*?(?=\n#\[cfg\(not\(target_os = "windows"\)\)\])/ )?.[0] ?? "";
assert.ok(repeatFunction, "ALT+TAB repeated key-down helper must exist");
assert.doesNotMatch(repeatFunction, /KEYEVENTF_KEYUP|key_up/, "ALT+TAB repeat must not release the primary key");
// Desktop E2E must verify the persisted profile, not a transient status label
// that can be replaced by an autosave or profile refresh between polls.
assert.match(e2eEditors, /profile\?\.translations\?\.find\(t => t\.id === generatedRuleId\)/);
assert.match(e2eEditors, /last editor status: \$\{lastEditorStatus\}/);
assert.match(editor, /async function saveNow\(\)[\s\S]*?autosave\.flush\(\)[\s\S]*?saveTranslations\(\{ automatic: false \}\)/);
assert.doesNotMatch(e2eEditors, /Saved 1 translations,/);

assert.match(invariants, /MIDI profile persistence and autosave/);
assert.match(invariants, /subsequent matching discrete event/);
assert.match(build, /check:midi-editor-robustness/);
console.log("MIDI editor robustness passed: full-profile merge saves, autosave/load ordering, conditional quick fields, live MIDI indicators, and repeated ALT+TAB.");


// Exercise the real MIDIMaster persistence controller against an active
// profile containing WolfMIDI data. A normal binding save must retain every
// translation field, not just pass static source checks.
const fullProfile = {
  name: "Default",
  bindings: [{ id: "old-binding", name: "Old binding" }],
  translations: [{ id: "keep-action", name: "Keep me", input: { message_type: "ControlChange" }, action: { type: "keyChord", keys: ["SPACE"] } }],
  translation_folders: [{ id: "preserve-disabled-folder", name: "Disabled group", enabled: false, translation_ids: ["keep-action"] }],
  midi_modifiers: [{ id: "keep-modifier", name: "Keep modifier" }],
  midi_input_mutes: [{ id: "keep-mute", name: "Keep mute" }],
  osd_settings: { enabled: true },
  plugin_settings: { existing: { enabled: true } },
  midi_device_preference: { routes: [] },
  midi_device_preference_set: true,
  custom_future_field: { keep: true },
};
let persistedProfile = null;
const commands = [];
const persistenceController = createPersistence({
  buildPersistedOsdSettings: (value) => ({ ...value, persisted: true }),
  currentProfileSelection: () => "Default",
  getActiveProfileMidiPreference: () => ({ routes: [] }),
  getActiveProfileName: () => "Default",
  getBindings: () => [{ id: "new-binding", name: "New MIDIMaster binding" }],
  getOsdSettings: () => ({ enabled: false }),
  getPluginHost: () => null,
  getProfilePluginSettings: () => ({ existing: { enabled: false } }),
  invoke: async (command, args) => {
    commands.push(command);
    if (command === "get_active_profile") return structuredClone(fullProfile);
    if (command === "save_profile") persistedProfile = structuredClone(args.profile);
    return undefined;
  },
  saveState: {},
  setProfileSelection() {},
  setActiveProfileName() {},
  setBindings() {},
  setProfilePluginSettings() {},
});
await persistenceController.persistCurrentProfile();
assert.ok(persistedProfile, "MIDIMaster persistence must save the full profile");
assert.deepEqual(persistedProfile.bindings, [{ id: "new-binding", name: "New MIDIMaster binding" }]);
assert.deepEqual(persistedProfile.translations, fullProfile.translations);
assert.deepEqual(persistedProfile.midi_modifiers, fullProfile.midi_modifiers);
assert.deepEqual(persistedProfile.midi_input_mutes, fullProfile.midi_input_mutes);
assert.deepEqual(persistedProfile.translation_folders, fullProfile.translation_folders,
  "ordinary MIDIMaster settings saves must preserve folder activation state");
assert.deepEqual(persistedProfile.custom_future_field, { keep: true }, "unknown future profile fields must survive a settings save");
assert.ok(commands.includes("get_active_profile"));
console.log("MIDIMaster full-profile merge regression passed: binding saves preserve MIDI actions, modifiers, mutes, and future profile fields.");


// Exercise the real MIDI editor persistence adapter and autosave scheduler.
let translationProfile = null;
let savedRevision = 0;
const midiRule = {
  id: "new-action",
  name: "CC 48 low values",
  input: { message_type: "ControlChange", channel: null, controller: 48 },
  action: { type: "keyChord", keys: ["LEFT"] },
  value_match: { mode: "oneOf", values: [0, 1] },
  input_min: 0,
  input_max: 127,
  output_min: 0,
  output_max: 1,
  deadzone: 0,
  cooldown_ms: 0,
};
const saveResult = await saveTranslationsToProfile({
  invoke: async (command, args) => {
    if (command === "get_active_profile") return structuredClone(fullProfile);
    if (command === "save_profile") translationProfile = structuredClone(args.profile);
    return undefined;
  },
  profileName: "Default",
  translationsText: JSON.stringify([midiRule]),
  modifiersText: "[]",
  inputMutes: [],
  translationFolders: [{ id: "studio-folder", name: "Studio", enabled: false, translation_ids: ["new-action"] }],
  targetRevision: 7,
  markSaved: (revision) => { savedRevision = revision; },
  report() {},
});
assert.equal(saveResult, true);
assert.equal(savedRevision, 7);
assert.deepEqual(translationProfile.translations, [midiRule]);
assert.deepEqual(translationProfile.translation_folders, [{ id: "studio-folder", name: "Studio", enabled: false, translation_ids: ["new-action"] }]);
assert.deepEqual(translationProfile.bindings, fullProfile.bindings);
assert.deepEqual(translationProfile.custom_future_field, fullProfile.custom_future_field);

let fakeTimer = null;
const autosaveRuns = [];
let autosave;
autosave = createEditorAutosave({
  windowRef: {
    setTimeout(callback) { fakeTimer = callback; return 1; },
    clearTimeout() { fakeTimer = null; },
  },
  getProfileName: () => "Default",
  save: async ({ targetRevision }) => {
    autosaveRuns.push(targetRevision);
    autosave.markSaved(targetRevision);
    return true;
  },
  report() {},
});
autosave.schedule();
autosave.schedule();
assert.equal(await autosave.flush(), true);
assert.deepEqual(autosaveRuns, [2], "debounced edits must coalesce into one save of the latest revision");
assert.equal(autosave.hasPendingChanges(), false);
assert.equal(fakeTimer, null);
console.log("MIDI autosave runtime regression passed: validation, full-profile merge, revision acknowledgement, and debounce coalescing.");


let delayedProfileName = null;
let delayedSaveCount = 0;
let delayedAutosave;
delayedAutosave = createEditorAutosave({
  windowRef: { setTimeout() { return 1; }, clearTimeout() {} },
  getProfileName: () => delayedProfileName,
  save: async ({ targetRevision }) => { delayedSaveCount += 1; delayedAutosave.markSaved(targetRevision); return true; },
  report() {},
});
delayedAutosave.schedule();
assert.equal(await delayedAutosave.flush(), true, "early edits must not block initial profile activation");
delayedProfileName = "Default";
assert.equal(await delayedAutosave.flush(), true, "pending early edits must flush once a profile is known");
assert.equal(delayedSaveCount, 1);
console.log("Startup editor race regression passed: pre-profile edits survive until the profile-loaded event.");


// Exercise the extracted example-action module with a small DOM-button stub so
// its event wiring is covered, not just its import and architecture budget.
const exampleIds = [
  "translations-add-empty", "translations-add-example", "translations-add-mouse",
  "translations-add-mouse-position", "translations-add-script", "translations-add-embedded-script",
  "translations-test-script", "translations-run-script-test", "translations-add-midi",
  "translations-add-program", "translations-add-sysex", "translations-add-osc",
  "translations-add-app", "translations-add-keyhold", "translation-sim-value",
  "translation-sim-previous", "translation-sim-raw", "translation-sim-channel",
  "translation-sim-controller", "translation-sim-device",
];
const exampleElements = new Map(exampleIds.map((id) => [id, {
  id, value: "", disabled: false,
  listeners: {},
  addEventListener(type, callback) { this.listeners[type] = callback; },
}]));
const exampleDocument = { getElementById: (id) => exampleElements.get(id) || null };
const addedExamples = [];
let editorStatus = "";
initializeTranslationExamples({
  invoke: async () => "Script syntax valid",
  report: (message) => { editorStatus = message; },
  appendExample: (example, message) => { addedExamples.push(example); editorStatus = message; },
  parseCurrentTranslations: () => [{ id: "script-rule", name: "Script", action: { type: "script", source: "" } }],
  selectedSelect: { value: "0" },
  documentRef: exampleDocument,
});
exampleElements.get("translations-add-empty").listeners.click();
assert.equal(addedExamples[0]?.name, "New translation", "the extracted New Action button remains wired");
exampleElements.get("translations-add-keyhold").listeners.click();
assert.equal(addedExamples[1]?.action?.type, "keyHold", "the extracted held-key example remains wired");
await exampleElements.get("translations-test-script").listeners.click();
assert.match(editorStatus, /syntax is valid/, "the extracted embedded-script validation action remains wired");
console.log("Extracted editor examples runtime regression passed: button wiring and script validation remain functional.");


// Exercise the extracted live badge listener: a matching raw MIDI event should
// immediately light the corresponding rule badge and schedule its short pulse.
let receiveMidiEvent = null;
let scheduledExpiry = null;
const badgeState = { classes: new Map(), attributes: {}, title: "" };
const badgeElement = {
  classList: { toggle: (name, enabled) => badgeState.classes.set(name, enabled) },
  setAttribute: (name, value) => { badgeState.attributes[name] = value; },
};
const badgeRule = { id: "live-cc-48", input: { device_id: "midi-device-a", channel: 2, controller: 48, message_type: "ControlChange" } };
initializeLiveInputBadges({
  windowRef: {
    addEventListener: (name, callback) => { if (name === "wolfmidi:midi-event-received") receiveMidiEvent = callback; },
    setTimeout: (callback, delay) => { scheduledExpiry = { callback, delay }; return 1; },
    clearTimeout() {},
  },
  visualList: { querySelector: (selector) => selector.includes("data-rule-index=\"0\"") ? badgeElement : null },
  getRules: () => [badgeRule],
});
receiveMidiEvent({ detail: { device_id: "midi-device-a", channel: 2, controller: 48, msg_type: "ControlChange", value: 1 } });
assert.equal(badgeState.classes.get("is-receiving"), true, "matching MIDI input should light the extracted badge");
assert.equal(badgeState.attributes["aria-label"], "MIDI input receiving");
assert.ok(scheduledExpiry?.delay >= 520, "live indicator must schedule its short fade interval");
console.log("Extracted live MIDI badge runtime regression passed: matching events light the rule badge and schedule expiry.");


// Exercise the live-indicator module's public interface, including a card
// re-render while a pulse is still active and automatic badge expiry.
const fakeBadges = new Map();
const fakeTimers = new Map();
const eventListeners = new Map();
let timerId = 0;
const fakeWindow = {
  addEventListener(type, callback) { eventListeners.set(type, callback); },
  setTimeout(callback, delay) { const id = ++timerId; fakeTimers.set(id, { callback, delay }); return id; },
  clearTimeout(id) { fakeTimers.delete(id); },
};
const makeBadge = () => {
  const classes = new Set();
  return {
    classes,
    title: "",
    ariaLabel: "",
    classList: {
      toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
    },
    setAttribute(name, value) { if (name === "aria-label") this.ariaLabel = value; },
  };
};
const signalRules = [{ id: "cc48-rule", input: { message_type: "ControlChange", device_id: "midi-1", channel: 0, controller: 48 } }];
const originalNow = Date.now;
let currentTime = 10_000;
Date.now = () => currentTime;
try {
  const originalBadge = makeBadge();
  fakeBadges.set(0, originalBadge);
  const liveBadgeController = initializeLiveInputBadges({
    windowRef: fakeWindow,
    visualList: {
      querySelector(selector) {
        const match = selector.match(/data-rule-index=[\"'](\d+)[\"']/);
        return match ? fakeBadges.get(Number(match[1])) || null : null;
      },
    },
    getRules: () => signalRules,
  });
  const receive = eventListeners.get("wolfmidi:midi-event-received");
  assert.equal(typeof receive, "function", "the badge controller subscribes to actual MIDI events");
  receive({ detail: { msg_type: "ControlChange", device_id: "midi-1", channel: 0, controller: 48, value: 64 } });
  assert.ok(originalBadge.classes.has("is-receiving"), "matching incoming MIDI lights the badge");
  assert.equal(originalBadge.ariaLabel, "MIDI input receiving");

  const rerenderedBadge = makeBadge();
  assert.equal(liveBadgeController.syncBadge(rerenderedBadge, "cc48-rule"), true, "rerender restores an active pulse from private state");
  assert.ok(rerenderedBadge.classes.has("is-receiving"));

  receive({ detail: { msg_type: "ControlChange", device_id: "midi-2", channel: 0, controller: 48, value: 64 } });
  assert.ok(rerenderedBadge.classes.has("is-receiving"), "unmatched device events do not extinguish a matching signal pulse");

  currentTime += 600;
  const expiry = [...fakeTimers.values()][0];
  assert.ok(expiry, "the pulse schedules an expiry timer");
  expiry.callback();
  assert.equal(liveBadgeController.syncBadge(rerenderedBadge, "cc48-rule"), false, "expired signals render as waiting");
  assert.ok(!rerenderedBadge.classes.has("is-receiving"));
} finally {
  Date.now = originalNow;
}
console.log("Live MIDI indicator runtime regression passed: matching events, rerender persistence, and pulse expiry.");

// Exercise the real MIDI output tester with a lightweight DOM harness. Device
// discovery is mocked, while the actual control flow and Tauri command payload
// are verified without sending any MIDI from CI.
const outputTestElements = new Map();
const makeOutputTestElement = (value = "") => {
  const listeners = new Map();
  const element = {
    value,
    disabled: false,
    textContent: "",
    children: [],
    classes: new Set(),
    listeners,
    classList: {
      toggle(name, enabled) {
        if (enabled) element.classes.add(name);
        else element.classes.delete(name);
      },
    },
    addEventListener(type, callback) { listeners.set(type, callback); },
    replaceChildren(...children) { element.children = [...children]; },
    append(child) { element.children.push(child); },
  };
  return element;
};
const outputTestIds = [
  "translations-output-test-device", "translations-output-test-type",
  "translations-output-test-send", "translations-output-test-status",
  "translations-output-test-refresh", "translations-output-test-channel-field",
  "translations-output-test-data1-field", "translations-output-test-data2-field",
  "translations-output-test-duration-field", "translations-output-test-sysex-field",
  "translations-output-test-data1-label", "translations-output-test-data2-label",
  "translations-output-test-channel", "translations-output-test-data1",
  "translations-output-test-data2", "translations-output-test-duration",
  "translations-output-test-sysex",
];
for (const id of outputTestIds) outputTestElements.set(id, makeOutputTestElement());
outputTestElements.get("translations-output-test-device").value = "";
outputTestElements.get("translations-output-test-type").value = "controlChange";
outputTestElements.get("translations-output-test-channel").value = "0";
outputTestElements.get("translations-output-test-data1").value = "1";
outputTestElements.get("translations-output-test-data2").value = "64";
outputTestElements.get("translations-output-test-duration").value = "180";
outputTestElements.get("translations-output-test-sysex").value = "F0 7D 01 F7";
const outputTestDocument = {
  getElementById: (id) => outputTestElements.get(id) || null,
  createElement: () => makeOutputTestElement(),
};
let outputTestConfirm = false;
let outputTestConfirmCalls = 0;
const outputTestCalls = [];
initializeMidiOutputTester({
  documentRef: outputTestDocument,
  windowRef: {
    confirm() { outputTestConfirmCalls += 1; return outputTestConfirm; },
  },
  invoke: async (command, args) => {
    if (command === "list_midi_output_devices") return [{ id: "midi:0", name: "Loopback Out" }];
    if (command === "test_midi_output") {
      outputTestCalls.push({ command, args });
      return "Test message accepted.";
    }
    throw new Error("Unexpected output tester command: " + command);
  },
});
await Promise.resolve();
await Promise.resolve();
const outputDeviceSelect = outputTestElements.get("translations-output-test-device");
const outputTypeSelect = outputTestElements.get("translations-output-test-type");
const outputSendButton = outputTestElements.get("translations-output-test-send");
assert.equal(outputDeviceSelect.children.length, 2, "output tester loads and presents discovered MIDI outputs");
assert.equal(outputSendButton.disabled, true, "output test stays disabled until the user chooses a port");
outputDeviceSelect.value = "midi:0";
outputDeviceSelect.listeners.get("change")();
assert.equal(outputSendButton.disabled, false, "choosing a real port enables test sending");

outputTypeSelect.value = "pitchBend";
outputTypeSelect.listeners.get("change")();
assert.equal(outputTestElements.get("translations-output-test-data2").max, "16383");
outputTestElements.get("translations-output-test-data2").value = "8192";
outputTypeSelect.value = "note";
outputTypeSelect.listeners.get("change")();
assert.equal(outputTestElements.get("translations-output-test-duration-field").classes.has("hidden"), false,
  "note duration is only shown for note tests");
assert.equal(outputTestElements.get("translations-output-test-data2").min, "1",
  "note velocity is clamped to the valid nonzero MIDI range");
assert.equal(outputTestElements.get("translations-output-test-data2").value, "127",
  "switching from Pitch Bend clamps its 14-bit value to a valid note velocity");
outputTestElements.get("translations-output-test-data2").value = "100";
outputSendButton.listeners.get("click")();
await Promise.resolve();
await Promise.resolve();
assert.equal(outputTestCalls.length, 1, "note test invokes the guarded backend command once");
assert.equal(outputTestCalls[0].args.request.messageType, "note");
assert.equal(outputTestCalls[0].args.request.durationMs, 180);

outputTypeSelect.value = "systemExclusive";
outputTypeSelect.listeners.get("change")();
outputSendButton.listeners.get("click")();
await Promise.resolve();
await Promise.resolve();
assert.equal(outputTestConfirmCalls, 1, "SysEx requires a confirmation prompt");
assert.equal(outputTestCalls.length, 1, "cancelled SysEx does not send anything");
outputTestConfirm = true;
outputSendButton.listeners.get("click")();
await Promise.resolve();
await Promise.resolve();
assert.equal(outputTestConfirmCalls, 2);
assert.equal(outputTestCalls.length, 2, "confirmed SysEx reaches the backend");
assert.equal(outputTestCalls[1].args.request.messageType, "systemExclusive");
console.log("Live MIDI output tester regression passed: discovery, disabled-until-selected, note parameters, and confirmed SysEx send.");

