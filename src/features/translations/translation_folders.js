import { t } from "../../app/i18n.js";

function normalizeFolders(rawFolders, translations) {
  const knownIds = new Set((Array.isArray(translations) ? translations : []).map(rule => String(rule?.id || "")));
  const assignedIds = new Set();
  return (Array.isArray(rawFolders) ? rawFolders : [])
    .filter(folder => folder && typeof folder === "object" && String(folder.id || "").trim() && String(folder.name || "").trim())
    .map(folder => ({
      id: String(folder.id),
      name: String(folder.name).trim(),
      enabled: folder.enabled !== false,
      translation_ids: [...new Set((Array.isArray(folder.translation_ids) ? folder.translation_ids : []).map(String)
        .filter(id => knownIds.has(id) && !assignedIds.has(id) && assignedIds.add(id)))]
    }));
}

export function createTranslationFolders({
  documentRef = document,
  windowRef = window,
  scheduleAutoSave = () => {},
  report = () => {},
  onChange = () => {},
} = {}) {
  const toolbar = documentRef.getElementById("translations-folder-toolbar");
  const dialog = documentRef.getElementById("translations-folders-dialog");
  const list = documentRef.getElementById("translations-folders-list");
  const nameInput = documentRef.getElementById("translations-folder-new-name");
  const createButton = documentRef.getElementById("translations-folder-create");
  const closeButton = documentRef.getElementById("translations-folders-close");
  const doneButton = documentRef.getElementById("translations-folders-done");
  let folders = [];

  function load(rawFolders, translations) {
    folders = normalizeFolders(rawFolders, translations);
  }

  function getFolders() {
    return structuredClone(folders);
  }

  function folderIdForRule(ruleId) {
    const id = String(ruleId || "");
    return folders.find(folder => folder.translation_ids.includes(id))?.id || "";
  }

  function changed(message) {
    renderToolbar();
    renderManager();
    scheduleAutoSave();
    onChange();
    if (message) report(message);
  }

  function setRuleFolder(ruleId, folderId) {
    const id = String(ruleId || "");
    folders = folders.map(folder => ({
      ...folder,
      translation_ids: folder.translation_ids.filter(item => item !== id)
    }));
    if (folderId) {
      const folder = folders.find(item => item.id === folderId);
      if (folder && !folder.translation_ids.includes(id)) folder.translation_ids.push(id);
    }
    changed(t("translations.folders.updated"));
  }

  function createRuleFolderSelect(rule) {
    const select = documentRef.createElement("select");
    select.className = "translation-rule-folder-select";
    select.setAttribute("aria-label", t("translations.folders.folderFor", { name: rule.name || rule.id }));
    const unfiled = documentRef.createElement("option");
    unfiled.value = "";
    unfiled.textContent = t("translations.folders.unfiled");
    select.append(unfiled);
    folders.forEach(folder => {
      const option = documentRef.createElement("option");
      option.value = folder.id;
      option.textContent = folder.name;
      select.append(option);
    });
    select.value = folderIdForRule(rule.id);
    select.addEventListener("change", () => setRuleFolder(rule.id, select.value));
    return select;
  }

  function copyRuleFolder(sourceRuleId, newRuleId) {
    const folderId = folderIdForRule(sourceRuleId);
    if (!folderId) return;
    const folder = folders.find(item => item.id === folderId);
    if (folder && !folder.translation_ids.includes(String(newRuleId))) {
      folder.translation_ids.push(String(newRuleId));
    }
  }

  function removeRule(ruleId) {
    const id = String(ruleId || "");
    folders.forEach(folder => {
      folder.translation_ids = folder.translation_ids.filter(item => item !== id);
    });
  }

  function renderToolbar() {
    if (!toolbar) return;
    toolbar.replaceChildren();
    const total = folders.reduce((sum, folder) => sum + folder.translation_ids.length, 0);
    const summary = documentRef.createElement("span");
    summary.className = "translation-folder-summary";
    summary.textContent = folders.length
      ? t(folders.length === 1 ? "translations.folders.summaryOne" : "translations.folders.summaryMany", { count: folders.length, actions: total })
      : t("translations.folders.noFolders");
    const manage = documentRef.createElement("button");
    manage.type = "button";
    manage.className = "secondary-action";
    manage.textContent = folders.length ? t("translations.folders.manage") : `＋ ${t("translations.folders.create")}`;
    manage.addEventListener("click", () => {
      renderManager();
      if (dialog && !dialog.open) dialog.showModal();
      nameInput?.focus();
    });
    toolbar.append(summary, manage);
  }

  function renderManager() {
    if (!list) return;
    list.replaceChildren();
    if (!folders.length) {
      const empty = documentRef.createElement("p");
      empty.className = "translation-folder-empty";
      empty.textContent = t("translations.folders.emptyManager");
      list.append(empty);
    }
    folders.forEach(folder => {
      const row = documentRef.createElement("div");
      row.className = "translation-folder-manager-row";
      const name = documentRef.createElement("input");
      name.type = "text";
      name.maxLength = 64;
      name.value = folder.name;
      name.setAttribute("aria-label", t("translations.folders.folderName", { name: folder.name }));
      const enabledLabel = documentRef.createElement("label");
      enabledLabel.className = "translation-folder-enabled-toggle";
      const enabledInput = documentRef.createElement("input");
      enabledInput.type = "checkbox";
      enabledInput.className = "translation-folder-enabled-input";
      enabledInput.checked = folder.enabled !== false;
      enabledInput.setAttribute("aria-label", t("translations.folders.toggleEnabled", { name: folder.name }));
      enabledInput.addEventListener("change", () => {
        folder.enabled = enabledInput.checked;
        changed(t("translations.folders.updated"));
      });
      enabledLabel.append(enabledInput, documentRef.createTextNode(t("translations.folders.enabled")));
      const rename = documentRef.createElement("button");
      rename.type = "button";
      rename.className = "secondary-action";
      rename.textContent = t("translations.folders.rename");
      rename.addEventListener("click", () => {
        const nextName = name.value.trim();
        if (!nextName) {
          report(t("translations.folders.nameEmpty"), true);
          name.focus();
          return;
        }
        if (folders.some(item => item.id !== folder.id && item.name.toLowerCase() === nextName.toLowerCase())) {
          report(t("translations.folders.nameExists"), true);
          name.focus();
          return;
        }
        folder.name = nextName;
        changed(t("translations.folders.renamed", { name: nextName }));
      });
      const remove = documentRef.createElement("button");
      remove.type = "button";
      remove.className = "translation-tool-button danger-action is-danger";
      remove.textContent = t("translations.folders.delete");
      remove.addEventListener("click", () => {
        if (!windowRef.confirm(t("translations.folders.deleteConfirm", { name: folder.name }))) return;
        folders = folders.filter(item => item.id !== folder.id);
        changed(t("translations.folders.deleted", { name: folder.name }));
      });
      row.append(name, enabledLabel, rename, remove);
      list.append(row);
    });
  }

  function renderGroups(target, visibleRules, renderRule, { showEmpty = true } = {}) {
    const groups = folders.map(folder => ({
      folder,
      rules: visibleRules.filter(({ rule }) => folder.translation_ids.includes(String(rule.id)))
    }));
    const assigned = new Set(groups.flatMap(group => group.rules.map(({ rule }) => String(rule.id))));
    groups.push({ folder: null, rules: visibleRules.filter(({ rule }) => !assigned.has(String(rule.id))) });

    groups.forEach(({ folder, rules }) => {
      if (!rules.length && (!folder || !showEmpty)) return;
      const group = documentRef.createElement("details");
      group.className = `translation-folder-group${folder?.enabled === false ? " is-disabled" : ""}`;
      group.open = true;
      const summary = documentRef.createElement("summary");
      const title = documentRef.createElement("strong");
      title.textContent = folder?.name || t("translations.folders.unfiled");
      const count = documentRef.createElement("span");
      count.className = "translation-folder-count";
      count.textContent = String(rules.length);
      summary.append(title, count);
      if (folder) {
        const state = documentRef.createElement("span");
        state.className = "translation-folder-state";
        state.textContent = t(folder.enabled === false ? "translations.folders.disabled" : "translations.folders.enabled");
        summary.append(state);
      }
      group.append(summary);
      const body = documentRef.createElement("div");
      body.className = "translation-folder-group-body";
      if (!rules.length) {
        const empty = documentRef.createElement("p");
        empty.className = "translation-folder-empty";
        empty.textContent = t("translations.folders.empty");
        body.append(empty);
      }
      group.append(body);
      target.append(group);
      rules.forEach(({ rule, index }) => renderRule({ rule, index, groupBody: body }));
    });
  }

  createButton?.addEventListener("click", () => {
    const name = String(nameInput?.value || "").trim();
    if (!name) {
      report(t("translations.folders.enterName"), true);
      nameInput?.focus();
      return;
    }
    if (folders.some(folder => folder.name.toLowerCase() === name.toLowerCase())) {
      report(t("translations.folders.nameExists"), true);
      nameInput?.focus();
      return;
    }
    const token = windowRef.crypto?.randomUUID?.() || Date.now().toString(36);
    folders.push({ id: `translation-folder-${token}`, name, enabled: true, translation_ids: [] });
    if (nameInput) nameInput.value = "";
    changed(t("translations.folders.created", { name }));
  });
  nameInput?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      createButton?.click();
    }
  });
  closeButton?.addEventListener("click", () => dialog?.close());
  doneButton?.addEventListener("click", () => dialog?.close());
  dialog?.addEventListener("close", () => { if (nameInput) nameInput.value = ""; });
  windowRef.addEventListener("midimaster:locale-changed", () => { renderToolbar(); renderManager(); onChange(); });

  return {
    load,
    getFolders,
    folderIdForRule,
    createRuleFolderSelect,
    copyRuleFolder,
    removeRule,
    renderGroups,
    render: () => { renderToolbar(); renderManager(); },
  };
}
