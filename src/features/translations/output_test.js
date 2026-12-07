export function initializeMidiOutputTester({ invoke, windowRef = window, documentRef = document }) {
  const deviceSelect = documentRef.getElementById("translations-output-test-device");
  const typeSelect = documentRef.getElementById("translations-output-test-type");
  const sendButton = documentRef.getElementById("translations-output-test-send");
  const status = documentRef.getElementById("translations-output-test-status");
  if (!deviceSelect || !typeSelect || !sendButton) return;

  const get = id => documentRef.getElementById(id);
  const setVisible = (id, visible) => get(id)?.classList.toggle("hidden", !visible);

  function updateFields() {
    const type = typeSelect.value;
    setVisible("translations-output-test-channel-field", type !== "systemExclusive");
    setVisible("translations-output-test-data1-field", ["controlChange", "programChange", "note"].includes(type));
    setVisible("translations-output-test-data2-field", ["controlChange", "pitchBend", "note"].includes(type));
    setVisible("translations-output-test-duration-field", type === "note");
    setVisible("translations-output-test-sysex-field", type === "systemExclusive");

    const data1Label = get("translations-output-test-data1-label");
    const data2Label = get("translations-output-test-data2-label");
    const data2 = get("translations-output-test-data2");
    if (data1Label) {
      data1Label.textContent = type === "programChange" ? "Program (0–127)"
        : type === "note" ? "Note number (0–127)" : "Controller (0–127)";
    }
    if (data2Label) {
      data2Label.textContent = type === "pitchBend" ? "14-bit pitch value (0–16383)"
        : type === "note" ? "Velocity (1–127)" : "Value (0–127)";
    }
    if (data2) {
      const min = type === "note" ? 1 : 0;
      const max = type === "pitchBend" ? 16383 : 127;
      let nextValue = Number(data2.value);
      if (!Number.isFinite(nextValue)) nextValue = type === "pitchBend" ? 8192 : (type === "note" ? 100 : 64);
      if (type === "pitchBend" && nextValue <= 127) nextValue = 8192;
      if (type === "note" && nextValue === 0) nextValue = 100;
      data2.min = String(min);
      data2.max = String(max);
      data2.value = String(Math.max(min, Math.min(max, nextValue)));
    }
  }

  async function loadDevices() {
    if (typeof invoke !== "function") {
      deviceSelect.replaceChildren();
      const option = documentRef.createElement("option");
      option.value = "";
      option.textContent = "MIDI output API is unavailable";
      deviceSelect.append(option);
      if (status) status.textContent = "MIDI output testing is available only in the desktop app.";
      sendButton.disabled = true;
      return;
    }

    const refresh = get("translations-output-test-refresh");
    if (refresh) refresh.disabled = true;
    if (status) status.textContent = "Refreshing MIDI output devices…";
    try {
      const devices = await invoke("list_midi_output_devices");
      const rows = Array.isArray(devices) ? devices : [];
      const previous = deviceSelect.value;
      deviceSelect.replaceChildren();
      const placeholder = documentRef.createElement("option");
      placeholder.value = "";
      placeholder.textContent = rows.length ? "Select a MIDI output…" : "No MIDI output devices detected";
      deviceSelect.append(placeholder);
      rows.forEach(device => {
        const option = documentRef.createElement("option");
        option.value = device.id;
        option.textContent = device.name + " (" + device.id + ")";
        deviceSelect.append(option);
      });
      deviceSelect.value = rows.some(device => device.id === previous) ? previous : "";
      if (status) {
        status.textContent = rows.length
          ? rows.length + " MIDI output device" + (rows.length === 1 ? "" : "s") + " available."
          : "No MIDI output devices detected. Connect one and refresh.";
      }
    } catch (error) {
      deviceSelect.replaceChildren();
      const option = documentRef.createElement("option");
      option.value = "";
      option.textContent = "Could not load MIDI outputs";
      deviceSelect.append(option);
      if (status) status.textContent = "MIDI output discovery failed: " + error;
    } finally {
      if (refresh) refresh.disabled = false;
      sendButton.disabled = !deviceSelect.value;
    }
  }

  async function sendTest() {
    const deviceId = deviceSelect.value;
    const messageType = typeSelect.value;
    if (!deviceId) {
      if (status) status.textContent = "Select a MIDI output device first.";
      return;
    }
    if (messageType === "systemExclusive" && !windowRef.confirm(
      "Send this SysEx packet to the selected device? SysEx messages may change the receiving hardware's settings or state."
    )) return;

    const number = id => Number(get(id)?.value);
    const channel = number("translations-output-test-channel");
    const data1 = number("translations-output-test-data1");
    const data2 = number("translations-output-test-data2");
    const durationMs = number("translations-output-test-duration");
    const sysexHex = get("translations-output-test-sysex")?.value || "";
    sendButton.disabled = true;
    if (status) status.textContent = "Sending test message…";
    try {
      const message = await invoke("test_midi_output", {
        deviceId,
        messageType,
        channel,
        data1,
        data2,
        durationMs,
        sysexHex
      });
      if (status) status.textContent = message;
    } catch (error) {
      if (status) status.textContent = "MIDI output test failed: " + error;
    } finally {
      sendButton.disabled = !deviceSelect.value;
    }
  }

  get("translations-output-test-refresh")?.addEventListener("click", () => { void loadDevices(); });
  typeSelect.addEventListener("change", updateFields);
  deviceSelect.addEventListener("change", () => { sendButton.disabled = !deviceSelect.value; });
  sendButton.addEventListener("click", () => { void sendTest(); });
  updateFields();
  void loadDevices();
}
