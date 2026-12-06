import assert from "node:assert/strict";
import { createServer } from "node:http";
import { eventually, pause } from "./desktop.mjs";
import { showDeviceBindings } from "./helpers/bindings-view.mjs";

export const stateTransitions = [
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
      const bridge = createServer((request, response) => {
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
              hue: { bridge_ip: "", username: "", auto_connect: false },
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
        await app.start("online");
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

        // A fresh session still completes normally after the cancelled sessions.
        pairResponse = null;
        await app.click(`${huePane} [data-role='pair-action']`);
        await eventually(() => pairResponse, "fresh pairing request");
        pairResponse.end(
          JSON.stringify([{ success: { username: "accepted-e2e-key" } }]),
        );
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
