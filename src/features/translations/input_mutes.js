import { t } from "../../app/i18n.js";

export function createTranslationInputMutes({
  documentRef = document,
  scheduleAutoSave = () => {},
  report = () => {},
  windowRef = window,
} = {}) {
  const list = documentRef.getElementById("translations-mute-list");
  const addButton = documentRef.getElementById("translations-mute-add");
  let mutes = [];

  function load(value) {
    mutes = Array.isArray(value) ? structuredClone(value) : [];
    render();
  }

  function getAll() {
    return structuredClone(mutes);
  }

  function addFromRule(rule) {
    mutes.push({
      id: `mute-${Date.now()}-${mutes.length}`,
      name: `Mute ${rule.name || `MIDI ${rule.input.message_type} ${rule.input.controller ?? "signal"}`}`,
      enabled: true,
      device_id: rule.input.device_id || null,
      channel: rule.input.channel ?? null,
      controller: rule.input.controller ?? null,
      message_type: rule.input.message_type || null,
    });
    render();
    scheduleAutoSave();
    report("Added an input filter for this rule's MIDI signal. Saving automatically…");
  }

  function render() {
    if (!list) return;
    const count = documentRef.getElementById("translations-mute-count");
    if (count) count.textContent = String(mutes.filter(item => item.enabled !== false).length);
    list.replaceChildren();
    if (!mutes.length) {
      list.textContent = t("translations.inputMutes.empty");
      return;
    }
    mutes.forEach((mute, index) => {
      const card = documentRef.createElement("div");
      card.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,170px),1fr));gap:8px;align-items:end;padding:10px;border:1px solid var(--border-color, #8885);border-radius:8px";
      const field = (labelText, value, type, onChange) => {
        const label = documentRef.createElement("label");
        label.style.cssText = "display:grid;gap:3px;min-width:0";
        label.append(labelText);
        const input = documentRef.createElement("input");
        input.type = type;
        input.value = value ?? "";
        input.style.width = "100%";
        input.addEventListener("change", () => { onChange(input.value); scheduleAutoSave(); });
        label.append(input);
        card.append(label);
      };
      field("Mute name", mute.name, "text", value => { mute.name = value; });
      field("Device ID (blank = any)", mute.device_id ?? "", "text", value => { mute.device_id = value.trim() || null; });
      field("Channel (blank = any)", mute.channel ?? "", "number", value => { mute.channel = value === "" ? null : Number(value); });
      field("Controller / note (blank = any)", mute.controller ?? "", "number", value => { mute.controller = value === "" ? null : Number(value); });
      const typeLabel = documentRef.createElement("label");
      typeLabel.style.cssText = "display:grid;gap:3px";
      typeLabel.append("Message type");
      const typeSelect = documentRef.createElement("select");
      [["", "Any message"], ["ControlChange", "Control Change"], ["Note", "Note"], ["PitchBend", "Pitch Bend"], ["ProgramChange", "Program Change"], ["ChannelPressure", "Channel Pressure"]].forEach(([value, label]) => {
        const option = documentRef.createElement("option");
        option.value = value;
        option.textContent = label;
        typeSelect.append(option);
      });
      typeSelect.value = mute.message_type || "";
      typeSelect.addEventListener("change", () => { mute.message_type = typeSelect.value || null; scheduleAutoSave(); });
      typeLabel.append(typeSelect);
      card.append(typeLabel);
      const enabledLabel = documentRef.createElement("label");
      enabledLabel.style.cssText = "display:flex;align-items:center;gap:6px";
      const enabled = documentRef.createElement("input");
      enabled.type = "checkbox";
      enabled.checked = mute.enabled !== false;
      enabled.addEventListener("change", () => { mute.enabled = enabled.checked; scheduleAutoSave(); });
      enabledLabel.append(enabled, documentRef.createTextNode("Muted"));
      card.append(enabledLabel);
      const remove = documentRef.createElement("button");
      remove.type = "button";
      remove.className = "secondary-action";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        mutes.splice(index, 1);
        render();
        scheduleAutoSave();
      });
      card.append(remove);
      list.append(card);
    });
  }

  addButton?.addEventListener("click", () => {
    mutes.push({
      id: `mute-${Date.now()}-${mutes.length}`,
      name: "New MIDI input mute",
      enabled: false,
      device_id: null,
      channel: null,
      controller: null,
      message_type: "ControlChange",
    });
    render();
    scheduleAutoSave();
    report("Created a disabled input-mute rule. Configure its signal filters and enable it; changes save automatically.");
  });

  windowRef.addEventListener("midimaster:locale-changed", render);
  return { load, getAll, addFromRule, render };
}
