// Reusable field widgets for the MIDI translation and modifier editors.
// Runtime capabilities are injected so this module stays independent of editor startup state.
export const ACTION_FIELDS = {
  keyChord: [["keys", "Keys (ALT+TAB or CTRL+SHIFT+S)", "keys"], ["stroke_type", "Stroke type", "keyStrokeType"], ["hold_mode", "Hold mode", "keyHoldMode"], ["hold_duration_ms", "Hold duration (seconds)", "durationSeconds"]],
  keyHold: [["keys", "Keys (ALT+TAB or CTRL+SHIFT+S)", "keys"], ["threshold", "Hold threshold (0–1)", "number"]],
  keySequence: [["steps", "Sequence steps", "keySequence"]],
  valueKeyBands: [["bands", "Value bands", "valueBands"]],
  mouseWheel: [["axis", "Axis", "axis"], ["scale", "Sensitivity", "number"]],
  mouseMove: [["mode", "Movement mode", "mouseMoveMode"], ["axis", "Axis", "axis"], ["scale", "Sensitivity", "number"]],
  mousePosition: [["axis", "Axis", "axis"]],
  mouseButton: [["button", "Mouse button", "mouseButton"], ["threshold", "Hold threshold (0–1)", "number"]],
  mouseClick: [["button", "Mouse button", "mouseButton"], ["threshold", "Click threshold (0–1)", "number"]],
  oscFloat: [["host", "OSC host", "text"], ["port", "OSC port", "number"], ["address", "OSC address", "text"]],
  midiControlChange: [["device_id", "MIDI output device", "midiOutput"], ["channel", "Output channel (0–15)", "number"], ["controller", "Output CC", "number"]],
  midiPitchBend: [["device_id", "MIDI output device", "midiOutput"], ["channel", "Output channel (0–15)", "number"]],
  midiProgramChange: [["device_id", "MIDI output device", "midiOutput"], ["channel", "Output channel (0–15)", "number"], ["program", "Program (0–127)", "number"], ["threshold", "Trigger threshold (0–1)", "number"]],
  midiSysEx: [["device_id", "MIDI output device", "midiOutput"], ["bytes", "SysEx bytes (hex, F0…F7)", "hexBytes"], ["threshold", "Trigger threshold (0–1)", "number"]],
  midiNote: [["device_id", "MIDI output device", "midiOutput"], ["channel", "Output channel (0–15)", "number"], ["note", "Note number", "number"], ["threshold", "Threshold (0–1)", "number"]],
  macro: [["binding_id", "Macro binding ID", "text"], ["threshold", "Threshold (0–1)", "number"]],
  autoHotkey: [["path", "AutoHotkey script path", "text"]],
  script: [["source", "Embedded Rhai source", "code"]],
  scriptCommand: [["executable", "Executable", "text"], ["arguments", "Arguments JSON", "json"], ["pass_value", "Pass normalized value", "boolean"], ["pass_raw_value", "Pass raw MIDI value", "boolean"]]
};
export const ACTION_TYPES = Object.keys(ACTION_FIELDS);

const MOUSE_MOVE_SCALE_DEFAULTS = { continuous: 120, step: 8, trigger: 40 };

export function updateMouseMoveMode(action, mode) {
  const previousMode = action.mode || "continuous";
  if (action.scale == null || Number(action.scale) === MOUSE_MOVE_SCALE_DEFAULTS[previousMode]) {
    action.scale = MOUSE_MOVE_SCALE_DEFAULTS[mode] ?? MOUSE_MOVE_SCALE_DEFAULTS.continuous;
  }
  action.mode = mode;
}

export function getActionEditorFields(action) {
  const fields = ACTION_FIELDS[action?.type] || [];
  if (action?.type === "mouseMove") {
    const visible = fields.map(([key, label, type]) => key === "scale"
      ? [key, action.mode === "step"
        ? "Pixels per matching MIDI event (+ right/down, − left/up)"
        : action.mode === "trigger"
          ? "Pixels per activation (+ right/down, − left/up)"
          : "Sensitivity (pixels over full fader travel)", type]
      : [key, label, type]);
    if (action.mode === "trigger") {
      visible.push(["threshold", "Trigger threshold (0–1)", "number"]);
    }
    return visible;
  }
  if (action?.type !== "keyChord") return fields;
  const visible = fields.slice(0, 2);
  if (action.stroke_type === "hold") {
    visible.push(fields[2]);
    if (action.hold_mode === "duration") visible.push(fields[3]);
  }
  return visible;
}

export function parseShortcutText(value) {
  return String(value ?? "")
    .split(/[+,]/)
    .map(key => key.trim())
    .filter(Boolean);
}

export function createEditorFieldFactory({ invoke, report }) {
  let midiOutputDevicesPromise = null;
  let midiInputDevicesPromise = null;

    function makeEditorField(labelText, value, type, onValue) {
    const wrapper = document.createElement("label");
    wrapper.style.cssText = "display:grid;gap:4px;min-width:150px;flex:1";
    const caption = document.createElement("span"); caption.textContent = labelText; wrapper.append(caption);
    let control;
    if (type === "mouseMoveMode") {
      control = document.createElement("select");
      control.dataset.role = "mouse-move-mode";
      for (const [optionValue, optionLabel] of [
        ["continuous", "Fader — proportional movement"],
        ["step", "Jog wheel / encoder — pixels per matching MIDI event"],
        ["trigger", "Button / trigger — one nudge on activation"]
      ]) {
        const option = document.createElement("option");
        option.value = optionValue;
        option.textContent = optionLabel;
        control.append(option);
      }
      control.value = value || "continuous";
      control.addEventListener("change", () => onValue(control.value));
      const help = document.createElement("small");
      help.className = "translation-field-help";
      help.textContent = control.value === "step"
        ? "Jog / encoder: move a fixed number of pixels for every matching MIDI message. Use raw values 0, 1 for right and 126, 127 for left."
        : control.value === "trigger"
          ? "Button / trigger: with Any value, move once when the normalized value crosses the threshold and rearm below it. With an exact/list/range filter, the threshold is ignored and every matching MIDI message nudges the cursor."
          : "Fader: follow changes in normalized value. Sensitivity is the total distance across the configured input range, not a 0–127 pixel limit.";
      wrapper.append(control, help);
    } else if (type === "keyStrokeType" || type === "keyHoldMode") {
      control = document.createElement("select");
      const options = type === "keyStrokeType"
        ? [["stroke", "Stroke — press and release"], ["down", "Down — press and keep held"], ["up", "Up — release the key"], ["hold", "Hold — choose a release mode"]]
        : [["match", "Match — follow the input"], ["toggle", "Toggle — trigger again to release"], ["duration", "Duration — release after a timer"]];
      for (const [optionValue, optionLabel] of options) {
        const option = document.createElement("option"); option.value = optionValue; option.textContent = optionLabel; control.append(option);
      }
      control.value = value ?? (type === "keyStrokeType" ? "stroke" : "match");
      control.addEventListener("change", () => onValue(control.value));
      const help = document.createElement("small");
      help.className = "translation-field-help";
      help.textContent = type === "keyStrokeType"
        ? "Down and Up can be used in separate rules. Hold adds Match, Toggle, and Duration behavior."
        : "Match follows the MIDI signal, Toggle latches until triggered again, Duration releases automatically.";
      wrapper.append(control, help);
    } else if (type === "durationSeconds") {
      control = document.createElement("input"); control.type = "number"; control.min = "0.001"; control.max = "3600"; control.step = "0.01";
      control.value = (Number(value ?? 100) / 1000).toString();
      control.addEventListener("change", () => onValue(Math.max(1, Math.min(3_600_000, Math.round(Number(control.value) * 1000)))));
    } else if (type === "keys") {
      control = document.createElement("input"); control.type = "text";
      control.value = Array.isArray(value) ? value.join("+") : (value ?? "");
      control.placeholder = "ALT+TAB, CTRL+SHIFT+S";
      control.addEventListener("change", () => onValue(parseShortcutText(control.value)));
    } else if (type === "optionalNumber") {
      control = document.createElement("input"); control.type = "number"; control.step = "1";
      control.value = value ?? "";
      control.addEventListener("change", () => onValue(control.value === "" ? null : Number(control.value)));
    } else if (type === "boolean") {
      control = document.createElement("input"); control.type = "checkbox"; control.checked = Boolean(value);
      control.addEventListener("change", () => onValue(control.checked));
    } else if (type === "keySequence" || type === "valueBands") {
      control = document.createElement("div");
      control.className = "translation-structured-editor";
      control.style.cssText = "display:grid;gap:8px;width:100%";
      const rows = Array.isArray(value) ? structuredClone(value) : [];
      const renderRows = () => {
        control.replaceChildren();
        rows.forEach((row, index) => {
          const line = document.createElement("div");
          line.className = "translation-structured-row";
          line.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;align-items:end;padding:8px;border:1px solid var(--border-color, #8885);border-radius:8px";
          const addInput = (captionText, val, inputType, step, update) => {
            const label = document.createElement("label"); label.style.cssText = "display:grid;gap:3px;min-width:0";
            const caption = document.createElement("span"); caption.textContent = captionText; label.append(caption);
            const input = document.createElement("input"); input.type = inputType; input.step = step || "1"; input.value = val ?? "";
            input.style.width = "100%"; input.addEventListener("change", () => update(input.value)); label.append(input); line.append(label);
          };
          if (type === "keySequence") {
            addInput(`Step ${index + 1} keys`, (row.keys || []).join("+"), "text", null, v => { row.keys = parseShortcutText(v); onValue(rows); });
            addInput("Delay after (ms; 0 = instant)", row.delay_ms ?? 0, "number", "0", v => { row.delay_ms = Number(v); onValue(rows); });
          } else {
            addInput("Minimum (0–1)", row.min ?? 0, "number", "0.01", v => { row.min = Number(v); onValue(rows); });
            addInput("Maximum (0–1)", row.max ?? 1, "number", "0.01", v => { row.max = Number(v); onValue(rows); });
            addInput("Keys", (row.keys || []).join("+"), "text", null, v => { row.keys = parseShortcutText(v); onValue(rows); });
          }
          const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary-action"; remove.textContent = "Remove";
          remove.addEventListener("click", () => { rows.splice(index, 1); onValue(rows); renderRows(); }); line.append(remove);
          control.append(line);
        });
        if (type === "keySequence") {
          const instant = document.createElement("button"); instant.type = "button"; instant.className = "secondary-action";
          instant.textContent = "Make sequence instant (set all delays to 0 ms)";
          instant.addEventListener("click", () => {
            rows.forEach(row => { row.delay_ms = 0; });
            onValue(rows);
            renderRows();
          });
          control.append(instant);
        }
        const add = document.createElement("button"); add.type = "button"; add.className = "secondary-action";
        add.dataset.role = type === "keySequence" ? "translation-add-sequence-step" : "translation-add-value-band";
        add.textContent = type === "keySequence" ? "Add sequence step" : "Add value band";
        add.addEventListener("click", () => { rows.push(type === "keySequence" ? { keys: ["SPACE"], delay_ms: 0 } : { min: 0, max: 1, keys: ["SPACE"] }); onValue(rows); renderRows(); });
        control.append(add);
      };
      renderRows();
    } else if (type === "hexBytes") {
      control = document.createElement("input"); control.type = "text";
      control.value = (Array.isArray(value) ? value : [240,125,1,247]).map(byte => Number(byte).toString(16).padStart(2,"0")).join(" ").toUpperCase();
      control.placeholder = "F0 7D 01 F7";
      control.addEventListener("change", () => {
        const tokens = control.value.trim().split(/[\s,;]+/).filter(Boolean);
        if (!tokens.every(token => /^(?:0x)?[0-9a-f]{1,2}$/i.test(token))) { control.setCustomValidity("Use hexadecimal bytes such as F0 7D 01 F7"); control.reportValidity(); return; }
        control.setCustomValidity(""); onValue(tokens.map(token => parseInt(token.replace(/^0x/i,""),16)));
      });
    } else if (type === "code") {
      control = document.createElement("textarea"); control.rows = 14; control.spellcheck = false;
      control.className = "wolf-script-editor";
      control.style.cssText = "width:100%;min-height:260px;font:13px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;tab-size:2";
      control.value = value ?? "// value is normalized 0..1; raw_value is the original MIDI integer\n";
      const help = document.createElement("small");
      help.textContent = "API: key_tap, mouse_move, mouse_position, mouse_scroll, mouse_click; MIDI: midi_cc, midi_pitch_bend, midi_program_change, midi_note_on, midi_note_off, midi_sysex; OSC: osc_float, osc_int, osc_string; plus log. MIDI/OSC calls return true on successful send. Validate checks syntax only. Test with simulated MIDI executes in dry-run mode and never sends output.";
      help.style.cssText = "display:block;opacity:.8;line-height:1.4";
      control.addEventListener("change", () => onValue(control.value));
      wrapper.append(help);
    } else if (type === "midiInput" || type === "midiOutput") {
      control = document.createElement("select");
      const selectedId = String(value ?? "");
      const placeholder = document.createElement("option");
      placeholder.value = selectedId;
      placeholder.textContent = selectedId ? `Current: ${selectedId} (refreshing devices…)` : "Select a MIDI output device…";
      control.append(placeholder);
      control.value = selectedId;
      control.addEventListener("change", () => onValue(control.value));
      if (typeof invoke === "function") {
        const devicePromise = type === "midiInput"
          ? (midiInputDevicesPromise ??= invoke("list_midi_devices").catch(error => { midiInputDevicesPromise = null; throw error; }))
          : (midiOutputDevicesPromise ??= invoke("list_midi_output_devices").catch(error => { midiOutputDevicesPromise = null; throw error; }));
        devicePromise.then(devices => {
          const rows = Array.isArray(devices) ? devices : [];
          control.replaceChildren();
          const choose = document.createElement("option"); choose.value = "";
          choose.textContent = rows.length ? "Select a MIDI output device…" : "No MIDI output devices detected";
          control.append(choose);
          rows.forEach(device => {
            const option = document.createElement("option");
            option.value = device.id;
            option.textContent = `${device.name} (${device.id})`;
            control.append(option);
          });
          if (selectedId && !rows.some(device => device.id === selectedId)) {
            const missing = document.createElement("option"); missing.value = selectedId;
            missing.textContent = `Unavailable: ${selectedId}`; control.append(missing);
          }
          control.value = selectedId;
        }).catch(error => { report(`${type === "midiInput" ? "MIDI input" : "MIDI output"} device discovery failed: ${error}`, true); });
      }
    } else if (type === "json") {
      control = document.createElement("textarea"); control.rows = 3; control.value = JSON.stringify(value ?? [], null, 2);
      control.addEventListener("change", () => { try { onValue(JSON.parse(control.value)); control.setCustomValidity(""); } catch { control.setCustomValidity("Enter valid JSON"); control.reportValidity(); } });
    } else if (["axis", "mouseButton", "messageType", "direction", "curve", "modifierCurve"].includes(type)) {
      control = document.createElement("select");
      const values = type === "axis" ? ["vertical", "horizontal"] : type === "mouseButton" ? ["left", "right", "middle", "x1", "x2"] : type === "messageType" ? ["ControlChange", "Note", "PitchBend", "ProgramChange", "ChannelPressure"] : type === "direction" ? ["any", "increase", "decrease", "change"] : type === "modifierCurve" ? ["linear", "exponential", "logarithmic"] : ["linear", "exponential", "logarithmic", "sCurve"];
      const directionLabels = {
        any: "Any incoming event (including repeats)",
        increase: "Increasing values only",
        decrease: "Decreasing values only",
        change: "Changed values only (ignores repeats)"
      };
      values.forEach(item => { const option = document.createElement("option"); option.value = item; option.textContent = type === "direction" ? directionLabels[item] : item; control.append(option); });
      control.value = value ?? values[0]; control.addEventListener("change", () => onValue(control.value));
      if (type === "direction") {
        const help = document.createElement("small");
        help.className = "translation-field-help";
        help.textContent = "Use Any incoming event for discrete value rules that must respond to repeated identical messages.";
        wrapper.append(help);
      }
    } else {
      control = document.createElement("input"); control.type = type === "number" ? "number" : "text";
      if (type === "number") { control.step = "any"; control.value = value ?? 0; }
      else control.value = Array.isArray(value) ? value.join(", ") : (value ?? "");
      control.addEventListener("change", () => onValue(type === "number" ? Number(control.value) : control.value));
    }
    if (control instanceof HTMLInputElement && control.type === "number") {
      const label = labelText.toLowerCase();
      if (label.includes("pixels per matching midi event") || label.includes("pixels per activation") || label.includes("sensitivity (pixels over full fader travel)")) { control.min = "-100000"; control.max = "100000"; control.step = "1"; }
      else if (label.includes("input min") || label.includes("input max")) { control.min = "0"; control.max = "16383"; control.step = "1"; }
      else if (label.includes("channel")) { control.min = "0"; control.max = "15"; control.step = "1"; }
      else if (label.includes("controller") || label.includes("program") || label.includes("note number") || label.includes("output cc")) { control.min = "0"; control.max = "127"; control.step = "1"; }
      else if (label.includes("threshold") || label.includes("output min") || label.includes("output max") || label.includes("deadzone") || label.includes("minimum (0–1)") || label.includes("maximum (0–1)")) { control.min = "0"; control.max = "1"; control.step = "0.01"; }
      else if (label.includes("port")) { control.min = "1"; control.max = "65535"; control.step = "1"; }
    }
    control.style.cssText = "width:100%;min-width:0"; wrapper.append(control);
    if (type === "text" && labelText.toLowerCase().includes("application executable")) {
      const actions = document.createElement("div"); actions.style.cssText = "display:flex;gap:6px;flex-wrap:wrap";
      const browse = document.createElement("button"); browse.type = "button"; browse.className = "secondary-action"; browse.textContent = "Browse…";
      browse.addEventListener("click", async () => {
        try {
          const picked = await invoke("pick_executable_path");
          if (picked?.path) { control.value = picked.path; onValue(picked.path); }
        } catch (error) { report(`Application selection failed: ${error}`, true); }
      });
      const detect = document.createElement("button"); detect.type = "button"; detect.className = "secondary-action"; detect.textContent = "Check running";
      detect.addEventListener("click", async () => {
        const executable = control.value.trim();
        if (!executable) return report("Choose an executable first.", true);
        try { const running = await invoke("is_application_running", { executable }); report(running ? `${executable} is running.` : `${executable} is not running.`); }
        catch (error) { report(`Process detection failed: ${error}`, true); }
      });
      actions.append(browse, detect); wrapper.append(actions);
    }
    if (type === "keys") {
      const record = document.createElement("button");
      record.type = "button"; record.className = "secondary-action"; record.textContent = "Record shortcut";
      record.addEventListener("click", () => {
        record.textContent = "Press the shortcut…";
        record.disabled = true;
        const finish = (event) => {
          if (event.type !== "keydown") return;
          event.preventDefault(); event.stopPropagation();
          const modifierKeys = [];
          if (event.ctrlKey && event.key !== "Control") modifierKeys.push("CTRL");
          if (event.altKey && event.key !== "Alt") modifierKeys.push("ALT");
          if (event.shiftKey && event.key !== "Shift") modifierKeys.push("SHIFT");
          if (event.metaKey && event.key !== "Meta") modifierKeys.push("WIN");
          const aliases = { " ": "SPACE", "ArrowUp": "UP", "ArrowDown": "DOWN", "ArrowLeft": "LEFT", "ArrowRight": "RIGHT", "Escape": "ESC", "Enter": "ENTER", "Backspace": "BACKSPACE", "Delete": "DELETE", "Tab": "TAB" };
          const key = aliases[event.key] || (event.key.length === 1 ? event.key.toUpperCase() : event.key.toUpperCase());
          if (["CONTROL", "ALT", "SHIFT", "META"].includes(key)) return;
          const chord = [...modifierKeys, key].join("+");
          control.value = chord; onValue(parseShortcutText(chord));
          document.removeEventListener("keydown", finish, true);
          record.disabled = false; record.textContent = "Record shortcut";
        };
        document.addEventListener("keydown", finish, true);
      });
      wrapper.append(record);
      const altTab = document.createElement("button"); altTab.type = "button"; altTab.className = "secondary-action"; altTab.textContent = "Use Alt+Tab";
      altTab.addEventListener("click", () => { control.value = "ALT+TAB"; onValue(["ALT", "TAB"]); });
      wrapper.append(altTab);
      const captureHelp = document.createElement("small"); captureHelp.className = "translation-field-help";
      captureHelp.textContent = "Windows reserves Alt+Tab for app switching, so shortcut recording may not capture it. Type ALT+TAB or use the preset.";
      wrapper.append(captureHelp);
    }
    return wrapper;
  }
  return makeEditorField;
}
