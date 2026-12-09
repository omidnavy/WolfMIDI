import { QUICK_ACTION_LABELS } from "./quick-builder.js";

function describeDryRunAction(action, value) {
  const type = action?.type || "unknown";
  const keys = Array.isArray(action?.keys) ? action.keys.join(" + ") : "";
  switch (type) {
    case "keyChord": return `Keyboard ${action.stroke_type || "stroke"}: ${keys || "(no keys configured)"}${action.stroke_type === "hold" ? ` · ${action.hold_mode || "match"}${action.hold_mode === "duration" ? ` for ${(Number(action.hold_duration_ms ?? 100) / 1000).toFixed(2)}s` : ""}` : ""}`;
    case "keyHold": return `Hold ${keys || "(no keys configured)"} at threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "keySequence": return `Key sequence: ${(action.steps || []).length} step(s)`;
    case "valueKeyBands": return `Value bands: ${(action.bands || []).length} band(s), mapped value ${value.toFixed(4)}`;
    case "mouseWheel": return `Mouse wheel ${action.axis || "vertical"}, scale ${action.scale ?? 120}, mapped value ${value.toFixed(4)}`;
    case "mouseMove": return action.mode === "step"
      ? `Mouse move ${action.axis || "horizontal"}, ${action.scale ?? 8} px per matching MIDI event`
      : action.mode === "trigger"
        ? `Mouse nudge ${action.axis || "horizontal"}, ${action.scale ?? 40} px when value crosses ${Number(action.threshold ?? 0.5).toFixed(2)}`
        : `Mouse move ${action.axis || "horizontal"}, ${action.scale ?? 120} px over full fader travel, mapped value ${value.toFixed(4)}`;
    case "mousePosition": return `Absolute mouse ${action.axis || "horizontal"} position: ${(value * 100).toFixed(2)}%`;
    case "mouseButton": return `Mouse ${action.button || "left"} hold, threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "mouseClick": return `Mouse ${action.button || "left"} click, threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "oscFloat": return `OSC float ${action.host || "127.0.0.1"}:${action.port || 9000}${action.address || "/"} = ${value.toFixed(4)}`;
    case "midiControlChange": return `MIDI CC ${action.controller ?? 1}, channel ${(Number(action.channel ?? 0) + 1)}, device ${action.device_id || "(unset)"}, value ${Math.round(value * 127)}`;
    case "midiPitchBend": return `MIDI pitch bend, channel ${(Number(action.channel ?? 0) + 1)}, device ${action.device_id || "(unset)"}, value ${Math.round(value * 16383)}`;
    case "midiProgramChange": return `MIDI Program Change ${action.program ?? 0}, threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "midiSysEx": return `MIDI SysEx ${(action.bytes || []).length} byte(s), threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "midiNote": return `MIDI note ${action.note ?? 60}, channel ${(Number(action.channel ?? 0) + 1)}, threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "macro": return `Macro ${action.binding_id || "(unset)"}, threshold ${Number(action.threshold ?? 0.5).toFixed(3)}`;
    case "script": return `Embedded Rhai script (${String(action.source || "").length} characters); use the dry-run script simulator`;
    case "scriptCommand": return `External command ${action.executable || "(unset)"}; not launched by preview`;
    case "autoHotkey": return `AutoHotkey file ${action.path || "(unset)"}; not launched by preview`;
    default: return `${type}; no preview formatter is available`;
  }
}

export function getTranslationPreview(rule) {
  const inputSummary = ["PitchBend", "ChannelPressure"].includes(rule.input?.message_type)
    ? `${rule.input.message_type === "PitchBend" ? "Pitch Bend" : "Channel Pressure"} · Ch ${rule.input?.channel == null ? "any" : Number(rule.input.channel) + 1}`
    : `${rule.input?.message_type === "ControlChange" ? "CC" : rule.input?.message_type || "MIDI"} ${rule.input?.controller ?? "any"} · Ch ${rule.input?.channel == null ? "any" : Number(rule.input.channel) + 1}`;
  const simulatedRaw = Number(document.getElementById("translation-sim-raw")?.value ?? 96);
  const inputMin = Number(rule.input_min ?? 0), inputMax = Number(rule.input_max ?? 127);
  const scale14 = simulatedRaw > 127 && inputMax <= 127 ? 16383 / 127 : 1;
  const configuredMin = inputMin * scale14, configuredMax = inputMax * scale14;
  const lo = Math.min(configuredMin, configuredMax), hi = Math.max(configuredMin, configuredMax);
  let x = hi <= lo ? 0 : Math.max(0, Math.min(1, (simulatedRaw - lo) / (hi - lo)));
  const deadzone = Math.max(0, Math.min(0.99, Number(rule.deadzone ?? 0)));
  x = x <= deadzone ? 0 : Math.max(0, Math.min(1, (x - deadzone) / (1 - deadzone)));
  if (rule.curve === "exponential") x *= x;
  else if (rule.curve === "logarithmic") x = Math.log1p(9 * x) / Math.log(10);
  else if (rule.curve === "sCurve") x = x * x * (3 - 2 * x);
  const mapped = Math.max(0, Math.min(1, Number(rule.output_min ?? 0) + (Number(rule.output_max ?? 1) - Number(rule.output_min ?? 0)) * x));
  const condition = rule.value_match && rule.value_match.mode !== "any" ? ` · condition ${rule.value_match.mode} ${JSON.stringify(rule.value_match)}` : "";
  const consume = rule.consume_event === true ? " · consumes event after action" : "";
  return `Dry-run preview: ${inputSummary} · raw ${simulatedRaw}${condition} → normalized ${mapped.toFixed(4)} → ${describeDryRunAction(rule.action, mapped)}${consume}. This preview never sends output or launches processes.`;
}

export function validateTranslationForEditor(rule) {
  const issues = [];
  if (!String(rule.id || "").trim()) issues.push("Rule ID is required.");
  if (!String(rule.name || "").trim()) issues.push("Name is required.");
  const cooldownMs = Number(rule.cooldown_ms ?? 0);
  if (!Number.isInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 3_600_000) issues.push("Cooldown must be between 0 and 3600 seconds.");
  if (!rule.input || !rule.action) issues.push("Input and output action are required.");
  if (rule.action?.type === "mouseMove") {
    const scale = Number(rule.action.scale ?? 120);
    if (!Number.isFinite(scale) || Math.abs(scale) > 100000) issues.push("Mouse movement distance must be finite and within ±100000 pixels.");
    if (rule.action.mode === "step" && (!rule.value_match || rule.value_match.mode === "any")) {
      issues.push("Jog / encoder mouse movement needs a raw MIDI value condition (for example, 0, 1 or 126, 127).");
    }
    if (rule.action.mode === "trigger") {
      const threshold = Number(rule.action.threshold ?? 0.5);
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) issues.push("Mouse movement trigger threshold must be within 0–1.");
    }
  }
  const min = Number(rule.input_min ?? 0), max = Number(rule.input_max ?? 127);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max > 16383 || min > max) issues.push("Input range must be ordered within 0–16383.");
  const outMin = Number(rule.output_min ?? 0), outMax = Number(rule.output_max ?? 1);
  if (![outMin, outMax].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) issues.push("Output range must be within 0–1.");
  const deadzone = Number(rule.deadzone ?? 0);
  if (!Number.isFinite(deadzone) || deadzone < 0 || deadzone > 0.99) issues.push("Deadzone must be within 0–0.99.");
  if (rule.input?.channel != null && (rule.input.channel < 0 || rule.input.channel > 15)) issues.push("Input channel must be 0–15.");
  if (rule.input?.controller != null && (rule.input.controller < 0 || rule.input.controller > 127)) issues.push("Input controller/note must be 0–127.");
  const valueMatch = rule.value_match ?? { mode: "any" };
  if (!valueMatch || typeof valueMatch !== "object" || !["any", "exact", "oneOf", "range", "greaterThan", "lessThan"].includes(valueMatch.mode)) issues.push("Raw MIDI value condition must use a supported mode.");
  else {
    const matchValues = valueMatch.mode === "range" ? [valueMatch.min, valueMatch.max]
      : valueMatch.mode === "oneOf" ? valueMatch.values
        : valueMatch.mode === "any" ? [] : [valueMatch.value];
    if (!Array.isArray(matchValues) || matchValues.some(value => !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 16383)) issues.push("Raw MIDI value condition must use integers from 0–16383.");
    if (valueMatch.mode === "oneOf" && (!Array.isArray(matchValues) || matchValues.length < 1 || matchValues.length > 256 || new Set(matchValues.map(Number)).size !== matchValues.length)) issues.push("Value list must contain 1–256 unique values.");
    if (valueMatch.mode === "range" && Number(valueMatch.min) > Number(valueMatch.max)) issues.push("Raw MIDI value range minimum cannot exceed maximum.");
  }
  if (rule.scope?.mode === "application" && !String(rule.scope.executable || "").trim()) issues.push("Application executable is required.");
  if (["keyChord", "keyHold"].includes(rule.action?.type) && !(rule.action.keys || []).length) issues.push("At least one key is required.");
  if (rule.action?.type === "keyChord" && rule.action.stroke_type === "hold" && rule.action.hold_mode === "duration") {
    const duration = Number(rule.action.hold_duration_ms ?? 100);
    if (!Number.isInteger(duration) || duration < 1 || duration > 3_600_000) issues.push("Keyboard hold duration must be between 0.001 and 3600 seconds.");
  }
  if (rule.action?.type === "keySequence" && !(rule.action.steps || []).length) issues.push("Add at least one sequence step.");
  if (rule.action?.type === "valueKeyBands" && !(rule.action.bands || []).length) issues.push("Add at least one value band.");
  return issues;
}

export function getRuleSummary(rule) {
  const input = rule.input || {};
  const message = input.message_type === "ControlChange" ? "CC" : input.message_type || "MIDI";
  const signal = ["PitchBend", "ChannelPressure"].includes(input.message_type)
    ? `${input.message_type === "PitchBend" ? "Pitch Bend" : "Channel Pressure"} · ${input.channel == null ? "any channel" : `channel ${Number(input.channel) + 1}`}`
    : `${message} ${input.controller ?? "any"} · ${input.channel == null ? "any channel" : `channel ${Number(input.channel) + 1}`}`;
  const match = rule.value_match || { mode: "any" };
  const condition = match.mode === "exact" ? `= ${match.value}`
    : match.mode === "oneOf" ? `is one of ${Array.isArray(match.values) ? match.values.join(", ") : "(invalid list)"}`
      : match.mode === "range" ? `${match.min}–${match.max}`
        : match.mode === "greaterThan" ? `> ${match.value}`
          : match.mode === "lessThan" ? `< ${match.value}` : "any value";
  const action = rule.action || {};
  const keys = Array.isArray(action.keys) ? action.keys.join(" + ") : "";
  const actionLabel = action.type === "keyChord" ? `${({ stroke: "Tap", down: "Key down", up: "Key up", hold: `Hold${action.hold_mode ? ` (${action.hold_mode})` : ""}` })[action.stroke_type || "stroke"] || "Tap"} ${keys || "(no key)"}${action.stroke_type === "hold" && action.hold_mode === "duration" ? ` for ${(Number(action.hold_duration_ms ?? 100) / 1000).toFixed(2)}s` : ""}`
    : action.type === "keyHold" ? `Hold ${keys || "(no key)"}`
      : QUICK_ACTION_LABELS[action.type] || action.type || "No action";
  const source = input.device_id ? ` · ${input.device_id}` : " · any device";
  const scope = rule.scope?.mode === "application"
    ? ` · ${rule.scope.condition || "focused"}: ${rule.scope.executable || "(no app selected)"}`
    : " · everywhere";
  const eventMode = match.mode === "any" ? "" : " · every matching MIDI message (repeats included)";
  const cooldown = Number(rule.cooldown_ms ?? 0) > 0 ? ` · ${Number(rule.cooldown_ms) / 1000}s cooldown` : "";
  return `${signal} · ${condition} → ${actionLabel}${source}${scope}${eventMode}${cooldown}${rule.consume_event === true ? " · stops later bindings" : ""}`;
}

