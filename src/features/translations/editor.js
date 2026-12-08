import { ACTION_TYPES, getActionEditorFields, createEditorFieldFactory } from "./editor-fields.js";
import { initializeQuickBuilder, QUICK_ACTION_LABELS } from "./quick-builder.js";
import { getTranslationPreview, validateTranslationForEditor, getRuleSummary } from "./rule-presentation.js";
import { createEditorAutosave } from "./editor_autosave.js";
import { saveTranslationsToProfile } from "./profile_persistence.js";
import { initializeLiveInputBadges } from "./live_input_badges.js";
import { initializeTranslationExamples } from "./editor_examples.js";
import { initializeMidiOutputTester } from "./output_test.js";
import { createTranslationFolders } from "./translation_folders.js";
import { createTranslationRuleModal } from "./translation_rule_modal.js";
import { createTranslationInputMutes } from "./input_mutes.js";

const invoke = window.__TAURI__?.core?.invoke;
const textarea = document.getElementById("translations-json");
const modifiersTextarea = document.getElementById("midi-modifiers-json");
const modifierExampleButton = document.getElementById("modifiers-add-example");
const status = document.getElementById("translations-status");
const loadButton = document.getElementById("translations-load");
const saveButton = document.getElementById("translations-save");
const learnButton = document.getElementById("translations-learn");
const selectedSelect = document.getElementById("translations-selected");
const visualList = document.getElementById("translations-visual-list");
const quickstartDetails = document.getElementById("translations-quickstart");
const quickCloseButton = document.getElementById("translations-quick-close");
const openBuilderButton = document.getElementById("translations-builder-open");
const modifierVisualList = document.getElementById("midi-modifiers-visual-list");
const modifierStatus = document.getElementById("modifiers-status");
let activeEditRuleId = null;
let modalEditSession = null;
const ruleEditModalControllers = new Set();
let editorProfileName = null;
let liveInputRules = [];
const liveInputBadges = initializeLiveInputBadges({ windowRef: window, visualList, getRules: () => liveInputRules });

function report(message, error = false) {
  if (!status) return;
  status.textContent = message;
  status.dataset.state = error ? "error" : "success";
}

const autosave = createEditorAutosave({
  windowRef: window,
  getProfileName: () => editorProfileName,
  save: (options) => saveTranslations(options),
  report,
});
const scheduleAutoSave = autosave.schedule;

const inputMutes = createTranslationInputMutes({
  documentRef: document,
  scheduleAutoSave,
  report,
});

const folderManager = createTranslationFolders({
  documentRef: document,
  windowRef: window,
  scheduleAutoSave,
  report,
  onChange: () => renderVisualEditor(),
});

if (typeof window !== "undefined") {
  window.__wolfmidiFlushMidiEditorAutosave = autosave.flush;
}

const makeEditorField = createEditorFieldFactory({ invoke, report });

initializeQuickBuilder({
  invoke,
  report,
  makeEditorField,
  onRuleAdded(rule) {
    const translations = parseCurrentTranslations();
    translations.push(rule);
    textarea.value = JSON.stringify(translations, null, 2);
    refreshTranslationSelector();
    if (selectedSelect) selectedSelect.value = String(translations.length - 1);
    renderVisualEditor();
    scheduleAutoSave();
    report(`Added “${rule.name}”. Saving automatically…`);
    if (quickstartDetails?.open) quickstartDetails.close();
    const card = visualList?.querySelector(`[data-rule-index="${translations.length - 1}"]`);
    card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
});

async function loadProfile({ forceReload = false } = {}) {
  if (typeof invoke !== "function") return report("Tauri API is unavailable.", true);
  if (modalEditSession) {
    const activeProfile = await invoke("get_active_profile").catch(() => null);
    if (activeProfile?.name === editorProfileName) {
      report("Finish the open MIDI action edit with Save or Cancel before reloading this profile.", true);
      return false;
    }
    discardModalEdit(modalEditSession.ruleId, { render: false });
  }
  // An explicit reload must not discard an edit that has not reached disk yet.
  if (editorProfileName && autosave.hasPendingChanges()) {
    const saved = await autosave.flush();
    if (!saved) return report("Reload cancelled: MIDI changes could not be autosaved. Your current editor contents were kept.", true);
  }
  try {
    let profile = await invoke("get_active_profile");
    if (!profile) {
      report("Waiting for the active profile to finish loading…");
      return false;
    }
    // If the user managed to edit before startup finished activating its
    // profile, attach those edits to the newly confirmed active profile and
    // persist them before rendering the backend snapshot over the editor.
    if (!editorProfileName && autosave.hasPendingChanges()) {
      editorProfileName = profile.name;
      const saved = await autosave.flush();
      if (!saved) return report("Initial MIDI autosave failed. Your editor contents were kept; retry Save now.", true);
      profile = await invoke("get_active_profile") || profile;
    }
    if (editorProfileName && editorProfileName !== profile.name && autosave.hasPendingChanges()) {
      report("Profile changed while MIDI edits were pending. Reload was cancelled to protect those edits.", true);
      return false;
    }
    // A profile may have been overwritten by an older partial-save path. If
    // this is the same profile and the backend unexpectedly returns fewer
    // actions than the already-loaded editor, never replace the in-memory
    // copy with an empty/older snapshot. Re-save the known-good current data.
    if (!forceReload && editorProfileName === profile.name && !autosave.hasPendingChanges()) {
      try {
        const currentTranslations = parseCurrentTranslations();
        const storedTranslations = Array.isArray(profile.translations) ? profile.translations : [];
        if (currentTranslations.length > storedTranslations.length) {
          scheduleAutoSave();
          report(`Reload stopped: the saved profile contains ${storedTranslations.length} MIDI actions, but this editor still has ${currentTranslations.length}. Your current actions were kept and are being saved again.`, true);
          return false;
        }
      } catch {
        // Invalid editor data is handled by the normal validation path below.
      }
    }
    document.querySelectorAll("#translations-page dialog[open]").forEach(dialog => dialog.close());
    activeEditRuleId = null;
    editorProfileName = profile.name;
    textarea.value = JSON.stringify(profile.translations ?? [], null, 2);
    folderManager.load(profile.translation_folders, profile.translations || []);
    if (modifiersTextarea) modifiersTextarea.value = JSON.stringify(profile.midi_modifiers ?? [], null, 2);
    inputMutes.load(profile.midi_input_mutes);
    autosave.reset();
    refreshTranslationSelector();
    folderManager.render();
    renderVisualEditor();
    renderModifierEditor();
    report(`Loaded ${profile.translations?.length ?? 0} MIDI actions and ${inputMutes.getAll().length} input filters from ${profile.name}.`);
    if (modifierStatus) modifierStatus.textContent = `Loaded ${profile.midi_modifiers?.length ?? 0} modifiers from ${profile.name}.`;
    return true;
  } catch (error) {
    report(`Load failed: ${error}`, true);
    return false;
  }
}

async function saveTranslations({ automatic = false, targetRevision = autosave.getRevision() } = {}) {
  return saveTranslationsToProfile({
    invoke,
    profileName: editorProfileName,
    translationsText: textarea.value,
    modifiersText: modifiersTextarea?.value,
    inputMutes: inputMutes.getAll(),
    translationFolders: folderManager.getFolders(),
    automatic,
    targetRevision,
    markSaved: autosave.markSaved,
    report,
    modifierStatus,
  });
}

async function appendExample(example, message, { deferSave = false } = {}) {
  try {
    if (deferSave) {
      const flushed = await autosave.flush();
      if (!flushed) throw new Error("Pending MIDI changes could not be saved first.");
      if (modalEditSession) throw new Error("Finish the current MIDI action edit before creating another.");
    }
    const current = JSON.parse(textarea.value || "[]");
    if (!Array.isArray(current)) throw new Error("Root must be an array");
    current.push(example);
    const ruleId = String(example.id || "");
    textarea.value = JSON.stringify(current, null, 2);
    refreshTranslationSelector();
    if (selectedSelect) selectedSelect.value = String(current.length - 1);
    activeEditRuleId = ruleId;
    if (deferSave) modalEditSession = { ruleId, snapshot: null, isNew: true };
    renderVisualEditor();
    if (!deferSave) scheduleAutoSave();
    report(deferSave
      ? `${message} This new action is not saved until you click Save.`
      : message);
  } catch (error) { report(`Cannot insert example: ${error.message}`, true); }
}

initializeTranslationExamples({
  invoke, report, appendExample, parseCurrentTranslations, selectedSelect, documentRef: document,
});

initializeMidiOutputTester({ invoke, windowRef: window, documentRef: document });

function syncBuilderDisclosureState() {
  openBuilderButton?.setAttribute("aria-expanded", String(Boolean(quickstartDetails?.open)));
}
function openQuickBuilder() {
  if (!quickstartDetails) return;
  if (!quickstartDetails.open) quickstartDetails.showModal();
  syncBuilderDisclosureState();
  window.requestAnimationFrame(() => {
    document.getElementById("translations-quick-learn")?.focus({ preventScroll: true });
  });
}
quickstartDetails?.addEventListener("close", syncBuilderDisclosureState);
quickCloseButton?.addEventListener("click", () => quickstartDetails?.close());
syncBuilderDisclosureState();
openBuilderButton?.addEventListener("click", openQuickBuilder);

loadButton?.addEventListener("click", () => { void loadProfile(); });
async function saveNow() {
  // Always join an in-flight autosave first, even if it has just acknowledged
  // its revision but has not quite settled. This prevents a second save from
  // racing the autosave's completion/status update.
  const hadPendingChanges = autosave.hasPendingChanges();
  const flushed = await autosave.flush();
  if (!flushed || hadPendingChanges) return;
  await saveTranslations({ automatic: false });
}

saveButton?.addEventListener("click", () => { void saveNow(); });
function parseCurrentTranslations() {
  const value = JSON.parse(textarea.value || "[]");
  if (!Array.isArray(value)) throw new Error("The root value must be an array.");
  return value;
}

function discardModalEdit(ruleId = modalEditSession?.ruleId, { render = true } = {}) {
  const session = modalEditSession;
  if (!session || session.ruleId !== ruleId) return false;
  const translations = parseCurrentTranslations();
  const index = translations.findIndex(item => String(item?.id || "") === session.ruleId);
  if (session.isNew) {
    if (index >= 0) translations.splice(index, 1);
    folderManager.removeRule(session.ruleId);
  } else if (index >= 0) {
    translations[index] = structuredClone(session.snapshot);
  } else if (session.snapshot) {
    translations.push(structuredClone(session.snapshot));
  }
  textarea.value = JSON.stringify(translations, null, 2);
  modalEditSession = null;
  refreshTranslationSelector();
  if (render) renderVisualEditor();
  report(session.isNew ? "New MIDI action discarded." : "MIDI action changes discarded.");
  return true;
}

function refreshTranslationSelector() {
  if (!selectedSelect) return;
  let translations;
  try { translations = parseCurrentTranslations(); }
  catch { selectedSelect.innerHTML = '<option value="">Fix JSON before selecting a rule</option>'; return; }
  const previous = selectedSelect.value;
  selectedSelect.replaceChildren();
  if (!translations.length) {
    const option = document.createElement("option");
    option.value = ""; option.textContent = "No translations yet";
    selectedSelect.append(option); return;
  }
  translations.forEach((translation, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${index + 1}. ${translation.name || translation.id || "Untitled translation"}`;
    selectedSelect.append(option);
  });
  selectedSelect.value = previous && Number(previous) < translations.length ? previous : "0";
}

async function learnMidiInput(indexOverride = null, triggerButton = learnButton) {
  if (typeof invoke !== "function") return report("Tauri API is unavailable.", true);
  let index = Number(indexOverride == null ? selectedSelect?.value : indexOverride);
  if (!Number.isInteger(index) || index < 0) return report("Select a translation first.", true);
  let translations;
  try { translations = parseCurrentTranslations(); }
  catch (error) { return report(`Fix JSON before learning: ${error.message}`, true); }
  if (!translations[index]) return report("Selected translation no longer exists. Refresh the selection.", true);

  let sessionId;
  const buttons = [...new Set([learnButton, triggerButton].filter(Boolean))];
  const previousDisabledStates = buttons.map(button => button.disabled);
  try {
    buttons.forEach(button => { button.disabled = true; });
    sessionId = await invoke("start_midi_learn");
    report("Move a MIDI control now. Waiting up to 15 seconds…");
    const started = Date.now();
    while (Date.now() - started < 15000) {
      await new Promise(resolve => window.setTimeout(resolve, 100));
      const learned = await invoke("consume_learned_control", { sessionId });
      if (learned) {
        translations[index].input = {
          device_id: learned.device_id,
          channel: learned.channel,
          controller: learned.controller,
          message_type: learned.msg_type
        };
        textarea.value = JSON.stringify(translations, null, 2);
        refreshTranslationSelector();
        if (selectedSelect) selectedSelect.value = String(index);
        renderVisualEditor();
        const editingInModal = modalEditSession?.ruleId === String(translations[index]?.id || "");
        if (!editingInModal) scheduleAutoSave();
        report(editingInModal
          ? `Learned ${learned.device_id} · channel ${learned.channel + 1} · ${learned.msg_type} · controller/note ${learned.controller}. Click Save to apply this input.`
          : `Learned ${learned.device_id} · channel ${learned.channel + 1} · ${learned.msg_type} · controller/note ${learned.controller}. Saving automatically…`);
        return;
      }
    }
    await invoke("cancel_midi_learn", { sessionId });
    report("MIDI learn timed out. Try again when your device is connected.", true);
  } catch (error) {
    if (sessionId !== undefined) {
      try { await invoke("cancel_midi_learn", { sessionId }); } catch { /* best effort */ }
    }
    report(`MIDI learn failed: ${error}`, true);
  } finally {
    buttons.forEach((button, buttonIndex) => {
      button.disabled = previousDisabledStates[buttonIndex];
    });
  }
}

learnButton?.addEventListener("click", learnMidiInput);
textarea?.addEventListener("input", () => {
  refreshTranslationSelector();
  try { liveInputRules = parseCurrentTranslations(); } catch { liveInputRules = []; }
  scheduleAutoSave();
});

function renderVisualEditor() {
  if (!visualList) return;
  for (const modal of ruleEditModalControllers) modal.destroy();
  ruleEditModalControllers.clear();
  let translations;
  try { translations = parseCurrentTranslations(); }
  catch { liveInputRules = []; visualList.textContent = "The JSON contains an error. Fix it in the advanced editor to continue."; return; }
  liveInputRules = translations;
  visualList.replaceChildren();
  if (!translations.length) {
    const empty = document.createElement("div");
    empty.className = "translations-empty-state";
    const title = document.createElement("strong"); title.textContent = "No MIDI actions yet";
    const text = document.createElement("p"); text.textContent = "Add your first action to turn a controller value into a shortcut, mouse action, macro, script or MIDI/OSC output.";
    const add = document.createElement("button"); add.type = "button"; add.className = "binding-add-button"; add.textContent = "＋ Create your first action";
    add.addEventListener("click", openQuickBuilder);
    empty.append(title, text, add); visualList.append(empty); return;
  }
  const query = String(document.getElementById("translations-filter")?.value || "").trim().toLowerCase();
  const enabledFilter = document.getElementById("translations-enabled-filter")?.value || "all";
  const visibleRules = translations.map((rule, index) => ({ rule, index })).filter(({ rule }) => {
    const haystack = [rule.name, rule.id, rule.input?.device_id, rule.input?.message_type, rule.action?.type, rule.scope?.executable].join(" ").toLowerCase();
    return (!query || haystack.includes(query)) && (enabledFilter === "all" || (enabledFilter === "enabled" ? rule.enabled !== false : rule.enabled === false));
  });
  if (!visibleRules.length) { visualList.textContent = "No rules match the current search/filter."; return; }

  const commit = () => {
    textarea.value = JSON.stringify(translations, null, 2); refreshTranslationSelector();
    if (modalEditSession) report("Unsaved MIDI action edits. Use Save to commit them or Cancel to discard them.");
    else scheduleAutoSave();
    visualList.querySelectorAll("[data-rule-index]").forEach(card => {
      const current = translations[Number(card.dataset.ruleIndex)];
      if (!current) return;
      const issues = validateTranslationForEditor(current);
      const validation = card.querySelector(".translation-validation");
      if (validation) {
        validation.className = issues.length ? "translation-validation translation-validation-error" : "translation-validation translation-validation-ok";
        validation.textContent = issues.length
          ? `Needs attention: ${issues.join(" ")}`
          : modalEditSession?.ruleId === String(current.id || "")
            ? "Configuration checks passed. Changes remain unsaved until you click Save."
            : "Configuration checks passed. Changes are saved automatically.";
      }
      const preview = card.querySelector(".translation-output-preview"); if (preview) preview.textContent = getTranslationPreview(current);
      const summary = card.querySelector(".translation-rule-summary"); if (summary) summary.textContent = getRuleSummary(current);
    });
  };
  folderManager.renderGroups(visualList, visibleRules, ({ rule, index, groupBody }) => {
    const card = document.createElement("section");
    card.dataset.ruleIndex = String(index);
    card.dataset.ruleId = String(rule.id || "");
    card.className = "translation-rule-card";

    const heading = document.createElement("div"); heading.className = "translation-rule-heading";
    const titleGroup = document.createElement("div"); titleGroup.className = "translation-rule-title-group";
    const orderNumber = document.createElement("span");
    orderNumber.className = "translation-rule-order-number";
    orderNumber.textContent = String(index + 1).padStart(2, "0");
    orderNumber.dataset.inputActivityBadge = "true";
    orderNumber.title = "Waiting for this MIDI input";
    orderNumber.setAttribute("aria-label", "MIDI input waiting");
    liveInputBadges.syncBadge(orderNumber, rule.id || `rule-${index}`);
    const title = document.createElement("strong"); title.className = "translation-rule-title"; title.textContent = rule.name || rule.id || "Untitled MIDI action";
    titleGroup.append(orderNumber, title);
    const enabledLabel = document.createElement("label"); enabledLabel.className = "translation-rule-toggle translation-rule-enabled-toggle";
    const enabled = document.createElement("input"); enabled.type = "checkbox"; enabled.checked = rule.enabled !== false;
    enabled.setAttribute("aria-label", "MIDI action enabled"); enabled.addEventListener("change", () => { rule.enabled = enabled.checked; commit(); });
    enabledLabel.append(enabled, document.createTextNode("Enabled"));
    heading.append(titleGroup, enabledLabel);
    card.append(heading);

    const summary = document.createElement("p"); summary.className = "translation-rule-summary"; summary.textContent = getRuleSummary(rule); card.append(summary);

    const toolbar = document.createElement("div"); toolbar.className = "translation-rule-toolbar";
    const orderActions = document.createElement("div"); orderActions.className = "translation-rule-order-actions";
    for (const [label, delta, glyph] of [["Move up", -1, "↑"], ["Move down", 1, "↓"]]) {
      const move = document.createElement("button"); move.type = "button"; move.className = "translation-icon-button secondary-action"; move.textContent = glyph; move.title = label; move.setAttribute("aria-label", label); move.disabled = index + delta < 0 || index + delta >= translations.length;
      move.addEventListener("click", () => { const target = index + delta; [translations[index], translations[target]] = [translations[target], translations[index]]; commit(); renderVisualEditor(); }); orderActions.append(move);
    }
    toolbar.append(orderActions);

    const toolbarOptions = document.createElement("div"); toolbarOptions.className = "translation-rule-toolbar-options";
    const consumeLabel = document.createElement("label"); consumeLabel.className = "translation-rule-toggle translation-rule-consume-toggle";
    const consume = document.createElement("input"); consume.type = "checkbox"; consume.checked = rule.consume_event === true;
    consume.setAttribute("aria-label", "Stop later bindings when this rule matches"); consume.addEventListener("change", () => { rule.consume_event = consume.checked; commit(); });
    consumeLabel.append(consume, document.createTextNode("Stop after match"));
    toolbarOptions.append(consumeLabel);
    toolbar.append(toolbarOptions);

    const tools = document.createElement("div"); tools.className = "translation-rule-tools";
    const learnRule = document.createElement("button"); learnRule.type = "button"; learnRule.className = "translation-tool-button secondary-action"; learnRule.textContent = "Learn input"; learnRule.title = "Learn a MIDI signal for this rule";
    learnRule.addEventListener("click", () => { if (selectedSelect) selectedSelect.value = String(index); learnMidiInput(); });
    tools.append(learnRule);
    tools.append(folderManager.createRuleFolderSelect(rule));
    const muteSignal = document.createElement("button"); muteSignal.type = "button"; muteSignal.className = "translation-tool-button secondary-action"; muteSignal.textContent = "Mute input"; muteSignal.title = "Mute this incoming MIDI signal (also blocks regular audio bindings)";
    muteSignal.addEventListener("click", () => {
      inputMutes.addFromRule(rule);
    }); tools.append(muteSignal);
    const duplicate = document.createElement("button"); duplicate.type = "button"; duplicate.className = "translation-tool-button secondary-action"; duplicate.textContent = "Duplicate"; duplicate.title = "Duplicate this rule";
    duplicate.addEventListener("click", () => {
      const copy = structuredClone(rule);
      copy.id = `${rule.id || "translation"}-copy-${Date.now()}`;
      copy.name = `${rule.name || "Translation"} (copy)`;
      translations.splice(index + 1, 0, copy);
      folderManager.copyRuleFolder(rule.id, copy.id);
      commit(); renderVisualEditor();
    }); tools.append(duplicate);
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "translation-tool-button danger-action is-danger"; remove.textContent = "Delete"; remove.title = "Delete this rule";
    remove.addEventListener("click", () => {
      if (!window.confirm(`Delete “${rule.name || rule.id}”?`)) return;
      translations.splice(index, 1);
      folderManager.removeRule(rule.id);
      commit(); renderVisualEditor();
    }); tools.append(remove);
    toolbar.append(tools);
    card.append(toolbar);

    const settingsContent = document.createElement("div");
    settingsContent.className = "translation-rule-settings-content";
    const editModal = createTranslationRuleModal({
      rule,
      card,
      toolbar: tools,
      settingsContent,
      getActiveRuleId: () => activeEditRuleId,
      setActiveRuleId: value => { activeEditRuleId = value; },
      onBeforeOpen: async () => {
        const ruleId = String(rule.id || "");
        if (modalEditSession?.ruleId === ruleId) return true;
        if (modalEditSession) {
          report("Finish the current MIDI action edit with Save or Cancel first.", true);
          return false;
        }
        const flushed = await autosave.flush();
        if (!flushed) {
          report("The existing MIDI changes could not be saved. This action was not opened for editing.", true);
          return false;
        }
        modalEditSession = { ruleId, snapshot: structuredClone(rule), isNew: false };
        return true;
      },
      onSave: async () => {
        const issues = validateTranslationForEditor(rule);
        if (issues.length) {
          report(`Cannot save MIDI action: ${issues.join(" ")}`, true);
          return false;
        }
        const saved = await saveTranslations({ automatic: false });
        if (saved) modalEditSession = null;
        return saved;
      },
      onCancel: () => discardModalEdit(String(rule.id || ""), { render: false }),
      onClose: () => renderVisualEditor(),
      onLearnInput: button => learnMidiInput(index, button),
    });
    ruleEditModalControllers.add(editModal);
    const editModalTitle = editModal.title;
    rule.input = rule.input || { device_id: null, channel: null, controller: null, message_type: "ControlChange" };
    rule.action = rule.action || { type: "keyChord", keys: ["SPACE"] };
    rule.scope = rule.scope || { mode: "global" };
    const nameFields = document.createElement("div"); nameFields.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr);gap:10px";
    nameFields.append(makeEditorField("Rule name", rule.name || "", "text", value => { rule.name = value; title.textContent = value || rule.id || "Untitled MIDI action"; editModalTitle.textContent = `Edit MIDI action · ${value || rule.id || "Untitled"}`; commit(); }));
    settingsContent.append(nameFields);
    const inputHeading = document.createElement("h3"); inputHeading.textContent = "MIDI input and value mapping"; inputHeading.style.margin = "4px 0 0"; settingsContent.append(inputHeading);
    const fields = document.createElement("div"); fields.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px";
    fields.append(makeEditorField("Input MIDI device (blank = any)", rule.input?.device_id ?? "", "midiInput", value => { rule.input.device_id = value || null; commit(); }));
    fields.append(makeEditorField("Channel (0–15; blank = any)", rule.input?.channel ?? null, "optionalNumber", value => { rule.input.channel = value; commit(); }));
    const usesControllerNumber = !["PitchBend", "ChannelPressure"].includes(rule.input.message_type);
    if (usesControllerNumber) {
      const numberLabel = rule.input.message_type === "Note" ? "Note number (blank = any)"
        : rule.input.message_type === "ProgramChange" ? "Program number (blank = any)"
          : "CC number (blank = any)";
      fields.append(makeEditorField(numberLabel, rule.input?.controller ?? null, "optionalNumber", value => { rule.input.controller = value; commit(); }));
    } else {
      rule.input.controller = null;
      const messageHint = document.createElement("small");
      messageHint.textContent = rule.input.message_type === "PitchBend"
        ? "Pitch Bend is matched by message type; it has no CC or note number."
        : "Channel Pressure is matched by message type; it has no CC or note number.";
      fields.append(messageHint);
    }
    fields.append(makeEditorField("MIDI message type", rule.input.message_type || "ControlChange", "messageType", value => {
      rule.input.message_type = value;
      if (["PitchBend", "ChannelPressure"].includes(value)) rule.input.controller = null;
      commit(); renderVisualEditor();
    }));
    fields.append(makeEditorField("Optional value-direction filter", rule.input.direction || "any", "direction", value => { rule.input.direction = value; commit(); }));
    settingsContent.append(fields);

    const valueConditionHeading = document.createElement("h3"); valueConditionHeading.textContent = "Raw MIDI value condition"; valueConditionHeading.style.margin = "4px 0 0"; settingsContent.append(valueConditionHeading);
    const valueCondition = document.createElement("div"); valueCondition.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:10px;align-items:end";
    const currentMatch = rule.value_match || { mode: "any" };
    const matchSelect = document.createElement("select");
    [["any", "Any value (continuous)"], ["oneOf", "One or more exact values"], ["exact", "Exactly equals"], ["range", "Inside inclusive range"], ["greaterThan", "Greater than"], ["lessThan", "Less than"]].forEach(([value, label]) => { const option = document.createElement("option"); option.value = value; option.textContent = label; matchSelect.append(option); });
    matchSelect.value = currentMatch.mode || "any";
    const matchLabel = document.createElement("label"); matchLabel.style.cssText = "display:grid;gap:4px"; matchLabel.append("Match incoming raw MIDI value", matchSelect); valueCondition.append(matchLabel);
    const addConditionNumber = (labelText, key, defaultValue) => {
      const label = document.createElement("label"); label.style.cssText = "display:grid;gap:4px"; label.append(labelText);
      const input = document.createElement("input"); input.type = "number"; input.min = "0"; input.max = "16383"; input.step = "1"; input.value = currentMatch[key] ?? defaultValue;
      input.addEventListener("change", () => { rule.value_match[key] = Number(input.value); commit(); }); label.append(input); valueCondition.append(label);
    };
    if (currentMatch.mode === "exact" || currentMatch.mode === "greaterThan" || currentMatch.mode === "lessThan") addConditionNumber("Raw value", "value", currentMatch.value ?? (currentMatch.mode === "exact" ? 1 : 0));
    if (currentMatch.mode === "oneOf") {
      const label = document.createElement("label"); label.style.cssText = "display:grid;gap:4px;min-width:220px";
      label.append("Values (comma or space separated)");
      const valuesInput = document.createElement("input"); valuesInput.type = "text"; valuesInput.inputMode = "numeric"; valuesInput.value = Array.isArray(currentMatch.values) ? currentMatch.values.join(", ") : ""; valuesInput.placeholder = "0, 1, 126, 127";
      const valuesHelp = document.createElement("small"); valuesHelp.textContent = "Each matching MIDI message triggers the action, including repeated identical values.";
      valuesInput.addEventListener("change", () => {
        const tokens = valuesInput.value.split(/[\s,;]+/).filter(Boolean);
        const parsed = tokens.map(Number);
        const values = [...new Set(parsed)];
        const valid = tokens.length >= 1 && tokens.length <= 4096 && values.length <= 256 && parsed.every(value => Number.isInteger(value) && value >= 0 && value <= 16383);
        if (valid) { rule.value_match = { mode: "oneOf", values }; valuesInput.value = values.join(", "); valuesInput.setCustomValidity(""); commit(); }
        else { valuesInput.setCustomValidity("Paste 1–4096 MIDI values with no more than 256 distinct integers from 0 to 16383."); valuesInput.reportValidity(); }
      });
      label.append(valuesInput, valuesHelp); valueCondition.append(label);
    }
    if (currentMatch.mode === "range") { addConditionNumber("Minimum (inclusive)", "min", currentMatch.min ?? 0); addConditionNumber("Maximum (inclusive)", "max", currentMatch.max ?? 127); }
    matchSelect.addEventListener("change", () => {
      const mode = matchSelect.value;
      rule.value_match = mode === "range" ? { mode, min: 0, max: 127 }
        : mode === "oneOf" ? { mode, values: [0, 1] }
          : mode === "any" ? { mode }
            : { mode, value: mode === "exact" ? 1 : 0 };
      if (!rule.input.direction) rule.input.direction = "any";
      commit(); renderVisualEditor();
    });
    settingsContent.append(valueCondition);
    const matchHelp = document.createElement("small"); matchHelp.textContent = "Raw values are matched on each incoming MIDI message (0–127 for standard CC; 0–16383 for 14-bit values). Exact, list, range, greater-than and less-than rules fire for every message that matches—even if the same value arrives repeatedly. The optional direction filter can further restrict events; keep it on Any to receive repeats."; matchHelp.className = "translation-condition-help"; settingsContent.append(matchHelp);

    const continuousDetails = document.createElement("details"); continuousDetails.className = "translation-continuous-settings";
    const continuousSummary = document.createElement("summary"); continuousSummary.textContent = "Continuous fader mapping (advanced)"; continuousDetails.append(continuousSummary);
    const continuousHelp = document.createElement("small"); continuousHelp.className = "translation-condition-help";
    continuousHelp.textContent = "These settings shape the full 0–1 fader value for proportional actions and scripts. They do not change which raw MIDI values match the condition above.";
    continuousDetails.append(continuousHelp);
    const continuousFields = document.createElement("div"); continuousFields.className = "translation-continuous-fields";
    continuousFields.append(makeEditorField("Input minimum", rule.input_min ?? 0, "number", value => { rule.input_min = value; commit(); }));
    continuousFields.append(makeEditorField("Input maximum", rule.input_max ?? 127, "number", value => { rule.input_max = value; commit(); }));
    continuousFields.append(makeEditorField("Output minimum (0–1)", rule.output_min ?? 0, "number", value => { rule.output_min = value; commit(); }));
    continuousFields.append(makeEditorField("Output maximum (0–1)", rule.output_max ?? 1, "number", value => { rule.output_max = value; commit(); }));
    continuousFields.append(makeEditorField("Deadzone (0–0.99)", rule.deadzone ?? 0, "number", value => { rule.deadzone = value; commit(); }));
    continuousFields.append(makeEditorField("Fader curve", rule.curve || "linear", "curve", value => { rule.curve = value; commit(); }));
    continuousDetails.append(continuousFields);
    settingsContent.append(continuousDetails);

    const executionHeading = document.createElement("h3"); executionHeading.textContent = "Execution timing"; executionHeading.style.margin = "4px 0 0"; settingsContent.append(executionHeading);
    const executionRow = document.createElement("div"); executionRow.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px";
    executionRow.append(makeEditorField("Cooldown after trigger (seconds; 0 = off)", Number(rule.cooldown_ms ?? 0) / 1000, "number", value => { rule.cooldown_ms = Math.round(Number(value) * 1000); commit(); }));
    const cooldownHelp = document.createElement("small"); cooldownHelp.className = "translation-condition-help"; cooldownHelp.textContent = "After this rule executes, it will ignore further matches until the cooldown expires. Held keys/buttons are still released immediately when their condition ends."; executionRow.append(cooldownHelp);
    settingsContent.append(executionRow);

    const scopeHeading = document.createElement("h3"); scopeHeading.textContent = "Activation and application scope"; scopeHeading.style.margin = "4px 0 0"; settingsContent.append(scopeHeading);
    const scopeRow = document.createElement("div"); scopeRow.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px";
    const scopeMode = document.createElement("select");
    [["global", "Global"], ["focused", "When app is focused"], ["running", "When app is running"], ["notRunning", "When app is not running"]].forEach(([v, label]) => { const o = document.createElement("option"); o.value = v; o.textContent = label; scopeMode.append(o); });
    scopeMode.value = rule.scope?.mode === "application" ? (rule.scope.condition || "focused") : "global";
    scopeMode.addEventListener("change", () => { rule.scope = scopeMode.value === "global" ? { mode: "global" } : { mode: "application", executable: rule.scope?.executable || "", condition: scopeMode.value }; commit(); renderVisualEditor(); });
    const scopeLabel = document.createElement("label"); scopeLabel.style.cssText = "display:grid;gap:4px;min-width:190px"; scopeLabel.append("Activation", scopeMode); scopeRow.append(scopeLabel);
    if (scopeMode.value !== "global") scopeRow.append(makeEditorField("Application executable", rule.scope?.executable ?? "", "text", value => { rule.scope.executable = value; commit(); }));
    settingsContent.append(scopeRow);

    const actionHeading = document.createElement("h3"); actionHeading.textContent = "Output action"; actionHeading.style.margin = "4px 0 0"; settingsContent.append(actionHeading);
    const actionRow = document.createElement("div"); actionRow.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px";
    const actionSelect = document.createElement("select");
    actionSelect.dataset.role = "translation-action-type";
    actionSelect.setAttribute("aria-label", "Output action type");
    ACTION_TYPES.forEach(type => { const option = document.createElement("option"); option.value = type; option.textContent = QUICK_ACTION_LABELS[type] || type; actionSelect.append(option); });
    actionSelect.value = rule.action?.type ?? "keyChord";
    actionSelect.addEventListener("change", () => { const defaults = { keyChord: { keys: ["SPACE"], stroke_type: "stroke", hold_mode: "match", hold_duration_ms: 100 }, keyHold: { keys: ["SPACE"], threshold: 0.5 }, keySequence: { steps: [] }, valueKeyBands: { bands: [] }, mouseWheel: { axis: "vertical", scale: 120 }, mouseMove: { axis: "horizontal", scale: 120 }, mousePosition: { axis: "horizontal" }, mouseButton: { button: "left", threshold: 0.5 }, mouseClick: { button: "left", threshold: 0.5 }, oscFloat: { host: "127.0.0.1", port: 9000, address: "/wolfmidi/value" }, midiControlChange: { device_id: "", channel: 0, controller: 1 }, midiPitchBend: { device_id: "", channel: 0 }, midiProgramChange: { device_id: "", channel: 0, program: 0, threshold: 0.5 }, midiSysEx: { device_id: "", bytes: [240, 125, 1, 247], threshold: 0.5 }, midiNote: { device_id: "", channel: 0, note: 60, threshold: 0.5 }, macro: { binding_id: "", threshold: 0.5 }, autoHotkey: { path: "" }, script: { source: "if has_previous && value > 0.75 && previous_value <= 0.75 {\n  key_tap(\"CTRL+SHIFT+S\");\n}\n" }, scriptCommand: { executable: "", arguments: [], pass_value: true, pass_raw_value: true } }; rule.action = { type: actionSelect.value, ...defaults[actionSelect.value] }; commit(); renderVisualEditor(); });
    const actionLabel = document.createElement("label"); actionLabel.style.cssText = "display:grid;gap:4px;min-width:190px"; actionLabel.append("Action", actionSelect); actionRow.append(actionLabel);
    for (const [key, label, type] of getActionEditorFields(rule.action)) actionRow.append(makeEditorField(label, rule.action?.[key], type, value => {
      rule.action[key] = value;
      commit();
      if (key === "stroke_type" || key === "hold_mode" || key === "mode") renderVisualEditor();
    }));
    settingsContent.append(actionRow);
    if (rule.action?.type === "mouseMove") {
      const help = document.createElement("small");
      help.className = "translation-condition-help";
      help.textContent = rule.action.mode === "step"
        ? "Jog / encoder mode: every incoming MIDI event that matches the raw-value condition above moves the pointer by the configured pixel amount. Positive moves right/down; negative moves left/up. Example: one rule for values 0, 1 at +8 px and another for 126, 127 at −8 px."
        : "Fader mode: movement is proportional to the change in normalized fader position. Sensitivity is the total number of pixels travelled from the bottom to the top of the fader; use a negative value to reverse direction.";
      settingsContent.append(help);
    } else if (rule.action?.type === "mousePosition") {
      const help = document.createElement("small");
      help.className = "translation-condition-help";
      help.textContent = "Absolute position: the normalized value selects a destination along the virtual desktop axis (0% to 100%). This is a screen position, not a relative pixel distance.";
      settingsContent.append(help);
    }
    const issues = validateTranslationForEditor(rule);
    const validation = document.createElement("p"); validation.className = `translation-validation ${issues.length ? "translation-validation-error" : "translation-validation-ok"}`;
    validation.setAttribute("role", "status");
    validation.textContent = issues.length
      ? `Needs attention: ${issues.join(" ")}`
      : modalEditSession?.ruleId === String(rule.id || "")
        ? "Configuration checks passed. Changes remain unsaved until you click Save."
        : "Configuration checks passed. Changes are saved automatically.";
    settingsContent.append(validation);
    const preview = document.createElement("p"); preview.className = "translation-output-preview";
    preview.textContent = getTranslationPreview(rule);
    settingsContent.append(preview);
    groupBody.append(card);
    editModal.showIfActive();
  });
}

textarea?.addEventListener("change", renderVisualEditor);
document.getElementById("translations-filter")?.addEventListener("input", renderVisualEditor);
document.getElementById("translations-enabled-filter")?.addEventListener("change", renderVisualEditor);
modifiersTextarea?.addEventListener("input", () => { scheduleAutoSave(); });
modifiersTextarea?.addEventListener("change", () => { renderModifierEditor(); scheduleAutoSave(); });
for (const id of ["translation-sim-raw", "translation-sim-value", "translation-sim-previous", "translation-sim-channel", "translation-sim-controller", "translation-sim-device"]) {
  document.getElementById(id)?.addEventListener("input", renderVisualEditor);
}

function parseCurrentModifiers() {
  const value = JSON.parse(modifiersTextarea?.value || "[]");
  if (!Array.isArray(value)) throw new Error("The modifier root must be an array.");
  return value;
}

function renderModifierEditor() {
  if (!modifierVisualList) return;
  let modifiers;
  try { modifiers = parseCurrentModifiers(); }
  catch (error) { modifierVisualList.textContent = `Fix modifier JSON to continue: ${error.message}`; return; }
  modifierVisualList.replaceChildren();
  if (!modifiers.length) { modifierVisualList.textContent = "No modifiers yet. Add one to remap or transform incoming MIDI before translation matching."; return; }
  const commit = () => { modifiersTextarea.value = JSON.stringify(modifiers, null, 2); scheduleAutoSave(); };
  modifiers.forEach((rule, index) => {
    const card = document.createElement("section"); card.className = "bindings-card"; card.style.cssText = "padding:14px;display:grid;gap:10px";
    const heading = document.createElement("div"); heading.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
    const title = document.createElement("strong"); title.textContent = `${index + 1}. ${rule.name || rule.id || "Untitled modifier"}`; heading.append(title);
    for (const [label, delta] of [["Move up", -1], ["Move down", 1]]) {
      const move = document.createElement("button"); move.type = "button"; move.className = "secondary-action"; move.textContent = label; move.disabled = index + delta < 0 || index + delta >= modifiers.length;
      move.addEventListener("click", () => { const target = index + delta; [modifiers[index], modifiers[target]] = [modifiers[target], modifiers[index]]; commit(); renderModifierEditor(); }); heading.append(move);
    }
    const enabled = document.createElement("input"); enabled.type = "checkbox"; enabled.checked = rule.enabled !== false; enabled.setAttribute("aria-label", "Modifier enabled"); enabled.addEventListener("change", () => { rule.enabled = enabled.checked; commit(); }); heading.append(enabled);
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary-action"; remove.textContent = "Delete"; remove.addEventListener("click", () => { modifiers.splice(index, 1); commit(); renderModifierEditor(); }); heading.append(remove); card.append(heading);
    const fields = document.createElement("div"); fields.style.cssText = "display:flex;gap:10px;flex-wrap:wrap";
    const add = (label, key, type) => fields.append(makeEditorField(label, rule[key], type, value => {
      rule[key] = key.endsWith("_device_id") ? (value || null) : value;
      commit();
      if (key === "name") title.textContent = `${index + 1}. ${value || rule.id}`;
    }));
    add("Name", "name", "text");
    add("Input device ID (blank = any)", "input_device_id", "text");
    add("Input channel (0–15; blank = any)", "input_channel", "optionalNumber");
    add("Input controller/note (blank = any)", "input_controller", "optionalNumber");
    add("Input message type", "input_message_type", "messageType");
    add("Output device ID (blank = unchanged)", "output_device_id", "text");
    add("Output channel (blank = unchanged)", "output_channel", "optionalNumber");
    add("Output controller/note (blank = unchanged)", "output_controller", "optionalNumber");
    add("Note zone minimum (inclusive; blank = any)", "note_zone_min", "optionalNumber");
    add("Note zone maximum (inclusive; blank = any)", "note_zone_max", "optionalNumber");
    add("Zone output channel (0–15; blank = unchanged)", "zone_output_channel", "optionalNumber");
    add("Zone note offset (semitones)", "zone_note_offset", "number");
    add("Note transpose (semitones)", "note_transpose", "number");
    add("Value scale", "value_scale", "number");
    add("Value offset", "value_offset", "number");
    add("Value curve", "curve", "modifierCurve");
    fields.append(makeEditorField("Invert value", rule.invert_value, "boolean", value => { rule.invert_value = value; commit(); }));
    fields.append(makeEditorField("Suppress matching events", rule.suppress_matching, "boolean", value => { rule.suppress_matching = value; commit(); }));
    card.append(fields);
    const preview = document.createElement("p"); preview.textContent = `Preview: ${rule.input_message_type || "Any MIDI"} · transpose ${rule.note_transpose || 0} · scale ${rule.value_scale ?? 1} · ${rule.curve || "linear"}`; card.append(preview);
    modifierVisualList.append(card);
  });
}

async function saveModifiersOnly() {
  await saveTranslations({ automatic: false });
}

document.getElementById("modifiers-load")?.addEventListener("click", () => { void loadProfile(); });
document.getElementById("modifiers-save")?.addEventListener("click", saveModifiersOnly);

refreshTranslationSelector();
folderManager.render();
renderVisualEditor();

renderModifierEditor();
// App/profile modules initialize asynchronously. Keep the early read as a
// best-effort fast path, then refresh after the backend confirms activation.
window.addEventListener("wolfmidi:profile-loaded", (event) => {
  void loadProfile({ forceReload: event.detail?.forceMidiEditorReload === true });
});
void loadProfile();

modifierExampleButton?.addEventListener("click", () => {
  try {
    const current = parseCurrentModifiers();
    current.push({
      id: `modifier-${Date.now()}`,
      name: "New MIDI modifier",
      enabled: true,
      input_device_id: null,
      input_channel: null,
      input_controller: null,
      input_message_type: null,
      output_device_id: null,
      output_channel: null,
      output_controller: null,
      note_transpose: 0,
      note_zone_min: null,
      note_zone_max: null,
      zone_output_channel: null,
      zone_note_offset: 0,
      value_scale: 1,
      value_offset: 0,
      invert_value: false,
      curve: "linear",
      suppress_matching: false
    });
    modifiersTextarea.value = JSON.stringify(current, null, 2);
    renderModifierEditor();
    scheduleAutoSave();
    if (modifierStatus) modifierStatus.textContent = "Created a new modifier. It will be saved automatically.";
  } catch (error) { if (modifierStatus) modifierStatus.textContent = `Cannot create modifier: ${error.message}`; }
});
