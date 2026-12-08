import { ACTION_TYPES, getActionEditorFields, updateMouseMoveMode } from "./editor-fields.js";

let generatedRuleSequence = 0;

export function parseRawMidiValueList(input, maxValue = 16383) {
  const tokens = String(input ?? "").split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length || tokens.length > 4096) {
    throw new Error("Paste between 1 and 4096 MIDI values, separated by commas, spaces, or new lines.");
  }
  const values = tokens.map(Number);
  if (values.some(value => !Number.isInteger(value) || value < 0 || value > maxValue)) {
    throw new Error(`Every MIDI value must be an integer between 0 and ${maxValue}.`);
  }
  // Repeated values in a recorded stream are expected. A value-set rule only
  // needs each distinct value once; the runtime still fires for every event.
  const unique = [...new Set(values)];
  if (unique.length > 256) throw new Error("A value rule supports at most 256 distinct values.");
  return unique;
}


export function buildLeftRightValuePair({
  messageType = "ControlChange",
  controller,
  channel = null,
  deviceId = null,
  scopeMode = "global",
  applicationExecutable = "",
  consumeEvent = false,
  cooldownMs = 0,
  idPrefix = `translation-${Date.now()}`
} = {}) {
  if (messageType !== "ControlChange") throw new Error("The Left / Right value pair preset currently expects a Control Change (CC) signal.");
  const cc = Number(controller);
  if (!Number.isInteger(cc) || cc < 0 || cc > 127) throw new Error("CC number must be between 0 and 127.");
  const midiChannel = channel == null || channel === "" ? null : Number(channel);
  if (midiChannel !== null && (!Number.isInteger(midiChannel) || midiChannel < 0 || midiChannel > 15)) throw new Error("Channel must be between 1 and 16.");
  if (!new Set(["global", "focused", "running", "notRunning"]).has(scopeMode)) throw new Error("Choose a valid application scope.");
  const cooldown = Number(cooldownMs);
  if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 3_600_000) throw new Error("Cooldown must be between 0 and 3600 seconds.");
  if (scopeMode !== "global" && !String(applicationExecutable).trim()) throw new Error("Enter the application executable for this app-specific pair (for example, spotify.exe).");
  const scope = scopeMode === "global"
    ? { mode: "global" }
    : { mode: "application", executable: String(applicationExecutable).trim(), condition: scopeMode };
  const common = {
    enabled: true,
    input: { device_id: deviceId || null, channel: midiChannel, controller: cc, message_type: "ControlChange", direction: "any" },
    scope,
    input_min: 0,
    input_max: 127,
    output_min: 0,
    output_max: 1,
    curve: "linear",
    deadzone: 0,
    consume_event: consumeEvent === true,
    cooldown_ms: cooldown
  };
  return [
    {
      id: `${idPrefix}-left`,
      name: `CC ${cc} · values 0 or 1 → LEFT`,
      ...structuredClone(common),
      value_match: { mode: "oneOf", values: [0, 1] },
      action: { type: "keyChord", keys: ["LEFT"] }
    },
    {
      id: `${idPrefix}-right`,
      name: `CC ${cc} · values 126 or 127 → RIGHT`,
      ...structuredClone(common),
      value_match: { mode: "oneOf", values: [126, 127] },
      action: { type: "keyChord", keys: ["RIGHT"] }
    }
  ];
}

export const QUICK_ACTION_LABELS = {
  keyChord: "Keyboard output / shortcut",
  keyHold: "Hold a key while the condition is active",
  keySequence: "Play a key sequence",
  valueKeyBands: "Different keys for fader ranges",
  mouseWheel: "Scroll the mouse wheel",
  mouseMove: "Move the cursor relative to its current position",
  mousePosition: "Set the cursor to an absolute position (fader-controlled)",
  mouseButton: "Hold a mouse button",
  mouseClick: "Click a mouse button",
  macro: "Run an existing macro",
  autoHotkey: "Run an AutoHotkey script",
  script: "Run an embedded Wolf script",
  scriptCommand: "Run an external program",
  midiControlChange: "Send a MIDI Control Change",
  midiPitchBend: "Send MIDI pitch bend",
  midiProgramChange: "Send MIDI Program Change",
  midiNote: "Send a MIDI note",
  midiSysEx: "Send MIDI SysEx",
  oscFloat: "Send an OSC float"
};

function actionDefaults(type) {
  const defaults = {
    keyChord: { keys: ["LEFT"], stroke_type: "stroke", hold_mode: "match", hold_duration_ms: 100 },
    keyHold: { keys: ["LEFT"], threshold: 0.5 },
    keySequence: { steps: [{ keys: ["LEFT"], delay_ms: 0 }] },
    valueKeyBands: { bands: [{ min: 0, max: 1, keys: ["LEFT"] }] },
    mouseWheel: { axis: "vertical", scale: 120 },
    mouseMove: { mode: "continuous", axis: "horizontal", scale: 120, threshold: 0.5 },
    mousePosition: { axis: "horizontal" },
    mouseButton: { button: "left", threshold: 0.5 },
    mouseClick: { button: "left", threshold: 0.5 },
    macro: { binding_id: "", threshold: 0.5 },
    autoHotkey: { path: "" },
    script: { source: 'if has_previous && value > 0.75 && previous_value <= 0.75 {\n  key_tap("CTRL+SHIFT+S");\n}\n' },
    scriptCommand: { executable: "", arguments: [], pass_value: true, pass_raw_value: true },
    midiControlChange: { device_id: "", channel: 0, controller: 1 },
    midiPitchBend: { device_id: "", channel: 0 },
    midiProgramChange: { device_id: "", channel: 0, program: 0, threshold: 0.5 },
    midiNote: { device_id: "", channel: 0, note: 60, threshold: 0.5 },
    midiSysEx: { device_id: "", bytes: [240, 125, 1, 247], threshold: 0.5 },
    oscFloat: { host: "127.0.0.1", port: 9000, address: "/wolfmidi/value" }
  };
  return { type, ...(defaults[type] || {}) };
}

export function initializeQuickBuilder({ invoke, report, makeEditorField, onRuleAdded }) {
  const learnButton = document.getElementById("translations-quick-learn");
  const learnedLabel = document.getElementById("translations-quick-learned");
  const messageSelect = document.getElementById("translations-quick-message");
  const controllerInput = document.getElementById("translations-quick-controller");
  const controllerLabel = document.getElementById("translations-quick-controller-label");
  const controllerCaption = controllerLabel?.querySelector("span");
  const channelSelect = document.getElementById("translations-quick-channel");
  const conditionSelect = document.getElementById("translations-quick-condition");
  const valuesInput = document.getElementById("translations-quick-values");
  const valuesLabel = document.getElementById("translations-quick-values-label");
  const valueInput = document.getElementById("translations-quick-value");
  const valueLabel = document.getElementById("translations-quick-value-label");
  const rangeMinLabel = document.getElementById("translations-quick-range-min-label");
  const rangeMaxLabel = document.getElementById("translations-quick-range-max-label");
  const rangeMinInput = document.getElementById("translations-quick-range-min");
  const rangeMaxInput = document.getElementById("translations-quick-range-max");
  const actionSelect = document.getElementById("translations-quick-action");
  const actionFields = document.getElementById("translations-quick-action-fields");
  const scopeSelect = document.getElementById("translations-quick-scope");
  const applicationFields = document.getElementById("translations-quick-application-fields");
  const consumeInput = document.getElementById("translations-quick-consume");
  const cooldownInput = document.getElementById("translations-quick-cooldown");
  const addButton = document.getElementById("translations-quick-add");
  if (!actionSelect) return;

  let learnedSignal = null;
  let action = { type: "keyChord", keys: ["LEFT"], stroke_type: "stroke", hold_mode: "match", hold_duration_ms: 100 };
  let applicationExecutable = "";

  function renderActionFields() {
    actionFields.replaceChildren();
    for (const [key, label, type] of getActionEditorFields(action)) {
      actionFields.append(makeEditorField(label, action[key], type, value => {
        if (key === "mode" && action.type === "mouseMove") updateMouseMoveMode(action, value); else action[key] = value;
        if (key === "stroke_type" || key === "hold_mode" || key === "mode") renderActionFields();
      }));
    }
  }

  function renderApplicationFields() {
    applicationFields.replaceChildren();
    const isAppScoped = scopeSelect.value !== "global";
    applicationFields.classList.toggle("hidden", !isAppScoped);
    if (isAppScoped) {
      applicationFields.append(makeEditorField("Application executable", applicationExecutable, "text", value => { applicationExecutable = value; }));
    }
  }

  function updateConditionFields() {
    const messageType = messageSelect.value;
    const noControllerNumber = ["PitchBend", "ChannelPressure"].includes(messageType);
    if (controllerLabel) controllerLabel.classList.toggle("hidden", noControllerNumber);
    if (controllerCaption) {
      controllerCaption.textContent = messageType === "ProgramChange"
        ? "Program number"
        : messageType === "Note" ? "Note number" : "CC number";
    }
    controllerInput.disabled = noControllerNumber;
    if (noControllerNumber) controllerInput.value = "";
    else if (!controllerInput.value) controllerInput.value = "1";
    const mode = conditionSelect.value;
    valueLabel.classList.toggle("hidden", !["exact", "greaterThan", "lessThan"].includes(mode));
    valuesLabel.classList.toggle("hidden", mode !== "oneOf");
    rangeMinLabel.classList.toggle("hidden", mode !== "range");
    rangeMaxLabel.classList.toggle("hidden", mode !== "range");
    const max = messageSelect.value === "PitchBend" ? 16383 : 127;
    for (const input of [valueInput, rangeMinInput, rangeMaxInput]) input.max = String(max);
    if (valuesInput) valuesInput.placeholder = `0, 1, ${max}`;
  }

  function createRule() {
    try {
      const messageType = messageSelect.value || "ControlChange";
      const max = messageType === "PitchBend" ? 16383 : 127;
      const noControllerNumber = ["PitchBend", "ChannelPressure"].includes(messageType);
      const matchingLearnedSignal = learnedSignal?.msg_type === messageType ? learnedSignal : null;
      const controller = noControllerNumber ? null : Number(controllerInput.value);
      if (!noControllerNumber && (!Number.isInteger(controller) || controller < 0 || controller > 127)) throw new Error("Controller / note number must be between 0 and 127.");
      const channelValue = channelSelect.value;
      const channel = channelValue === "" ? null : Number(channelValue);
      if (channel !== null && (!Number.isInteger(channel) || channel < 0 || channel > 15)) throw new Error("Channel must be between 1 and 16.");

      const mode = conditionSelect.value || "any";
      let valueMatch = { mode };
      if (["exact", "greaterThan", "lessThan"].includes(mode)) {
        const value = Number(valueInput.value);
        if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`Value must be an integer between 0 and ${max}.`);
        valueMatch = { mode, value };
      } else if (mode === "oneOf") {
        valueMatch = { mode, values: parseRawMidiValueList(valuesInput?.value || "", max) };
      } else if (mode === "range") {
        const min = Number(rangeMinInput.value);
        const maxValue = Number(rangeMaxInput.value);
        if (![min, maxValue].every(value => Number.isInteger(value) && value >= 0 && value <= max) || min > maxValue) throw new Error(`Range must be ordered and between 0 and ${max}.`);
        valueMatch = { mode, min, max: maxValue };
      }

      const output = structuredClone(action);
      const cooldownSeconds = Number(cooldownInput?.value || 0);
      if (!Number.isFinite(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 3600) throw new Error("Cooldown must be between 0 and 3600 seconds.");
      if (["keyChord", "keyHold"].includes(output.type) && (!Array.isArray(output.keys) || !output.keys.length)) throw new Error("Record or enter at least one keyboard key.");
      const scopeMode = scopeSelect.value || "global";
      if (scopeMode !== "global" && !applicationExecutable.trim()) throw new Error("Enter the application executable for an app-specific rule (for example, spotify.exe).");
      const scope = scopeMode === "global" ? { mode: "global" } : { mode: "application", executable: applicationExecutable.trim(), condition: scopeMode };
      const outputLabel = QUICK_ACTION_LABELS[output.type] || output.type;
      const conditionLabel = mode === "any" ? "any value"
        : mode === "oneOf" ? `values ${valueMatch.values.join(", ")}`
          : mode === "exact" ? `value ${valueMatch.value}`
            : mode === "range" ? `values ${valueMatch.min}–${valueMatch.max}`
              : `${mode === "greaterThan" ? ">" : "<"} ${valueMatch.value}`;
      const signalLabel = messageType === "ControlChange" ? `CC ${controller}`
        : messageType === "Note" ? `Note ${controller}`
          : messageType === "ProgramChange" ? `Program ${controller}`
            : messageType === "PitchBend" ? "Pitch Bend" : "Channel Pressure";
      const name = `${signalLabel} · ${conditionLabel} → ${outputLabel}`;
      onRuleAdded({
        id: `translation-${Date.now()}-${++generatedRuleSequence}`,
        name,
        enabled: true,
        input: { device_id: matchingLearnedSignal?.device_id ?? null, channel, controller, message_type: messageType, direction: "any" },
        value_match: valueMatch,
        scope,
        action: output,
        input_min: 0,
        input_max: max,
        output_min: 0,
        output_max: 1,
        curve: "linear",
        deadzone: 0,
        consume_event: consumeInput.checked,
        cooldown_ms: Math.round(cooldownSeconds * 1000)
      });
    } catch (error) {
      report(`Cannot create MIDI action: ${error.message}`, true);
    }
  }



  async function learnSignal() {
    if (typeof invoke !== "function") return report("Tauri API is unavailable.", true);
    let sessionId;
    learnButton.disabled = true;
    const originalText = learnButton.textContent;
    learnButton.textContent = "Move a control…";
    try {
      sessionId = await invoke("start_midi_learn");
      report("Move the fader, knob, or button you want to use. Waiting up to 15 seconds…");
      const started = Date.now();
      while (Date.now() - started < 15000) {
        await new Promise(resolve => window.setTimeout(resolve, 100));
        const learned = await invoke("consume_learned_control", { sessionId });
        if (learned) {
          learnedSignal = learned;
          controllerInput.value = String(learned.controller ?? 1);
          if (Number.isInteger(learned.channel)) channelSelect.value = String(learned.channel);
          if (learned.msg_type) messageSelect.value = learned.msg_type;
          updateConditionFields();
          const learnedControl = learned.msg_type === "PitchBend" ? "Pitch Bend" : learned.msg_type === "ChannelPressure" ? "Channel Pressure" : `${learned.msg_type === "ControlChange" ? "CC" : learned.msg_type} ${learned.controller}`;
          learnedLabel.textContent = `Learned ${learned.device_name || learned.device_id} · Channel ${Number(learned.channel) + 1} · ${learnedControl}. New actions will listen to this device.`;
          report("MIDI signal learned. Choose a condition and action, then add it.");
          return;
        }
      }
      await invoke("cancel_midi_learn", { sessionId });
      report("MIDI learn timed out. Check that the controller is connected and sending MIDI.", true);
    } catch (error) {
      if (sessionId !== undefined) {
        try { await invoke("cancel_midi_learn", { sessionId }); } catch { /* best effort */ }
      }
      report(`MIDI learn failed: ${error}`, true);
    } finally {
      learnButton.disabled = false;
      learnButton.textContent = originalText;
    }
  }

  for (let channel = 0; channel < 16; channel += 1) {
    const option = document.createElement("option");
    option.value = String(channel);
    option.textContent = `Channel ${channel + 1}`;
    channelSelect.append(option);
  }
  for (const type of ACTION_TYPES) {
    const option = document.createElement("option");
    option.value = type;
    option.textContent = QUICK_ACTION_LABELS[type] || type;
    actionSelect.append(option);
  }
  actionSelect.value = "keyChord";
  renderActionFields();
  renderApplicationFields();
  updateConditionFields();
  actionSelect.addEventListener("change", () => {
    action = actionDefaults(actionSelect.value);
    renderActionFields();
  });
  scopeSelect.addEventListener("change", renderApplicationFields);
  conditionSelect.addEventListener("change", updateConditionFields);
  messageSelect.addEventListener("change", () => {
    updateConditionFields();
    if (learnedSignal && learnedSignal.msg_type !== messageSelect.value) {
      learnedSignal = null;
      learnedLabel.textContent = "Message type changed. The learned device filter was cleared; learn again to target one device.";
    }
  });
  addButton.addEventListener("click", createRule);
  learnButton.addEventListener("click", learnSignal);
}
