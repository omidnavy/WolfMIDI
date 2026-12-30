import { readFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:https";
import { hueFixture } from "./hue-fixture.mjs";
import { eventually, pause } from "./desktop.mjs";
import { showDeviceBindings } from "./helpers/bindings-view.mjs";

export const stateTransitions = [
  [
    "periodic target checkpoints restore pending integrations only when native state permits it",
    async (app) => {
      const calls = await app.eval(`(async () => {
        const { createProfileTargetState } = await import("./features/profiles/controllers/target_state.js");
        const target = { Integration: { integration_id: "checkpoint-fixture", kind: "channel" } };
        const calls = [];
        const bindings = [];
        let solo = false;
        const integration = {
          async restoreTargetState() { calls.push("restore"); return true; },
          async captureTargetState() { calls.push("capture"); return { volume: 0.5 }; },
        };
        const state = createProfileTargetState({
          getActiveProfileName: () => "checkpoint-test",
          getBindings: () => bindings,
          getPluginHost: () => ({ getIntegration: () => integration }),
          invoke: async (_command, { targetStates }) => {
            calls.push(targetStates.length);
            return !solo;
          },
        });
        try {
          await state.loaded({});
          bindings.push({ action: "Volume", target });
          solo = true;
          await state.loaded({ target_states: [{ target, state: { volume: 0.2 } }] });
          solo = false;
          await state.tick();
          return calls.slice();
        } finally {
          await state.dispose();
        }
      })()`);
      assert.deepEqual(calls, [0, 0, 0, "restore", "capture", 1]);
    },
  ],
  [
    "checkpoints survive binding edits and retire when the target is removed",
    async (app) => {
      const profile = await app.invoke("get_active_profile");
      const integration = { integration_id: "e2e-checkpoint", kind: "channel", data: { id: "one", label: "Channel" } };
      const binding = {
        ...profile.bindings[0], id: "checkpoint-binding", device_id: "checkpoint-controller",
        action: "Volume", targets: [{ Integration: integration }],
      };
      const edit = (edits) => app.invoke("edit_profile_bindings", { expectedProfile: profile.name, edits });
      const entry = {
        target: { Integration: { ...integration, data: { id: "one", label: "Renamed channel" } } },
        state: { volume: 0.375 },
      };
      const checkpoint = () => app.invoke("checkpoint_profile_state", {
        profileName: profile.name, targetStates: [entry],
      });
      const storedCheckpoint = async () => {
        const profiles = JSON.parse(await readFile(join(app.data, "profiles.json"), "utf8"));
        const active = profiles.find((p) => p.name === profile.name);
        return active.target_states?.find((item) => item.target.Integration?.integration_id === integration.integration_id);
      };
      await edit({ upsert: [binding] });
      try {
        assert.equal(await checkpoint(), true);
        await edit({ upsert: [{ ...binding, name: "Updated binding" }] });
        assert.deepEqual((await storedCheckpoint())?.state, entry.state);
        await Promise.all([edit({ removeIds: [binding.id] }), checkpoint()]);
        assert.equal(await storedCheckpoint(), undefined);
      } finally {
        await edit({ removeIds: [binding.id] });
      }
    },
  ],
  [
    "binding transactions reject stale profiles and invalid batches without a partial save",
    async (app) => {
      const before = await app.invoke("get_active_profile");
      const [first] = before.bindings;
      const edit = (expectedProfile, edits) => app.invoke("edit_profile_bindings", { expectedProfile, edits });
      const upsert = [{ ...first, name: "Uncommitted rename" }];
      await assert.rejects(edit("Different profile", { upsert }), /Active profile changed/);
      await assert.rejects(edit(before.name, { upsert, order: [] }), /before reorder/);
      const duplicateControl = { ...first, id: first.id + "-duplicate" };
      await assert.rejects(edit(before.name, { upsert: [first, duplicateControl] }), /same MIDI control/);
      await assert.rejects(edit(before.name, { upsert: [duplicateControl, first] }), /same MIDI control/);
      const current = await app.invoke("get_active_profile");
      assert.deepEqual(current.bindings, before.bindings);
      const stored = JSON.parse(await readFile(join(app.data, "profiles.json"), "utf8"));
      assert.equal(stored.find((p) => p.name === before.name).bindings[0].name, first.name);
    },
  ],
  [
    "a binding edit and a preference update preserve each other's changes",
    async (app) => {
      const profile = await app.invoke("get_active_profile");
      const original = profile.bindings.slice(0, 2);
      assert.equal(original.length, 2);
      const changed = original.map((binding) => ({ ...binding, name: binding.name + " edited" }));
      const saveBindings = (upsert) => app.invoke("edit_profile_bindings", {
        expectedProfile: profile.name, edits: { upsert },
      });
      const savePreferences = (pluginSettings) => app.invoke("update_profile_preferences", {
        expectedProfile: profile.name, pluginSettings,
      });
      try {
        await Promise.all([
          saveBindings(changed),
          savePreferences({ ...profile.plugin_settings, e2e: { enabled: true } }),
        ]);
        const active = await app.invoke("get_active_profile");
        const stored = JSON.parse(await readFile(join(app.data, "profiles.json"), "utf8"));
        for (const saved of [active, stored.find((entry) => entry.name === profile.name)]) {
          assert.deepEqual(saved.bindings.slice(0, 2).map((b) => b.name), changed.map((b) => b.name));
          assert.equal(saved.plugin_settings.e2e.enabled, true);
          assert.deepEqual(saved.bindings.map((b) => b.id), profile.bindings.map((b) => b.id));
        }
      } finally {
        await saveBindings(original);
        await savePreferences(profile.plugin_settings);
      }
    },
  ],

  [
    "stale MIDI learning sessions cannot cancel or consume a replacement session",
    async (app) => {
      const stale = await app.invoke("start_midi_learn");
      const current = await app.invoke("start_midi_learn");
      assert.ok(Number.isInteger(stale) && current > stale);
      await app.invoke("cancel_midi_learn", { sessionId: stale });
      assert.equal(
        (await app.invoke("perf_audit_snapshot")).learn_pending,
        true,
      );
      await app.invoke("perf_audit_inject_midi", {
        messageCount: 1,
        ratePerSecond: 100,
        controlCount: 1,
        messageKind: "pitch_bend",
      });
      await eventually(
        async () => !(await app.invoke("perf_audit_snapshot")).learn_pending,
        "replacement session ready",
      );
      assert.equal(
        await app.invoke("consume_learned_control", { sessionId: stale }),
        null,
      );
      assert.equal(
        (await app.invoke("consume_learned_control", { sessionId: current }))
          .msg_type,
        "PitchBend",
      );
      assert.equal(
        await app.invoke("consume_learned_control", { sessionId: current }),
        null,
      );
    },
  ],
  [
    "mapping learn can cancel, restart, preview and roll back without stealing input",
    async (app) => {
      await showDeviceBindings(app);
      const before = (await app.invoke("get_active_profile")).bindings;
      await app.click(
        `[data-binding-id='${before[0].id}'] .binding-action:not(.delete)`,
      );
      const learn = (await app.visible("#binding-config-button-learn-button"))
        ? "#binding-config-button-learn-button"
        : "#binding-config-preview-learn-button";
      await app.click(learn);
      await app.click("#learn-panel-close");
      await app.click(learn);
      await eventually(
        async () => (await app.invoke("perf_audit_snapshot")).learn_pending,
        "restarted mapping learn",
      );
      await app.invoke("perf_audit_inject_midi", {
        messageCount: 1,
        ratePerSecond: 100,
        controlCount: 1,
        messageKind: "pitch_bend",
      });
      await app.hidden("#learn-panel");
      await eventually(
        async () =>
          (await app.invoke("get_active_profile")).bindings[0].control
            .msg_type === "PitchBend",
        "mapping preview applied",
      );
      await app.click("#binding-config-cancel");
      await app.hidden("#binding-config-panel");
      // The renderer canonicalizes an empty custom curve on persistence.
      const mappings = (bindings) =>
        bindings.map(({ custom_curve, ...binding }) => binding);
      assert.deepEqual(
        mappings((await app.invoke("get_active_profile")).bindings),
        mappings(before),
      );
      assert.equal(
        (await app.invoke("perf_audit_snapshot")).learn_pending,
        false,
      );
    },
  ],
  [
    "MIDI learn cancellation discards pending and completed input before restart",
    async (app) => {
      const inject = (messageKind) =>
        app.invoke("perf_audit_inject_midi", {
          messageCount: 1,
          ratePerSecond: 100,
          controlCount: 1,
          messageKind,
        });
      for (const kind of ["button", "pitch_bend"]) {
        await app.invoke("start_midi_learn");
        assert.equal(await app.invoke("consume_learned_control"), null);
        assert.equal(
          (await app.invoke("perf_audit_snapshot")).learn_pending,
          true,
        );
        await inject(kind);
        if (kind === "pitch_bend")
          await eventually(
            async () =>
              !(await app.invoke("perf_audit_snapshot")).learn_pending,
            "learned result published",
          );
        await app.invoke("cancel_midi_learn");
        await pause(250);
        assert.equal(await app.invoke("consume_learned_control"), null);
        assert.equal(
          (await app.invoke("perf_audit_snapshot")).learn_pending,
          false,
        );
      }
      await app.invoke("start_midi_learn");
      await inject("pitch_bend");
      let learned;
      await eventually(
        async () => (learned = await app.invoke("consume_learned_control")),
        "new learning session completes",
      );
      assert.equal(learned.msg_type, "PitchBend");
      assert.equal(await app.invoke("consume_learned_control"), null);
    },
  ],
  [
    "Hue pairing cancellation ignores a late successful bridge response",
    async (app) => {
      let pairResponse;
      const fixture = await hueFixture();
      const bridge = createServer(fixture.tls, (request, response) => {
        response.setHeader("Content-Type", "application/json");
        if (request.method === "POST" && request.url === "/api")
          pairResponse = response;
        else response.end("{}");
      });
      await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve));
      const pane = ".connection-tab.active";
      const huePane = "#plugins-page .connection-tab[data-tab='plugin:hue']";
      const pairAction = `${huePane} [data-role='pair-action']`;
      const manualModeButton = `${huePane} [data-role='mode-manual']`;
      const manualIpRow = `${huePane} [data-role='manual-ip-row']`;
      const manualIpInput = `${huePane} [data-role='bridge-ip']`;
      const waitForHueTab = () => eventually(
        () => app.eval(`(() => {
          const nav = document.querySelector("#connections-sidebar .connections-nav-item.active");
          const pane = document.querySelector("#plugins-page .connection-tab[data-tab='plugin:hue']");
          const mountError = pane?.querySelector("[data-role='connection-tab-mount-error']");
          if (mountError) throw new Error("Hue tab mount failed: " + (mountError.dataset.error || mountError.textContent));
          return nav?.dataset?.tab === "plugin:hue"
            && pane?.classList.contains("active")
            && Boolean(pane.querySelector("[data-role='mode-manual']"))
            && Boolean(pane.querySelector("[data-role='bridge-ip']"));
        })()`),
        "Hue connection tab and controls are mounted and selected",
      );
      const ensureHueUnpaired = async () => {
        await eventually(
          () => app.query(pairAction, "['Start pairing', 'Unpair'].includes(e.textContent.trim()) && !e.disabled"),
          "Hue pairing action is ready",
        );
        const action = await app.query(pairAction, "e.textContent.trim()");
        if (action === "Unpair") {
          // Profile fixture updates happen through the backend in this scenario;
          // explicitly reconcile the plugin's live state through its real UI too.
          await app.click(pairAction);
        }
        await eventually(
          () => app.query(pairAction, "e.textContent.trim() === 'Start pairing' && !e.disabled"),
          "Hue plugin is unpaired and ready to pair",
        );
        await eventually(
          async () => !((await app.invoke("get_active_profile")).plugin_settings?.hue?.username || ""),
          "Hue unpair operation persisted to the active profile",
        );
      };
      const openHueManualIpMode = async () => {
        await ensureHueUnpaired();
        await app.shown(manualModeButton);
        await app.click(manualModeButton);
        try {
          await eventually(
            async () =>
              (await app.query(manualIpRow, "getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0"))
              && (await app.query(manualModeButton, "e.classList.contains('active')"))
              && (await app.visible(manualIpInput)),
            "Hue Manual IP mode is active and its input is visible",
          );
        } catch (error) {
          const diagnostic = await app.query(huePane, `(() => {
            const row = e.querySelector("[data-role='manual-ip-row']");
            const action = e.querySelector("[data-role='pair-action']");
            const mode = e.querySelector("[data-role='mode-manual']");
            return {
              paneActive: e.classList.contains('active'),
              pairAction: action?.textContent?.trim() || null,
              setupDisplay: getComputedStyle(e.querySelector("[data-role='bridge-setup-section']") || e).display,
              manualModeActive: Boolean(mode?.classList.contains('active')),
              manualRowDisplay: row ? getComputedStyle(row).display : 'missing',
              manualRowInlineDisplay: row?.style?.display || null,
              inputPresent: Boolean(e.querySelector("[data-role='bridge-ip']")),
            };
          })()`);
          throw new Error(`${error.message}; Hue manual-mode state: ${JSON.stringify(diagnostic)}`, { cause: error });
        }
        await app.shown(manualIpInput);
      };
      try {
        // Make the pairing scenario independent of previous runs or profile
        // changes. Otherwise the Hue action may correctly render as "Unpair".
        const originalProfile = await app.invoke("get_active_profile");
        await app.invoke("save_profile", {
          profile: {
            ...originalProfile,
            plugin_settings: {
              ...(originalProfile.plugin_settings || {}),
              hue: { bridge_ip: "", username: "", bridge_id: "", auto_connect: false },
            },
          },
          activate: true,
          createOnly: false,
        });
        assert.equal(
          (await app.invoke("get_active_profile")).plugin_settings?.hue?.username || "",
          "",
          "Hue pairing test must begin with cleared credentials",
        );
        await app.stop();
        await app.start("online", fixture);
        await app.click("[data-page='plugins']");
        await app.click("button[data-tab='plugin:hue']");
        await waitForHueTab();
        await openHueManualIpMode();
        const bridgeAddress = `127.0.0.1:${bridge.address().port}`;
        await app.fill(`${huePane} [data-role='bridge-ip']`, bridgeAddress);
        assert.equal(
          await app.query(`${huePane} [data-role='bridge-ip']`, "e.value"),
          bridgeAddress,
          "Manual IP field should contain the local test bridge address",
        );
        await eventually(
          () => app.query(
            `${huePane} [data-role='pair-action']`,
            "e.textContent.trim() === 'Start pairing' && !e.disabled",
          ),
          "Hue plugin is unpaired and ready to start pairing",
        );
        await app.click(`${huePane} [data-role='pair-action']`);
        const pairingButtonState = await app.query(
          `${huePane} [data-role='pair-action']`,
          "e.textContent.trim()",
        );
        assert.equal(
          pairingButtonState,
          "Pairing...",
          `Hue pairing did not start (button state: ${pairingButtonState}; IP: ${bridgeAddress})`,
        );
        await app.shown("#hue-pair-panel");
        await eventually(() => pairResponse, "bridge received pairing request");
        await app.click("#hue-pair-panel [data-role='cancel']");
        pairResponse.end(
          JSON.stringify([{ success: { username: "cancelled-e2e-key" } }]),
        );
        await eventually(
          () => app.query(`${huePane} [data-role='pair-action']`, "!e.disabled"),
          "pairing request settled",
        );
        await pause(300);
        assert.match(
          await app.query(`${huePane} [data-role='pair-action']`, "e.textContent"),
          /Start pairing/,
        );
        assert.equal(
          (await app.invoke("get_active_profile")).plugin_settings?.hue
            ?.username || "",
          "",
        );
        await app.hidden("#hue-pair-panel");
        // Reload the actual plugin; the shared dialog must use its new owner's handlers.
        await app.click("button[data-tab='installed']");
        await app.fill(`${pane} [data-role='search']`, "hue");
        for (const enabled of [false, true]) {
          await app.click(`${pane} .plugins-browser-card .plugins-toggle`);
          await eventually(
            async () =>
              (await app.invoke("list_plugins")).find((p) => p.id === "hue")
                .enabled === enabled,
            "Hue enabled state persisted",
          );
          await eventually(
            () =>
              app.query(`${pane} .plugins-toggle input`, "e && !e.disabled"),
            "plugin reload completed",
          );
        }
        await app.click("button[data-tab='plugin:hue']");
        await waitForHueTab();
        await openHueManualIpMode();
        pairResponse = null;
        await app.click(`${huePane} [data-role='pair-action']`);
        await eventually(() => pairResponse, "reloaded plugin started pairing");
        await app.click("#hue-pair-panel [data-role='cancel']");
        pairResponse.end(
          JSON.stringify([{ success: { username: "stale-owner-key" } }]),
        );
        await eventually(
          () => app.query(`${huePane} [data-role='pair-action']`, "!e.disabled"),
          "reloaded cancellation settled",
        );
        assert.match(
          await app.query(`${huePane} [data-role='pair-action']`, "e.textContent"),
          /Start pairing/,
        );
        assert.equal(
          (await app.invoke("get_active_profile")).plugin_settings?.hue
            ?.username || "",
          "",
        );

        // A hard Hue API error must be shown immediately, not treated as a link-button wait.
        pairResponse = null;
        await app.click(`${huePane} [data-role='pair-action']`);
        await eventually(() => pairResponse, "bridge error request");
        pairResponse.end(JSON.stringify([{ error: { type: 1, description: "Bridge denied pairing" } }]));
        await eventually(
          () => app.query(`${huePane} [data-role='text']`, "e.textContent === 'Bridge denied pairing'"),
          "pairing failure shown",
          4000,
        );
        await app.hidden("#hue-pair-panel");

        // Only Hue error 101 should wait for the physical link button.
        pairResponse = null;
        await app.click(`${huePane} [data-role='pair-action']`);
        await eventually(() => pairResponse, "fresh pairing request");
        pairResponse.end(JSON.stringify([{ error: { type: 101 } }]));
        pairResponse = null;
        await eventually(() => pairResponse, "link button retry");
        assert.match(
          await app.query("#hue-pair-panel [data-role='message']", "e.textContent"),
          /physical button/,
        );
        pairResponse.end(JSON.stringify([{ success: { username: "accepted-e2e-key" } }]));
        await eventually(
          () =>
            app.query(
              `${huePane} [data-role='pair-action']`,
              "!e.disabled && e.textContent === 'Unpair'",
            ),
          "new pairing succeeded",
        );
        assert.equal(
          (await app.invoke("get_active_profile")).plugin_settings.hue.username,
          "accepted-e2e-key",
        );
        assert.equal(
          (await app.invoke("get_active_profile")).plugin_settings.hue.bridge_id,
          fixture.bridgeId,
        );
        await app.click(`${huePane} [data-role='pair-action']`);
        await eventually(
          async () =>
            !(await app.invoke("get_active_profile")).plugin_settings?.hue
              ?.username,
          "fixture unpaired",
        );
      } finally {
        pairResponse?.end();
        bridge.closeAllConnections();
        await new Promise((resolve) => bridge.close(resolve));
        await app.stop();
        await app.start();
      }
    },
  ],
];
