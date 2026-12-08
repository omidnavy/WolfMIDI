/** Wire the built-in MIDI Action templates and embedded-script tools.
 * Kept outside editor.js so the editor remains comfortably within its
 * architecture size budget while the examples stay independently testable.
 */
export function initializeTranslationExamples({
  invoke,
  report,
  appendExample,
  parseCurrentTranslations,
  selectedSelect,
  documentRef = document,
}) {
  const emptyButton = documentRef.getElementById("translations-add-empty");
  const exampleButton = documentRef.getElementById("translations-add-example");
  const mouseButton = documentRef.getElementById("translations-add-mouse");
  const mousePositionButton = documentRef.getElementById("translations-add-mouse-position");
  const scriptButton = documentRef.getElementById("translations-add-script");
  const embeddedScriptButton = documentRef.getElementById("translations-add-embedded-script");
  const validateScriptButton = documentRef.getElementById("translations-test-script");
  const runScriptTestButton = documentRef.getElementById("translations-run-script-test");
  const midiButton = documentRef.getElementById("translations-add-midi");
  const programButton = documentRef.getElementById("translations-add-program");
  const sysexButton = documentRef.getElementById("translations-add-sysex");
  const oscButton = documentRef.getElementById("translations-add-osc");
  const appButton = documentRef.getElementById("translations-add-app");
  const keyHoldButton = documentRef.getElementById("translations-add-keyhold");

  emptyButton?.addEventListener("click", () => {
    void appendExample({
      id: `translation-${Date.now()}`, name: "New translation", enabled: true,
      input: { device_id: null, channel: null, controller: null, message_type: "ControlChange", direction: "any" },
      scope: { mode: "global" }, action: { type: "keyChord", keys: ["SPACE"] },
      input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
    }, "Created a new translation. Configure its input, activation scope, and action.", { deferSave: true });
  });
  exampleButton?.addEventListener("click", () => appendExample({
    id: `fader-${Date.now()}`, name: "Fader → keyboard bands", enabled: true,
    input: { device_id: null, channel: null, controller: 7, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "valueKeyBands", bands: [
      { min: 0.0, max: 0.33, keys: ["LEFT"] },
      { min: 0.34, max: 0.66, keys: ["SPACE"] },
      { min: 0.67, max: 1.0, keys: ["RIGHT"] }
    ] }, input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted a value-aware fader example. Review it, then save."));

  mousePositionButton?.addEventListener("click", () => {
    const stamp = Date.now();
    const base = (controller, axis, name) => ({
      id: `mouse-position-${axis}-${stamp}`, name, enabled: true,
      input: { device_id: null, channel: null, controller, message_type: "ControlChange", direction: "any" },
      scope: { mode: "global" }, action: { type: "mousePosition", axis },
      input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
    });
    appendExample(base(16, "horizontal", "Fader → absolute mouse X"), "Inserted absolute horizontal cursor control. Add a second rule for vertical control.");
    appendExample(base(17, "vertical", "Fader → absolute mouse Y"), "Inserted absolute vertical cursor control. Move CC 17 to control the cursor's Y position.");
  });

  mouseButton?.addEventListener("click", () => appendExample({
    id: `mouse-${Date.now()}`, name: "Fader → horizontal mouse movement", enabled: true,
    input: { device_id: null, channel: null, controller: 8, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "mouseMove", axis: "horizontal", scale: 1200 },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted relative mouse movement. Adjust scale to control sensitivity."));

  scriptButton?.addEventListener("click", () => appendExample({
    id: `script-${Date.now()}`, name: "Fader → script argument", enabled: true,
    input: { device_id: null, channel: null, controller: 9, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "scriptCommand", executable: "C:\\Scripts\\handle-midi.exe", arguments: [], pass_value: true, pass_raw_value: true },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted a script mapping. Set executable to your trusted script runner or program."));

  embeddedScriptButton?.addEventListener("click", () => appendExample({
    id: `embedded-script-${Date.now()}`, name: "Fader → embedded Wolf script", enabled: true,
    input: { device_id: null, channel: null, controller: 9, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "script", source: 'if has_previous && value > 0.75 && previous_value <= 0.75 {\n  key_tap("CTRL+SHIFT+S");\n}\n' },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted an embedded Wolf script. Edit the action.source field with Rhai code, then save."));

  validateScriptButton?.addEventListener("click", async () => {
    if (typeof invoke !== "function") return report("Tauri API is unavailable.", true);
    let translations;
    try { translations = parseCurrentTranslations(); }
    catch (error) { return report(`Fix translation JSON first: ${error.message}`, true); }
    const index = Number(selectedSelect?.value);
    const rule = Number.isInteger(index) && index >= 0 ? translations[index] : null;
    if (!rule || rule.action?.type !== "script") return report("Select a translation whose action type is script.", true);
    validateScriptButton.disabled = true;
    try {
      await invoke("validate_embedded_script", { source: String(rule.action.source ?? "") });
      report(`Script syntax is valid for “${rule.name || rule.id}”. It was not executed.`);
    } catch (error) { report(`Script validation failed: ${error}`, true); }
    finally { validateScriptButton.disabled = false; }
  });

  runScriptTestButton?.addEventListener("click", async () => {
    if (typeof invoke !== "function") return report("Tauri API is unavailable.", true);
    let translations;
    try { translations = parseCurrentTranslations(); }
    catch (error) { return report(`Fix translation JSON first: ${error.message}`, true); }
    const index = Number(selectedSelect?.value);
    const rule = Number.isInteger(index) && index >= 0 ? translations[index] : null;
    if (!rule || rule.action?.type !== "script") return report("Select a translation whose action type is script.", true);
    runScriptTestButton.disabled = true;
    try {
      const result = await invoke("test_embedded_script", {
        source: String(rule.action.source ?? ""),
        value: Number(documentRef.getElementById("translation-sim-value")?.value ?? 0.75),
        previousValue: documentRef.getElementById("translation-sim-previous")?.value === "" ? null : Number(documentRef.getElementById("translation-sim-previous")?.value ?? 0.5),
        rawValue: Number(documentRef.getElementById("translation-sim-raw")?.value ?? 96),
        channel: Number(documentRef.getElementById("translation-sim-channel")?.value ?? (Number.isInteger(rule.input?.channel) ? rule.input.channel : 0)),
        controller: Number(documentRef.getElementById("translation-sim-controller")?.value ?? (Number.isInteger(rule.input?.controller) ? rule.input.controller : 0)),
        deviceId: String(documentRef.getElementById("translation-sim-device")?.value ?? "simulated-midi-input"),
        translationId: String(rule.id ?? "simulated-translation")
      });
      report(result);
    } catch (error) { report(`Simulated script test failed: ${error}`, true); }
    finally { runScriptTestButton.disabled = false; }
  });

  midiButton?.addEventListener("click", () => appendExample({
    id: `midi-out-${Date.now()}`, name: "Fader → MIDI CC output", enabled: true,
    input: { device_id: null, channel: null, controller: 11, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "midiControlChange", device_id: "midi:0", channel: 0, controller: 1 },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted MIDI CC output. Set device_id to the MIDI output port ID from WolfMIDI."));

  programButton?.addEventListener("click", () => appendExample({
    id: `program-${Date.now()}`, name: "Fader threshold → MIDI Program Change", enabled: true,
    input: { device_id: null, channel: null, controller: 14, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "midiProgramChange", device_id: "midi:0", channel: 0, program: 0, threshold: 0.5 },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted a threshold-triggered Program Change. Set the output port and program number."));

  sysexButton?.addEventListener("click", () => appendExample({
    id: `sysex-${Date.now()}`, name: "Fader threshold → MIDI SysEx", enabled: true,
    input: { device_id: null, channel: null, controller: 15, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "midiSysEx", device_id: "midi:0", bytes: [240, 125, 1, 247], threshold: 0.5 },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted a threshold-triggered SysEx packet. Replace the example bytes with the packet required by your device."));

  oscButton?.addEventListener("click", () => appendExample({
    id: `osc-out-${Date.now()}`, name: "Fader → OSC float", enabled: true,
    input: { device_id: null, channel: null, controller: 12, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "oscFloat", host: "127.0.0.1", port: 9000, address: "/wolfmidi/fader" },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted OSC float output. Set the receiver host, port, and address."));

  keyHoldButton?.addEventListener("click", () => appendExample({
    id: `hold-${Date.now()}`, name: "Fader → hold Ctrl+Space", enabled: true,
    input: { device_id: null, channel: null, controller: 13, message_type: "ControlChange", direction: "any" },
    scope: { mode: "global" }, action: { type: "keyHold", keys: ["CTRL", "SPACE"], threshold: 0.5 },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted a held-key mapping. The chord is released when the fader drops below threshold or the rule/profile deactivates."));

  appButton?.addEventListener("click", () => appendExample({
    id: `app-${Date.now()}`, name: "Only while application is running", enabled: true,
    input: { device_id: null, channel: null, controller: 10, message_type: "ControlChange", direction: "any" },
    scope: { mode: "application", executable: "notepad.exe", condition: "running" },
    action: { type: "valueKeyBands", bands: [ { min: 0, max: 1, keys: ["SPACE"] } ] },
    input_min: 0, input_max: 127, output_min: 0, output_max: 1, curve: "linear", deadzone: 0
  }, "Inserted a Windows process-running example. Change the executable name to your target app."));
}
