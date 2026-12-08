import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eventually } from "./desktop.mjs";
import { targetDetails } from "./details.mjs";
import { showDeviceBindings } from "./helpers/bindings-view.mjs";

function silenceWav() {
  const data = Buffer.alloc(44100 * 2 * 2),
    header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(44100, 24);
  header.writeUInt32LE(88200, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export const editors = [
  [
    "Bindings workspace opens the original Device Bindings editor and keeps MIDI tools in focused tabs",
    async (app) => {
      await app.click('[data-page="bindings"]');
      assert.equal(await app.visible("#bindings-workspace-tabs"), true);
      assert.equal(await app.visible('[data-page="translations"]'), false, "MIDI Actions must not be a separate sidebar destination");
      assert.equal(await app.visible('[data-page="modifiers"]'), false, "Modifiers must not be a separate sidebar destination");
      assert.equal(await app.visible("#bindings-hardware-view"), true, "Device Bindings is the stable default editor");
      assert.equal(await app.visible("#binding-search"), true, "original MIDIMaster search is available immediately");
      assert.equal(await app.eval("document.querySelectorAll('#bindings-workspace-tabs [role=tab][data-bindings-view]').length"), 3, "only the three focused views remain");
      assert.equal(await app.eval("document.querySelector('#bindings-view-all') === null && document.querySelector('#bindings-unified-overview') === null"), true, "the broken combined overview is removed");

      await app.click("#bindings-view-actions");
      assert.equal(await app.visible("#bindings-hardware-view"), false);
      assert.equal(await app.visible("#translations-page"), true);

      await app.click("#bindings-view-processing");
      assert.equal(await app.visible("#modifiers-page"), true);
      assert.equal(await app.visible("#translations-page"), false);
      assert.equal(await app.visible("#modifiers-page .translations-secondary-section > summary"), true, "input filters are managed in Signal Processing");
      await app.click("#modifiers-page .translations-secondary-section > summary");
      assert.equal(await app.visible("#translations-mute-add"), true, "input mute controls are available after expanding Input Filters");
      assert.equal(await app.visible("#modifiers-add-example"), true, "MIDI modifiers are managed in the same workspace");

      await app.click("#bindings-view-hardware");
      assert.equal(await app.visible("#bindings-hardware-view"), true);
      assert.equal(await app.visible("#binding-search"), true);
    },
  ],
  [
    "profile export writes a reloadable file through the native command",
    async (app) => {
      const path = join(app.root, "exported-profile.json");
      await app.chooseFile(path);
      await app.click("#profile-toggle");
      await app.click("#profile-list .create button.icon-action:last-child");
      await app.shown("#alert-overlay");
      await app.click("#alert-ok");
      const exported = JSON.parse(await readFile(path, "utf8"));
      assert.equal(exported.name, "Performance Default");
      assert.equal(exported.bindings.length, 50);
      if (await app.visible("#profile-list"))
        await app.click("#profile-toggle");
    },
  ],
  [
    "profile import loads macros, soundboard and hotkey mappings",
    async (app) => {
      const source = await app.invoke("get_active_profile");
      const base = source.bindings[0];
      const audio = join(app.root, "silence.wav");
      await writeFile(audio, silenceWav());
      const profile = {
        ...source,
        name: "E2E Editors",
        target_states: [],
        bindings: [
          {
            ...base,
            id: "editor-macro",
            name: "Macro",
            targets: ["Macro"],
            action: "Macro",
            macro_steps: [{ kind: "wait", duration_ms: 100 }],
            device_id: "e2e-fixture",
            control: { channel: 0, controller: 1, msg_type: "Note" },
          },
          {
            ...base,
            id: "editor-sound",
            name: "Sound",
            targets: ["Soundboard"],
            action: "Soundboard",
            soundboard: {
              path: audio,
              display: "Silence",
              volume: 0,
              speed: 1,
            },
            device_id: "e2e-fixture",
            control: { channel: 0, controller: 2, msg_type: "Note" },
          },
          {
            ...base,
            id: "editor-hotkey",
            name: "Hotkey",
            targets: ["Hotkey"],
            action: "Hotkey",
            hotkey: { keys: ["CTRL", "F12"], display: "Ctrl + F12" },
            device_id: "e2e-fixture",
            control: { channel: 0, controller: 3, msg_type: "Note" },
          },
        ],
      };
      const path = join(app.root, "editors.json");
      await writeFile(path, JSON.stringify(profile));
      await app.chooseFile(path);
      await app.click("#profile-toggle");
      await app.click("#profile-list .create button.icon-action");
      await app.shown("#alert-overlay");
      assert.match(
        await app.query("#alert-message", "e.textContent"),
        /imported/i,
      );
      await app.click("#alert-ok");
      assert.equal(
        (await app.invoke("get_active_profile")).name,
        "E2E Editors",
      );
      assert.equal(
        await app.eval(
          "document.querySelectorAll('#bindings > [data-binding-id]').length",
        ),
        3,
      );
    },
  ],
  [
    "macro editor adds and saves a timed step",
    async (app) => {
      await showDeviceBindings(app);
      await app.click(
        "[data-binding-id='editor-macro'] .binding-macro-edit-button",
      );
      await app.shown(".binding-config-macro-add-actions");
      await app.clickText(
        ".binding-config-macro-add-actions button",
        "Add Wait",
      );
      await app.click("#binding-config-save");
      await app.hidden("#binding-config-panel");
      await eventually(
        async () =>
          (await app.invoke("get_active_profile")).bindings[0].macro_steps
            .length === 2,
        "macro step saved",
      );
    },
  ],
  [
    "soundboard decodes a real audio file and saves keyboard trim edits",
    async (app) => {
      await showDeviceBindings(app);
      await app.click(
        "[data-binding-id='editor-sound'] .binding-soundboard-edit-button",
      );
      await app.shown("#binding-config-soundboard-waveform");
      await eventually(
        () =>
          app.query("#binding-config-soundboard-end", "Number(e.max) === 2000"),
        "decoded waveform",
      );
      await app.click("#binding-config-soundboard-start");
      await app.key("Home", 36);
      await app.key("ArrowRight", 39);
      assert.equal(
        await app.query("#binding-config-soundboard-start", "Number(e.value)"),
        10,
      );
      await app.click("#binding-config-save");
      await app.hidden("#binding-config-panel");
      await eventually(
        async () =>
          (await app.invoke("get_active_profile")).bindings.find(
            (b) => b.id === "editor-sound",
          ).soundboard.trim_start_ms === 10,
        "soundboard trim saved",
      );
      assert.deepEqual(
        (await app.invoke("get_active_profile")).bindings.map((b) => b.id),
        ["editor-macro", "editor-sound", "editor-hotkey"],
        "editing preserves binding order",
      );
      await assert.rejects(
        app.invoke("analyze_soundboard_audio", {
          path: join(app.root, "missing.wav"),
        }),
      );
    },
  ],
  ...targetDetails,
  [
    "MIDI output tester exposes guarded real-device test controls",
    async (app) => {
      await app.click('[data-page="bindings"]');
      await app.click('#bindings-view-actions');
      await app.click("#translations-page .translations-secondary-section > summary");
      await app.click("#translations-midi-output-test > summary");
      assert.equal(await app.visible("#translations-output-test-device"), true);
      assert.equal(await app.visible("#translations-output-test-type"), true);
      assert.equal(await app.visible("#translations-output-test-send"), true);
      assert.equal(await app.eval("document.querySelector('#translations-output-test-send')?.disabled"), true,
        "sending must stay disabled until a real MIDI output is selected");
      assert.equal(await app.visible("#translations-output-test-status"), true);
    },
  ],
  [
    "quick MIDI action builder creates independent repeated-value fader shortcuts",
    async (app) => {
      const original = await app.invoke("get_active_profile");
      try {
        await app.click('[data-page="bindings"]');
        await app.click('#bindings-view-actions');
        await app.invoke("save_profile", { profile: { ...original, translations: [], midi_input_mutes: [] }, activate: true, createOnly: false });
        await app.click("#translations-load");

        // Follow the same entry point as a user: open the quick builder from
        // the MIDI Actions toolbar before interacting with its inner controls.
        await app.click("#translations-builder-open");
        await eventually(async () => app.query(
          "#translations-quickstart",
          "e.open && document.querySelector('#translations-builder-open')?.getAttribute('aria-expanded') === 'true' && Boolean(document.querySelector('#translations-quick-add')?.getClientRects().length)",
        ), "quick MIDI action builder opened");

        // This is a native HTML select, not one of the app's custom target
        // dropdowns. Set it through the DOM and dispatch the same change event
        // that the quick builder listens for, without looking for a custom menu.
        const selectedCondition = await app.eval(`(() => {
          const select = document.querySelector("#translations-quick-condition");
          if (!(select instanceof HTMLSelectElement)) {
            throw new Error("The quick-builder condition control is not a native select");
          }
          select.value = "oneOf";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return select.value;
        })()`);
        assert.equal(selectedCondition, "oneOf", "quick-builder condition should be oneOf");
        // Build the actual CC 48-style behavior: 0/1 -> LEFT and 126/127 ->
        // RIGHT. Each repeated matching message is a hit.
        await eventually(
          () => app.visible("#translations-quick-values"),
          "repeated-value list field visible after selecting oneOf",
        );
        assert.equal(await app.visible("#translations-quick-value"), false,
          "single-value input should stay hidden for a value-list condition");
        await app.fill("#translations-quick-values", "0, 1");
        await app.click("#translations-quick-add");

        // Adding an action closes the create dialog by design. Reopen it for
        // the second independent action instead of interacting with a closed
        // dialog left over from the first save.
        await app.click("#translations-builder-open");
        await eventually(async () => app.query(
          "#translations-quickstart",
          "e.open && document.querySelector('#translations-builder-open')?.getAttribute('aria-expanded') === 'true' && Boolean(document.querySelector('#translations-quick-add')?.getClientRects().length)",
        ), "quick MIDI action builder reopened for the second action");
        await eventually(
          () => app.visible("#translations-quick-values"),
          "repeated-value list field visible in reopened builder",
        );
        await app.fill("#translations-quick-values", "126, 127");
        await app.fill("#translations-quick-action-fields input[type='text']", "RIGHT");
        await app.click("#translations-quick-add");
        await app.click("#translations-save");

        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          return profile?.translations?.length === 2;
        }, "two repeated-value MIDI actions saved");
        const saved = (await app.invoke("get_active_profile")).translations;
        assert.deepEqual(saved.map(rule => rule.input.controller), [1, 1]);
        assert.deepEqual(saved.map(rule => rule.value_match), [
          { mode: "oneOf", values: [0, 1] },
          { mode: "oneOf", values: [126, 127] },
        ]);
        assert.deepEqual(saved.map(rule => rule.action.keys), [["LEFT"], ["RIGHT"]]);
      } finally {
        const current = await app.invoke("get_active_profile");
        await app.invoke("save_profile", { profile: { ...current, translations: original.translations ?? [], midi_input_mutes: original.midi_input_mutes ?? [] }, activate: true, createOnly: false });
      }
    },
  ],
  [
    "translation visual editor edits rule name and structured key sequences",
    async (app) => {
      const original = await app.invoke("get_active_profile");
      try {
        await app.click('[data-page="bindings"]');
        await app.click('#bindings-view-actions');
        await app.invoke("save_profile", { profile: { ...original, translations: [], midi_input_mutes: [] }, activate: true, createOnly: false });
        await app.click("#translations-load");
        await app.click("#translations-add-empty");
        // The current editor renders .translation-rule-card (not the legacy
        // .bindings-card class) and intentionally generates rule IDs itself.
        const card = "#translations-visual-list .translation-rule-card:last-child";
        await eventually(() => app.query(card, "Boolean(e && e.isConnected)"), "new translation rule card rendered");
        const generatedRuleId = await app.query("#translations-json", "JSON.parse(e.value).at(-1).id");
        assert.ok(generatedRuleId, "new rule receives an internal stable ID");
        // Adding a blank action opens its dedicated modal immediately. Verify
        // that state instead of trying to click the obscured card toolbar below it.
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open && e.querySelector('.translation-editor-modal-body'))"),
          "new translation action editor modal opened",
        );
        await app.shown(`${card} [data-role="translation-learn-input"]`);
        await app.eval(`(() => {
          const c = document.querySelector(${JSON.stringify(card)});
          if (!c) throw new Error("New translation rule card was not rendered");
          const nameLabel = [...c.querySelectorAll("label")].find(label =>
            label.querySelector(":scope > span")?.textContent.trim() === "Rule name"
          );
          const nameInput = nameLabel?.querySelector('input[type="text"]');
          if (!nameInput) throw new Error("Rule name field is missing from the action editor modal");
          nameInput.value = "E2E sequence rule";
          nameInput.dispatchEvent(new Event("change", { bubbles: true }));
          const actionSelect = c.querySelector('[data-role="translation-action-type"]');
          if (!actionSelect) throw new Error("Output action selector is missing");
          actionSelect.value = "keySequence";
          actionSelect.dispatchEvent(new Event("change", { bubbles: true }));
          if (actionSelect.value !== "keySequence") throw new Error("Output action selector did not accept keySequence");
        })()`);
        await eventually(() => app.eval(`(() => {
          const c = document.querySelector(${JSON.stringify(card)});
          const action = c?.querySelector('[data-role="translation-action-type"]');
          const editor = c?.querySelector('.translation-structured-editor');
          return action?.value === "keySequence"
            && Boolean(editor && [...editor.querySelectorAll("button")].some(button => button.textContent.trim() === "Add sequence step"));
        })()`), "key sequence editor rendered after selecting its action type");
        assert.equal(await app.eval("document.querySelectorAll('.translation-structured-row').length"), 0);
        await app.shown(`${card} [data-role="translation-add-sequence-step"]`);
        await app.click(`${card} [data-role="translation-add-sequence-step"]`);
        assert.equal(await app.eval("document.querySelectorAll('.translation-structured-row').length"), 1);
        // Close the native modal before interacting with the page-level Save button.
        await app.click(`${card} .translation-editor-modal-footer .binding-add-button`);
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(!e || !e.open)"),
          "translation action modal closed",
        );
        await app.click("#translations-save");
        let lastEditorStatus = "(status unavailable)";
        try {
          await eventually(async () => {
            // Persisted profile data is the source of truth. The status label is
            // transient: a queued autosave or profile refresh can replace
            // "Saved…" with "Loaded…" before the E2E polling interval observes it.
            lastEditorStatus = await app.query(
              "#translations-status",
              "e?.textContent?.trim() || '(status element missing)'",
            ).catch(error => `status read failed: ${error.message}`);
            const profile = await app.invoke("get_active_profile");
            const savedRule = profile?.translations?.find(t => t.id === generatedRuleId);
            return Boolean(savedRule
              && savedRule.name === "E2E sequence rule"
              && savedRule.action?.type === "keySequence"
              && savedRule.action?.steps?.length === 1);
          }, "translation visual editor persistence");
        } catch (error) {
          throw new Error(`${error.message} (last editor status: ${lastEditorStatus})`);
        }
        const saveMessage = await app.query(
          "#translations-status",
          "e?.textContent?.trim() || '(status element missing)'",
        );
        assert.doesNotMatch(saveMessage, /(?:save|autosave) failed|invalid JSON\/configuration/i,
          `translation editor reported an error after the rule was persisted: ${saveMessage}`);
      } finally {
        const current = await app.invoke("get_active_profile");
        await app.invoke("save_profile", { profile: { ...current, translations: original.translations ?? [] }, activate: true, createOnly: false });
      }
    },
  ],
  [
    "translation folders assign, persist, rename and unfile actions without deleting them",
    async (app) => {
      const originalProfile = await app.invoke("get_active_profile");
      const actionName = "E2E folder member";
      try {
        await app.click('[data-page="bindings"]');
        await app.click("#bindings-view-actions");
        await app.invoke("save_profile", {
          profile: {
            ...originalProfile,
            translations: [],
            translation_folders: [],
            midi_input_mutes: [],
          },
          activate: true,
          createOnly: false,
        });
        await app.click("#translations-load");

        // Create the folder through the actual folder manager dialog.
        await app.click("#translations-folder-toolbar button");
        await app.shown("#translations-folders-dialog");
        await app.fill("#translations-folder-new-name", "E2E Studio");
        await app.click("#translations-folder-create");
        await eventually(
          () => app.query("#translations-folders-list .translation-folder-manager-row", "Boolean(e)"),
          "new translation folder appears in the manager",
        );
        await app.click("#translations-folders-done");
        await app.hidden("#translations-folders-dialog");

        // Create an action, name it in its own modal, then close the modal.
        await app.click("#translations-add-empty");
        const card = "#translations-visual-list .translation-rule-card:last-child";
        await eventually(() => app.query(card, "Boolean(e && e.isConnected)"), "new folder test action rendered");
        const actionId = await app.query("#translations-json", "JSON.parse(e.value).at(-1).id");
        assert.ok(actionId, "folder test action receives a stable ID");
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open)"),
          "new action modal opens for folder test",
        );
        await app.eval(`(() => {
          const c = document.querySelector(${JSON.stringify(card)});
          const label = [...c.querySelectorAll("label")].find(item =>
            item.querySelector(":scope > span")?.textContent.trim() === "Rule name"
          );
          const input = label?.querySelector('input[type="text"]');
          if (!input) throw new Error("Action name input is missing");
          input.value = ${JSON.stringify(actionName)};
          input.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await app.click(`${card} .translation-editor-modal-footer .binding-add-button`);
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(!e || !e.open)"),
          "new action modal closes",
        );

        // Assign using the native select's real change event.
        const folderId = await app.eval(`(() => {
          const select = document.querySelector(${JSON.stringify(card)} + " .translation-rule-folder-select");
          if (!(select instanceof HTMLSelectElement)) throw new Error("Folder selector is not a native select");
          const option = [...select.options].find(item => item.textContent.trim() === "E2E Studio");
          if (!option) throw new Error("Created folder option is missing from the action card");
          select.value = option.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return select.value;
        })()`);
        assert.ok(folderId, "folder selector accepted the newly created folder");

        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          const folder = profile?.translation_folders?.find(item => item.id === folderId);
          return Boolean(
            profile?.translations?.some(item => item.id === actionId && item.name === actionName)
            && folder?.translation_ids?.includes(actionId)
          );
        }, "folder assignment is saved in the active profile");

        // Disabling a folder suppresses its actions as a group without changing
        // their individual enabled flags.
        await app.click("#translations-folder-toolbar button");
        const folderToggle = "#translations-folders-list .translation-folder-enabled-toggle input";
        assert.equal(await app.query(folderToggle, "e.checked"), true, "new folders start enabled");
        await app.click(folderToggle);
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          const folder = profile?.translation_folders?.find(item => item.id === folderId);
          const action = profile?.translations?.find(item => item.id === actionId);
          return folder?.enabled === false && action?.enabled !== false;
        }, "folder deactivation persists without changing its action enabled state");
        await app.click("#translations-folders-done");
        await app.hidden("#translations-folders-dialog");
        await eventually(
          () => app.query(card, 'e?.closest(".translation-folder-group")?.classList.contains("is-disabled") && e?.querySelector(".translation-rule-enabled-toggle input")?.checked === true'),
          "disabled folder is visibly inactive while its action remains individually enabled",
        );

        // Force a profile reload to prove the disabled state and action state persist.
        await app.click("#translations-load");
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          const folder = profile?.translation_folders?.find(item => item.id === folderId);
          const action = profile?.translations?.find(item => item.id === actionId);
          return folder?.enabled === false
            && action?.enabled !== false
            && await app.query(card, 'e?.closest(".translation-folder-group")?.classList.contains("is-disabled") && e?.querySelector(".translation-rule-enabled-toggle input")?.checked === true');
        }, "disabled folder and individual action state restored after profile reload");

        // Re-enable the folder and ensure that it still does not rewrite action state.
        await app.click("#translations-folder-toolbar button");
        await app.click(folderToggle);
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          const folder = profile?.translation_folders?.find(item => item.id === folderId);
          const action = profile?.translations?.find(item => item.id === actionId);
          return folder?.enabled === true && action?.enabled !== false;
        }, "folder reactivation persists independently of action state");
        await app.click("#translations-folders-done");
        await app.hidden("#translations-folders-dialog");

        // Deleting a folder requires confirmation but must leave its actions intact.
        await app.eval("window.confirm = () => true");
        await app.click("#translations-folder-toolbar button");
        await app.click("#translations-folders-list .translation-folder-manager-row button.danger-action");
        await eventually(
          () => app.query("#translations-folders-list", "e.querySelectorAll('.translation-folder-manager-row').length === 0"),
          "deleted folder disappears from manager",
        );
        await app.click("#translations-folders-done");
        await app.hidden("#translations-folders-dialog");

        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          return (profile?.translation_folders || []).length === 0
            && profile?.translations?.some(item => item.id === actionId && item.name === actionName);
        }, "deleting a folder unfiles but does not delete its action");
        await eventually(
          () => app.query(card, 'e?.querySelector(".translation-rule-folder-select")?.value === ""'),
          "action card returns to Unfiled",
        );

        // Reload once more: no folder metadata remains, and the action remains.
        await app.click("#translations-load");
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          return (profile?.translation_folders || []).length === 0
            && profile?.translations?.some(item => item.id === actionId && item.name === actionName);
        }, "unfiled action survives another profile reload");
      } finally {
        const current = await app.invoke("get_active_profile");
        if (current) {
          await app.invoke("save_profile", {
            profile: {
              ...current,
              translations: originalProfile.translations ?? [],
              translation_folders: originalProfile.translation_folders ?? [],
              midi_input_mutes: originalProfile.midi_input_mutes ?? [],
            },
            activate: true,
            createOnly: false,
          });
        }
        await app.eval("delete window.confirm").catch(() => {});
      }
    },
  ],
  [
    "invalid profile imports preserve the active profile",
    async (app) => {
      const path = join(app.root, "invalid-profile.json");
      await writeFile(path, "{broken");
      await app.chooseFile(path);
      await app.click("#profile-toggle");
      await app.click("#profile-list .create button.icon-action");
      await app.shown("#alert-overlay");
      assert.match(
        await app.query("#alert-message", "e.textContent"),
        /Invalid profile JSON/,
      );
      await app.click("#alert-ok");
      assert.equal(
        (await app.invoke("get_active_profile")).name,
        "E2E Editors",
      );
      if (!(await app.visible("#profile-list")))
        await app.click("#profile-toggle");
      await app.click(
        "#profile-list [data-profile-name='Performance Default'] > button:first-child",
      );
      await app.hidden("#profile-list");
    },
  ],
];
