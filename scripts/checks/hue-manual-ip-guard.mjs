import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ui } from "../../src-tauri/builtin_plugins/hue/src/protocol.js";
import { createDiscovery } from "../../src-tauri/builtin_plugins/hue/src/discovery.js";

const previousUi = {
  bridgeIpInput: ui.bridgeIpInput,
  autoConnectInput: ui.autoConnectInput,
  pairActionBtn: ui.pairActionBtn,
  bridgeSetupSection: ui.bridgeSetupSection,
  modeTabsRow: ui.modeTabsRow,
  discoverySection: ui.discoverySection,
  manualIpRow: ui.manualIpRow,
  refreshBtn: ui.refreshBtn,
  modeDiscoveryBtn: ui.modeDiscoveryBtn,
  modeManualBtn: ui.modeManualBtn,
  pairedSummarySection: ui.pairedSummarySection,
  pairedSummaryText: ui.pairedSummaryText,
  bridgeList: ui.bridgeList,
  discoveryState: ui.discoveryState,
};

try {
  const state = {
    bridgeIp: "127.0.0.1:41259",
    username: "",
    autoConnect: false,
    selectedBridgeIp: "127.0.0.1:41259",
    manualBridgeIpDirty: true,
    bridgeInputMode: "manual",
    manualConnectRequested: false,
    connected: false,
    connecting: false,
    discoveredBridges: [],
    discovering: false,
  };

  ui.bridgeIpInput = { value: "127.0.0.1:50001", disabled: false };
  for (const key of Object.keys(previousUi)) {
    if (key !== "bridgeIpInput") ui[key] = null;
  }

  const discovery = createDiscovery({
    ctx: { profile: { get: () => ({}), set: async () => {} } },
    resetReconnectBackoff() {},
    state,
  });

  // A stale profile notification must not replace a manual address being edited.
  discovery.applyProfileSettings({
    bridge_ip: "127.0.0.1:41259",
    username: "",
    auto_connect: false,
  });
  assert.equal(ui.bridgeIpInput.value, "127.0.0.1:50001");
  assert.equal(state.selectedBridgeIp, "127.0.0.1:50001");
  assert.equal(discovery.effectiveBridgeIp(), "127.0.0.1:50001");

  // Leaving Manual IP mode restores normal profile-driven field refreshes.
  discovery.setBridgeInputMode("discovery");
  discovery.applyProfileSettings({
    bridge_ip: "192.168.1.20",
    username: "",
    auto_connect: false,
  });
  assert.equal(ui.bridgeIpInput.value, "192.168.1.20");

  const bundledPlugin = await readFile(
    new URL("../../src-tauri/builtin_plugins/hue/plugin.mjs", import.meta.url),
    "utf8",
  );
  assert.match(bundledPlugin, /addEventListener\("focus"/);
  assert.match(bundledPlugin, /state\.manualBridgeIpDirty = true/);
  assert.match(bundledPlugin, /state\.bridgeInputMode === "manual" &&\s+state\.manualBridgeIpDirty/);

  console.log(
    "Hue Manual IP guard passed: profile refreshes preserve active edits, discovery mode remains profile-driven, and the bundled plugin contains the guard.",
  );
} finally {
  for (const [key, value] of Object.entries(previousUi)) ui[key] = value;
}
