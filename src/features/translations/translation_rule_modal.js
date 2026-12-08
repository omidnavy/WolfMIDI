import { t } from "../../app/i18n.js";

export function createTranslationRuleModal({
  rule,
  card,
  toolbar,
  settingsContent,
  getActiveRuleId,
  setActiveRuleId,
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
  const done = documentRef.createElement("button");
  done.type = "button";
  done.className = "binding-add-button";
  done.textContent = t("translations.common.done");
  footer.append(note, learnInput, done);
  shell.append(header, body, footer);
  dialog.append(shell);

  const edit = documentRef.createElement("button");
  edit.type = "button";
  edit.className = "translation-tool-button secondary-action";
  edit.textContent = t("translations.ruleModal.edit");
  edit.title = t("translations.ruleModal.editTitle");
  edit.addEventListener("click", () => {
    setActiveRuleId(id);
    if (!dialog.open) dialog.showModal();
  });
  toolbar.prepend(edit);

  const closeEditor = () => {
    setActiveRuleId(null);
    if (dialog.open) dialog.close();
    onClose();
  };
  close.addEventListener("click", closeEditor);
  done.addEventListener("click", closeEditor);
  let isDestroying = false;
  dialog.addEventListener("cancel", () => {
    if (!isDestroying && dialog.isConnected) setActiveRuleId(null);
  });
  dialog.addEventListener("close", () => {
    if (!isDestroying && dialog.isConnected && getActiveRuleId() === id) setActiveRuleId(null);
  });
  card.append(dialog);
  const applyLocale = () => {
    dialog.setAttribute("aria-label", t("translations.ruleModal.ariaLabel", { name: rule?.name || id || "Untitled" }));
    title.textContent = t("translations.ruleModal.title", { name: rule?.name || id || "Untitled" });
    close.setAttribute("aria-label", t("translations.ruleModal.close"));
    note.textContent = t("translations.ruleModal.saveNote");
    learnInput.textContent = t("translations.ruleModal.learnInput");
    done.textContent = t("translations.common.done");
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
      if (getActiveRuleId() === id && !dialog.open) dialog.showModal();
    },
  };
}
