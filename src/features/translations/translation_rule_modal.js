export function createTranslationRuleModal({
  rule,
  card,
  toolbar,
  settingsContent,
  getActiveRuleId,
  setActiveRuleId,
  onClose = () => {},
  documentRef = document,
} = {}) {
  const id = String(rule?.id || "");
  const dialog = documentRef.createElement("dialog");
  dialog.className = "translation-editor-modal translation-edit-modal";
  dialog.setAttribute("aria-label", `Edit MIDI action ${rule?.name || id || "Untitled"}`);
  const shell = documentRef.createElement("div");
  shell.className = "translation-editor-modal-shell";
  const header = documentRef.createElement("div");
  header.className = "translation-editor-modal-header";
  const title = documentRef.createElement("h2");
  title.textContent = `Edit MIDI action · ${rule?.name || id || "Untitled"}`;
  const close = documentRef.createElement("button");
  close.type = "button";
  close.className = "translation-modal-close";
  close.textContent = "×";
  close.setAttribute("aria-label", "Close editor");
  header.append(title, close);

  const body = documentRef.createElement("div");
  body.className = "translation-editor-modal-body";
  body.append(settingsContent);
  const footer = documentRef.createElement("div");
  footer.className = "translation-editor-modal-footer";
  const note = documentRef.createElement("span");
  note.textContent = "Changes are saved automatically to the active profile.";
  const done = documentRef.createElement("button");
  done.type = "button";
  done.className = "binding-add-button";
  done.textContent = "Done";
  footer.append(note, done);
  shell.append(header, body, footer);
  dialog.append(shell);

  const edit = documentRef.createElement("button");
  edit.type = "button";
  edit.className = "translation-tool-button secondary-action";
  edit.textContent = "Edit action";
  edit.title = "Open this MIDI action in its own editor";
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
  dialog.addEventListener("cancel", () => {
    if (dialog.isConnected) setActiveRuleId(null);
  });
  dialog.addEventListener("close", () => {
    if (dialog.isConnected && getActiveRuleId() === id) setActiveRuleId(null);
  });
  card.append(dialog);

  return {
    title,
    showIfActive() {
      if (getActiveRuleId() === id && !dialog.open) dialog.showModal();
    },
  };
}
