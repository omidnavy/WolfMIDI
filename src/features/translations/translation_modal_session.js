/**
 * Session helpers for transactional editing of one MIDI Action at a time.
 * Existing rules are snapshotted; new rules remain local until explicitly saved.
 */
export function createTranslationModalSession({
  autosave,
  getTranslations,
  setTranslations,
  report = () => {},
} = {}) {
  let session = null;

  function isActive(ruleId) {
    return Boolean(session && (ruleId == null || session.ruleId === String(ruleId)));
  }

  async function start(ruleId, snapshot, isNew) {
    const id = String(ruleId || "");
    if (session?.ruleId === id) return true;
    if (session) {
      report("Finish the current MIDI action edit with Save or Cancel first.", true);
      return false;
    }
    const flushed = await autosave.flush();
    if (!flushed) {
      report("The existing MIDI changes could not be saved. This action was not opened for editing.", true);
      return false;
    }
    session = { ruleId: id, snapshot, isNew };
    return true;
  }

  function begin(rule) {
    return start(String(rule?.id || ""), structuredClone(rule), false);
  }

  function beginNew(ruleId) {
    return start(ruleId, null, true);
  }

  function discard(ruleId) {
    if (!session || session.ruleId !== String(ruleId || "")) return false;
    const translations = getTranslations();
    const index = translations.findIndex(item => String(item?.id || "") === session.ruleId);
    if (session.isNew) {
      if (index >= 0) translations.splice(index, 1);
    } else if (index >= 0) {
      translations[index] = structuredClone(session.snapshot);
    } else if (session.snapshot) {
      translations.push(structuredClone(session.snapshot));
    }
    const wasNew = session.isNew;
    session = null;
    setTranslations(translations);
    report(wasNew ? "New MIDI action discarded." : "MIDI action changes discarded.");
    return true;
  }

  async function prepareProfileReload(profileName, getActiveProfile) {
    if (!session) return true;
    let activeProfile = null;
    try {
      activeProfile = await getActiveProfile();
    } catch {
      // The profile may already be changing or unavailable.
    }
    if (activeProfile?.name === profileName) {
      report("Finish the open MIDI action edit with Save or Cancel before reloading this profile.", true);
      return false;
    }
    discard(session.ruleId);
    return true;
  }

  async function save(rule, validate, persist) {
    if (!isActive(rule?.id)) {
      report("This MIDI action is no longer the active edit session.", true);
      return false;
    }
    const issues = validate(rule);
    if (issues.length) {
      report(`Cannot save MIDI action: ${issues.join(" ")}`, true);
      return false;
    }
    const saved = await persist();
    if (saved) session = null;
    return saved;
  }

  return { isActive, begin, beginNew, discard, prepareProfileReload, save };
}

export async function insertTranslationExample({
  example,
  message,
  deferSave = false,
  modalSession,
  getTranslations,
  setTranslations,
  setSelectedIndex,
  setActiveRuleId,
  render,
  scheduleAutoSave,
  report,
}) {
  try {
    const ruleId = String(example?.id || "");
    if (deferSave && !(await modalSession.beginNew(ruleId))) return false;
    const translations = getTranslations();
    if (!Array.isArray(translations)) throw new Error("Root must be an array.");
    translations.push(example);
    setTranslations(translations);
    setSelectedIndex(translations.length - 1);
    setActiveRuleId(ruleId);
    render();
    if (!deferSave) scheduleAutoSave();
    report(deferSave
      ? `${message} This new action is not saved until you click Save.`
      : message);
    return true;
  } catch (error) {
    report(`Cannot insert example: ${error.message}`, true);
    return false;
  }
}

export function createTranslationCommit({
  translations,
  textarea,
  refreshTranslationSelector,
  scheduleAutoSave,
  modalSession,
  report,
  visualList,
  validateRule,
  getPreview,
  getSummary,
}) {
  return () => {
    textarea.value = JSON.stringify(translations, null, 2);
    refreshTranslationSelector();
    if (modalSession.isActive()) {
      report("Unsaved MIDI action edits. Use Save to commit them or Cancel to discard them.");
    } else {
      scheduleAutoSave();
    }
    visualList.querySelectorAll("[data-rule-index]").forEach(card => {
      const current = translations[Number(card.dataset.ruleIndex)];
      if (!current) return;
      const issues = validateRule(current);
      const validation = card.querySelector(".translation-validation");
      if (validation) {
        validation.className = issues.length
          ? "translation-validation translation-validation-error"
          : "translation-validation translation-validation-ok";
        validation.textContent = issues.length
          ? `Needs attention: ${issues.join(" ")}`
          : modalSession.isActive(String(current.id || ""))
            ? "Configuration checks passed. Changes remain unsaved until you click Save."
            : "Configuration checks passed. Changes are saved automatically.";
      }
      const preview = card.querySelector(".translation-output-preview");
      if (preview) preview.textContent = getPreview(current);
      const summary = card.querySelector(".translation-rule-summary");
      if (summary) summary.textContent = getSummary(current);
    });
  };
}


/** Wire the native quick-action dialog and keep its disclosure state in sync. */
export function initializeQuickBuilderDialog({
  details,
  closeButton,
  openButton,
  windowRef = window,
  documentRef = document,
} = {}) {
  const syncDisclosure = () => {
    openButton?.setAttribute("aria-expanded", String(Boolean(details?.open)));
  };
  const openBuilder = () => {
    if (!details) return;
    if (!details.open) details.showModal();
    syncDisclosure();
    windowRef.requestAnimationFrame(() => {
      documentRef.getElementById("translations-quick-learn")?.focus({ preventScroll: true });
    });
  };
  details?.addEventListener("close", syncDisclosure);
  closeButton?.addEventListener("click", () => details?.close());
  syncDisclosure();
  openButton?.addEventListener("click", openBuilder);
  return openBuilder;
}


/** Keep the page-level Save button serialized behind any pending autosave. */
export function initializeManualMidiSave({ button, autosave, save } = {}) {
  async function saveNow() {
    const hadPendingChanges = autosave.hasPendingChanges();
    const flushed = await autosave.flush();
    if (!flushed || hadPendingChanges) return;
    await save();
  }
  button?.addEventListener("click", () => { void saveNow(); });
}
