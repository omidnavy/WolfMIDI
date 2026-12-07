import { t } from "../../app/i18n.js";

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
      data1Label.textContent = type === "programChange" ? t("translations.outputTest.program")
        : type === "note" ? t("translations.outputTest.noteNumber") : t("translations.outputTest.controller");
    }
    if (data2Label) {
      data2Label.textContent = type === "pitchBend" ? t("translations.outputTest.pitchValue")
        : type === "note" ? t("translations.outputTest.velocity") : t("translations.outputTest.value");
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
      option.textContent = t("translations.outputTest.apiUnavailable");
      deviceSelect.append(option);
      if (status) status.textContent = t("translations.outputTest.desktopOnly");
      sendButton.disabled = true;
      return;
    }

    const refresh = get("translations-output-test-refresh");
    if (refresh) refresh.disabled = true;
    if (status) status.textContent = t("translations.outputTest.refreshing");
    try {
      const devices = await invoke("list_midi_output_devices");
      const rows = Array.isArray(devices) ? devices : [];
      const previous = deviceSelect.value;
      deviceSelect.replaceChildren();
      const placeholder = documentRef.createElement("option");
      placeholder.value = "";
      placeholder.textContent = rows.length ? t("translations.outputTest.selectDevice") : t("translations.outputTest.noDevices");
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
          ? t(rows.length === 1 ? "translations.outputTest.oneDeviceAvailable" : "translations.outputTest.manyDevicesAvailable", { count: rows.length })
          : t("translations.outputTest.noDevicesRefresh");
      }
    } catch (error) {
      deviceSelect.replaceChildren();
      const option = documentRef.createElement("option");
      option.value = "";
      option.textContent = t("translations.outputTest.couldNotLoad");
      deviceSelect.append(option);
      if (status) status.textContent = t("translations.outputTest.discoveryFailed", { error: String(error) });
    } finally {
      if (refresh) refresh.disabled = false;
      sendButton.disabled = !deviceSelect.value;
    }
  }

  async function sendTest() {
    const deviceId = deviceSelect.value;
    const messageType = typeSelect.value;
    if (!deviceId) {
      if (status) status.textContent = t("translations.outputTest.selectFirst");
      return;
    }
    if (messageType === "systemExclusive" && !windowRef.confirm(t("translations.outputTest.sysexConfirm"))) return;

    const number = id => Number(get(id)?.value);
    const channel = number("translations-output-test-channel");
    const data1 = number("translations-output-test-data1");
    const data2 = number("translations-output-test-data2");
    const durationMs = number("translations-output-test-duration");
    const sysexHex = get("translations-output-test-sysex")?.value || "";
    sendButton.disabled = true;
    if (status) status.textContent = t("translations.outputTest.sending");
    try {
      const deviceName = await invoke("test_midi_output", {
        request: {
          deviceId,
          messageType,
          channel,
          data1,
          data2,
          durationMs,
          sysexHex
        }
      });
      if (status) {
        const messageLabels = {
          controlChange: t("translations.outputTest.typeControlChange"),
          pitchBend: t("translations.outputTest.typePitchBend"),
          programChange: t("translations.outputTest.typeProgramChange"),
          note: t("translations.outputTest.typeNote"),
          systemExclusive: t("translations.outputTest.typeSystemExclusive")
        };
        status.textContent = t("translations.outputTest.sent", {
          message: messageLabels[messageType] || t("translations.outputTest.messageType"),
          device: deviceName
        });
      }
    } catch (error) {
      if (status) status.textContent = t("translations.outputTest.sendFailed", { error: String(error) });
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
