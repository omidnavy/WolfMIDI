import { t } from "../../app/i18n.js";

export function createTranslationRuleModal({
  rule,
  card,
  toolbar,
  settingsContent,
  getActiveRuleId,
  setActiveRuleId,
  onBeforeOpen = () => true,
  onSave = async () => true,
  onCancel = () => {},
  onClose = () => {},
  onLearnInput = null,
  documentRef = document,
  windowRef = window,
} = {}) {
  const id = String(rule?.id || "");
  const dialog = documentRef.createElement("dialog");
  dialog.className = "translation-editor-modal translation-edit-modal";
  dialog.setAttribute("aria-label", t("translations.ruleModal.ariaLabel", { name: rule?.name || id || "Untitled" }));
  const shell = documentRef.createElement("div");
  shell.className = "translation-editor-modal-shell";
  const header = documentRef.createElement("div");
  header.className = "translation-editor-modal-header";
  const title = documentRef.createElement("h2");
  title.textContent = t("translations.ruleModal.title", { name: rule?.name || id || "Untitled" });
  const close = documentRef.createElement("button");
  close.type = "button";
  close.className = "translation-modal-close";
  close.textContent = "×";
  close.setAttribute("aria-label", t("translations.ruleModal.close"));
  header.append(title, close);

  const body = documentRef.createElement("div");
  body.className = "translation-editor-modal-body";
  body.append(settingsContent);
  const footer = documentRef.createElement("div");
  footer.className = "translation-editor-modal-footer";
  const note = documentRef.createElement("span");
  note.textContent = t("translations.ruleModal.saveNote");
  const learnInput = documentRef.createElement("button");
  learnInput.type = "button";
  learnInput.className = "secondary-action translation-modal-learn-input";
  learnInput.setAttribute("data-role", "translation-learn-input");
  learnInput.textContent = t("translations.ruleModal.learnInput");
  learnInput.addEventListener("click", () => {
    if (typeof onLearnInput === "function") void onLearnInput(learnInput);
  });
  const cancel = documentRef.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-action";
  cancel.dataset.role = "translation-modal-cancel";
  cancel.textContent = t("translations.ruleModal.cancel");
  const save = documentRef.createElement("button");
  save.type = "button";
  save.className = "binding-add-button";
  save.dataset.role = "translation-modal-save";
  save.textContent = t("translations.ruleModal.save");
  footer.append(note, learnInput, cancel, save);
  shell.append(header, body, footer);
  dialog.append(shell);

  let opening = false;
  let saving = false;
  let closing = false;
  let isDestroying = false;

  async function openEditor() {
    if (dialog.open || opening || isDestroying) return dialog.open;
    opening = true;
    try {
      const allowed = await onBeforeOpen();
      if (allowed === false) {
        setActiveRuleId(null);
        return false;
      }
      dialog.showModal();
      return true;
    } catch {
      setActiveRuleId(null);
      return false;
    } finally {
      opening = false;
    }
  }

  async function closeEditor(reason) {
    if (closing || isDestroying) return;
    closing = true;
    setActiveRuleId(null);
    if (dialog.open) dialog.close();
    try {
      if (reason === "cancel") await onCancel();
    } finally {
      if (!isDestroying) onClose(reason);
      closing = false;
    }
  }

  const edit = documentRef.createElement("button");
  edit.type = "button";
  edit.className = "translation-tool-button secondary-action";
  edit.dataset.role = "translation-edit-action";
  edit.textContent = t("translations.ruleModal.edit");
  edit.title = t("translations.ruleModal.editTitle");
  edit.addEventListener("click", () => {
    setActiveRuleId(id);
    void openEditor();
  });
  toolbar.prepend(edit);

  close.addEventListener("click", () => { void closeEditor("cancel"); });
  cancel.addEventListener("click", () => { void closeEditor("cancel"); });
  save.addEventListener("click", async () => {
    if (saving || isDestroying) return;
    saving = true;
    save.disabled = true;
    try {
      const saved = await onSave();
      if (saved) await closeEditor("save");
    } finally {
      saving = false;
      if (!isDestroying) save.disabled = false;
    }
  });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    void closeEditor("cancel");
  });
  dialog.addEventListener("close", () => {
    if (!isDestroying && !closing && dialog.isConnected && getActiveRuleId() === id) {
      setActiveRuleId(null);
    }
  });
  card.append(dialog);

  const applyLocale = () => {
    dialog.setAttribute("aria-label", t("translations.ruleModal.ariaLabel", { name: rule?.name || id || "Untitled" }));
    title.textContent = t("translations.ruleModal.title", { name: rule?.name || id || "Untitled" });
    close.setAttribute("aria-label", t("translations.ruleModal.close"));
    note.textContent = t("translations.ruleModal.saveNote");
    learnInput.textContent = t("translations.ruleModal.learnInput");
    cancel.textContent = t("translations.ruleModal.cancel");
    save.textContent = t("translations.ruleModal.save");
    edit.textContent = t("translations.ruleModal.edit");
    edit.title = t("translations.ruleModal.editTitle");
  };
  windowRef.addEventListener("midimaster:locale-changed", applyLocale);

  function destroy() {
    isDestroying = true;
    windowRef.removeEventListener("midimaster:locale-changed", applyLocale);
    if (dialog.open) dialog.close();
  }

  return {
    title,
    destroy,
    showIfActive() {
      if (getActiveRuleId() === id && !dialog.open) void openEditor();
    },
  };
}
