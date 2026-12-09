import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eventually } from "./desktop.mjs";
import { targetDetails } from "./details.mjs";
import { showDeviceBindings } from "./helpers/bindings-view.mjs";

async function reloadTranslations(app, matches, message) {
  await app.click("#translations-load");
  await eventually(async () => {
    const state = await app.eval(`(() => {
      const editor = document.querySelector("#translations-json");
      const list = document.querySelector("#translations-visual-list");
      if (!editor || !list) return null;
      return {
        translations: JSON.parse(editor.value),
        cardCount: list.querySelectorAll(".translation-rule-card").length,
        disabledFolderCount: list.querySelectorAll(".translation-folder-group.is-disabled").length,
        ruleCards: [...list.querySelectorAll(".translation-rule-card")].map(card => ({
          enabled: card.querySelector(".translation-rule-enabled-toggle input")?.checked ?? null,
          disabledFolder: Boolean(card.closest(".translation-folder-group")?.classList.contains("is-disabled")),
          text: card.textContent
        }))
      };
    })()`);
    return Boolean(state && matches(state));
  }, message);
}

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
        await reloadTranslations(
          app,
          state => state.translations.length === 0 && state.cardCount === 0,
          "empty MIDI action profile loaded before Quick Add",
        );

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
    "translation editor Save commits modal changes and Cancel discards existing and new actions",
    async (app) => {
      const original = await app.invoke("get_active_profile");
      let existingRule;
      let originalRuleName;
      try {
        await app.click('[data-page="bindings"]');
        await app.click("#bindings-view-actions");
        await app.invoke("save_profile", {
          profile: { ...original, translations: [], translation_folders: [], midi_input_mutes: [] },
          activate: true,
          createOnly: false
        });
        await reloadTranslations(
          app,
          state => state.translations.length === 0 && state.cardCount === 0,
          "empty MIDI action profile loaded before seeding the modal test",
        );

        // Seed the existing action through the same Quick Add flow a user
        // would use. This verifies modal editing against a real persisted rule.
        await app.click("#translations-builder-open");
        await eventually(
          () => app.visible("#translations-quick-add"),
          "quick builder opened to create the existing action",
        );
        await app.fill("#translations-quick-action-fields input[type='text']", "SPACE");
        await app.click("#translations-quick-add");
        await app.click("#translations-save");
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          return profile?.translations?.length === 1;
        }, "baseline action saved before modal edit");
        const seededProfile = await app.invoke("get_active_profile");
        existingRule = seededProfile.translations[0];
        assert.ok(existingRule?.id, "Quick Add should create a persisted action with an ID");
        originalRuleName = existingRule.name;

        const card = "#translations-visual-list .translation-rule-card:first-child";
        await app.click(`${card} .translation-rule-tools > button:first-child`);
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open)"),
          "existing action edit modal opened",
        );
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const label = [...card.querySelectorAll("label")].find(item =>
            item.querySelector(":scope > span")?.textContent.trim() === "Rule name"
          );
          const input = label?.querySelector('input[type="text"]');
          if (!input) throw new Error("Existing action name field is missing");
          input.value = "Unsaved replacement name";
          input.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        assert.equal(
          await app.query("#translations-json", `JSON.parse(e.value).find(item => item.id === ${JSON.stringify(existingRule.id)})?.name`),
          "Unsaved replacement name",
          "the edited name must reach the in-memory draft before Cancel",
        );
        const beforeCancel = await app.invoke("get_active_profile");
        assert.equal(
          beforeCancel?.translations?.find(item => item.id === existingRule.id)?.name,
          originalRuleName,
          "editing an existing action must remain local until Save",
        );
        await app.click(`${card} [data-role="translation-modal-cancel"]`);
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(!e || !e.open)"),
          "existing action edit modal closed after Cancel",
        );
        const afterCancel = await app.invoke("get_active_profile");
        assert.equal(
          afterCancel?.translations?.find(item => item.id === existingRule.id)?.name,
          originalRuleName,
          "Cancel must preserve the original saved action",
        );

        // Reopen the same action and explicitly Save a new name. This protects
        // both sides of the modal contract: Cancel discards, Save commits.
        await app.click(`${card} .translation-rule-tools > button:first-child`);
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open)"),
          "existing action reopened for explicit Save",
        );
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const label = [...card.querySelectorAll("label")].find(item =>
            item.querySelector(":scope > span")?.textContent.trim() === "Rule name"
          );
          const input = label?.querySelector('input[type="text"]');
          if (!input) throw new Error("Existing action name field is missing");
          input.value = "Saved action name";
          input.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        assert.equal(
          await app.query("#translations-json", `JSON.parse(e.value).find(item => item.id === ${JSON.stringify(existingRule.id)})?.name`),
          "Saved action name",
          "the edited name must reach the in-memory draft before Save",
        );
        await app.click(`${card} [data-role="translation-modal-save"]`);
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          return profile?.translations?.find(item => item.id === existingRule.id)?.name === "Saved action name";
        }, "explicit modal Save commits the changed action");

        await app.click("#translations-add-empty");
        const newCard = "#translations-visual-list .translation-rule-card:last-child";
        await eventually(
          () => app.query(`${newCard} dialog.translation-edit-modal`, "Boolean(e && e.open)"),
          "new action modal opened",
        );
        const newRuleId = await app.query("#translations-json", "JSON.parse(e.value).at(-1).id");
        assert.ok(newRuleId && newRuleId !== existingRule.id);
        const beforeNewCancel = await app.invoke("get_active_profile");
        assert.equal(
          beforeNewCancel?.translations?.some(item => item.id === newRuleId),
          false,
          "a newly created advanced action must not persist before Save",
        );
        await app.click(`${newCard} [data-role="translation-modal-cancel"]`);
        await eventually(
          () => app.query(`${newCard} dialog.translation-edit-modal`, "Boolean(!e || !e.open)"),
          "new action modal closed after Cancel",
        );
        const afterNewCancel = await app.invoke("get_active_profile");
        assert.equal(
          afterNewCancel?.translations?.some(item => item.id === newRuleId),
          false,
          "Cancel must remove a newly created unsaved action",
        );
      } finally {
        const current = await app.invoke("get_active_profile");
        await app.invoke("save_profile", {
          profile: {
            ...current,
            translations: original.translations ?? [],
            translation_folders: original.translation_folders ?? [],
            midi_input_mutes: original.midi_input_mutes ?? []
          },
          activate: true,
          createOnly: false
        });
      }
    },
  ],
  [
    "jog wheel mouse movement stores signed pixel steps with a raw-value condition",
    async (app) => {
      const original = await app.invoke("get_active_profile");
      try {
        await app.click('[data-page="bindings"]');
        await app.click("#bindings-view-actions");
        await app.invoke("save_profile", {
          profile: { ...original, translations: [], translation_folders: [], midi_input_mutes: [] },
          activate: true,
          createOnly: false
        });
        await reloadTranslations(
          app,
          state => state.translations.length === 0 && state.cardCount === 0,
          "empty MIDI action profile loaded before adding an advanced action",
        );
        await app.click("#translations-add-empty");
        const card = "#translations-visual-list .translation-rule-card:last-child";
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open)"),
          "new jog wheel action modal opened",
        );
        const ruleId = await app.query("#translations-json", "JSON.parse(e.value).at(-1).id");
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const action = card?.querySelector('[data-role="translation-action-type"]');
          if (!action) throw new Error("Action type selector is missing");
          action.value = "mouseMove";
          action.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        const modeSelector = `${card} [data-role="mouse-move-mode"]`;
        await eventually(
          () => app.query(card, 'Boolean(e.querySelector("[data-role=mouse-move-mode]"))'),
          "mouse movement mode selector mounted",
        );
        await app.query(
          modeSelector,
          "e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' })",
        );
        await app.shown(modeSelector);
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const mode = card?.querySelector('[data-role="mouse-move-mode"]');
          mode.value = "step";
          mode.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await eventually(
          () => app.query(card, 'Number([...e.querySelectorAll("label")].find(label => label.textContent.includes("Pixels per matching MIDI event"))?.querySelector("input")?.value) === 8'),
          "step mode uses a safe 8-pixel default",
        );
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const conditionLabel = [...card.querySelectorAll("label")].find(label =>
            label.textContent.includes("Match incoming raw MIDI value")
          );
          const condition = conditionLabel?.querySelector("select");
          if (!condition) throw new Error("Raw MIDI value condition selector is missing");
          condition.value = "oneOf";
          condition.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await eventually(
          () => app.query(card, 'Boolean([...e.querySelectorAll("input")].some(input => input.placeholder === "0, 1, 126, 127"))'),
          "raw MIDI value list field shown",
        );
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const values = [...card.querySelectorAll("input")].find(input => input.placeholder === "0, 1, 126, 127");
          if (!values) throw new Error("Raw MIDI value list field is missing");
          values.value = "126, 127";
          values.dispatchEvent(new Event("change", { bubbles: true }));
          const scaleLabel = [...card.querySelectorAll("label")].find(label =>
            label.textContent.includes("Pixels per matching MIDI event")
          );
          const scale = scaleLabel?.querySelector('input[type="number"]');
          if (!scale) throw new Error("Step pixel amount field is missing");
          scale.value = "-8";
          scale.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const mode = card?.querySelector('[data-role="mouse-move-mode"]');
          if (!mode) throw new Error("Mouse movement mode selector is missing");
          mode.value = "trigger";
          mode.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await eventually(
          () => app.query(card, 'Number([...e.querySelectorAll("label")].find(label => label.textContent.includes("Pixels per activation"))?.querySelector("input")?.value) === -8'),
          "custom signed movement amount is preserved when switching modes",
        );
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const mode = card?.querySelector('[data-role="mouse-move-mode"]');
          if (!mode) throw new Error("Mouse movement mode selector is missing");
          mode.value = "step";
          mode.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await eventually(
          () => app.query(card, 'Number([...e.querySelectorAll("label")].find(label => label.textContent.includes("Pixels per matching MIDI event"))?.querySelector("input")?.value) === -8'),
          "custom signed movement amount remains unchanged when returning to jog mode",
        );
        await app.click(`${card} [data-role="translation-modal-save"]`);
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          const rule = profile?.translations?.find(item => item.id === ruleId);
          return rule?.action?.type === "mouseMove"
            && rule.action.mode === "step"
            && rule.action.axis === "horizontal"
            && rule.action.scale === -8
            && rule.value_match?.mode === "oneOf"
            && JSON.stringify(rule.value_match.values) === JSON.stringify([126, 127]);
        }, "jog wheel left mouse step persisted");
      } finally {
        const current = await app.invoke("get_active_profile");
        await app.invoke("save_profile", {
          profile: {
            ...current,
            translations: original.translations ?? [],
            translation_folders: original.translation_folders ?? [],
            midi_input_mutes: original.midi_input_mutes ?? []
          },
          activate: true,
          createOnly: false
        });
      }
    },
  ],
  [
    "button mouse movement uses a threshold-triggered signed pixel offset",
    async (app) => {
      const original = await app.invoke("get_active_profile");
      try {
        await app.click('[data-page="bindings"]');
        await app.click("#bindings-view-actions");
        await app.invoke("save_profile", {
          profile: { ...original, translations: [], translation_folders: [], midi_input_mutes: [] },
          activate: true,
          createOnly: false
        });
        await reloadTranslations(
          app,
          state => state.translations.length === 0 && state.cardCount === 0,
          "empty MIDI action profile loaded before button mouse movement setup",
        );
        await app.click("#translations-add-empty");
        const card = "#translations-visual-list .translation-rule-card:last-child";
        await eventually(() => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open)"), "new button mouse action modal opened");
        const ruleId = await app.query("#translations-json", "JSON.parse(e.value).at(-1).id");
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const action = card?.querySelector('[data-role="translation-action-type"]');
          if (!action) throw new Error("Action type selector is missing");
          action.value = "mouseMove";
          action.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        const modeSelector = `${card} [data-role="mouse-move-mode"]`;
        await eventually(
          () => app.query(card, 'Boolean(e.querySelector("[data-role=mouse-move-mode]"))'),
          "relative mouse movement mode selector mounted",
        );
        await app.query(
          modeSelector,
          "e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' })",
        );
        await app.shown(modeSelector);
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const mode = card?.querySelector('[data-role="mouse-move-mode"]');
          if (!mode) throw new Error("Mouse movement mode selector is missing");
          mode.value = "trigger";
          mode.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await eventually(
          () => app.query(card, 'Boolean([...e.querySelectorAll("label")].some(label => label.textContent.includes("Pixels per activation")) && [...e.querySelectorAll("label")].some(label => label.textContent.includes("Trigger threshold")))'),
          "button-trigger pixel and threshold fields shown",
        );
        await eventually(
          () => app.query(card, 'Number([...e.querySelectorAll("label")].find(label => label.textContent.includes("Pixels per activation"))?.querySelector("input")?.value) === 40'),
          "trigger mode uses a safe 40-pixel default",
        );
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const findNumber = text => [...card.querySelectorAll("label")]
            .find(label => label.textContent.includes(text))
            ?.querySelector('input[type="number"]');
          const pixels = findNumber("Pixels per activation");
          const threshold = findNumber("Trigger threshold");
          if (!pixels || !threshold) throw new Error("Button-trigger movement fields are missing");
          pixels.value = "-42";
          pixels.dispatchEvent(new Event("change", { bubbles: true }));
          threshold.value = "0.7";
          threshold.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await app.click(`${card} [data-role="translation-modal-save"]`);
        await eventually(async () => {
          const profile = await app.invoke("get_active_profile");
          const action = profile?.translations?.find(item => item.id === ruleId)?.action;
          return action?.type === "mouseMove"
            && action.mode === "trigger"
            && action.axis === "horizontal"
            && action.scale === -42
            && action.threshold === 0.7;
        }, "button-trigger mouse offset persisted");
      } finally {
        const current = await app.invoke("get_active_profile");
        await app.invoke("save_profile", {
          profile: {
            ...current,
            translations: original.translations ?? [],
            translation_folders: original.translation_folders ?? [],
            midi_input_mutes: original.midi_input_mutes ?? []
          },
          activate: true,
          createOnly: false
        });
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
        await reloadTranslations(
          app,
          state => state.translations.length === 0 && state.cardCount === 0,
          "empty MIDI action profile loaded before structured editor setup",
        );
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
        const profileBeforeModalSave = await app.invoke("get_active_profile");
        assert.equal(
          (profileBeforeModalSave?.translations ?? []).some(t => t.id === generatedRuleId),
          false,
          "editing a new action in its modal must not autosave it",
        );
        await app.click(`${card} [data-role="translation-modal-save"]`);
        await eventually(
          () => app.query(`${card} dialog.translation-edit-modal`, "Boolean(!e || !e.open)"),
          "translation action modal closed after explicit Save",
        );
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
    "translation modal Cancel discards existing action edits without autosaving",
    async (app) => {
      const original = await app.invoke("get_active_profile");
      const originalRule = {
        id: "e2e-modal-cancel",
        name: "Original action name",
        enabled: true,
        input: { device_id: null, channel: null, controller: 12, message_type: "ControlChange", direction: "any" },
        scope: { mode: "global" },
        action: { type: "keyChord", keys: ["SPACE"], stroke_type: "stroke", hold_mode: "match", hold_duration_ms: 100 },
        input_min: 0,
        input_max: 127,
        output_min: 0,
        output_max: 1,
        curve: "linear",
        deadzone: 0,
        value_match: { mode: "any" },
        consume_event: false,
        cooldown_ms: 0,
      };
      try {
        await app.click('[data-page="bindings"]');
        await app.click("#bindings-view-actions");
        await app.invoke("save_profile", {
          profile: {
            ...original,
            translations: [originalRule],
            translation_folders: [],
            midi_input_mutes: [],
          },
          activate: true,
          createOnly: false,
        });
        await reloadTranslations(
          app,
          state => state.translations.length === 1 && state.translations[0]?.id === originalRule.id && state.cardCount === 1,
          "saved existing action profile reloaded",
        );
        const card = "#translations-visual-list .translation-rule-card:first-child";
        await eventually(() => app.query(card, "Boolean(e && e.isConnected)"), "existing action card rendered");
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const edit = [...card.querySelectorAll("button")].find(button => button.textContent.trim() === "Edit");
          if (!edit) throw new Error("Edit button is missing");
          edit.click();
        })()`);
        await eventually(() => app.query(`${card} dialog.translation-edit-modal`, "Boolean(e && e.open)"), "existing action modal opened");
        await app.eval(`(() => {
          const card = document.querySelector(${JSON.stringify(card)});
          const label = [...card.querySelectorAll("label")].find(item =>
            item.querySelector(":scope > span")?.textContent.trim() === "Rule name"
          );
          const input = label?.querySelector('input[type="text"]');
          if (!input) throw new Error("Rule name field is missing");
          input.value = "This edit must be discarded";
          input.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        const beforeCancel = await app.invoke("get_active_profile");
        assert.equal(beforeCancel?.translations?.[0]?.name, "Original action name",
          "modal edits must not reach the active profile before Save");
        await app.click(`${card} [data-role="translation-modal-cancel"]`);
        await eventually(() => app.query(`${card} dialog.translation-edit-modal`, "Boolean(!e || !e.open)"), "modal closed after Cancel");
        await new Promise(resolve => setTimeout(resolve, 750));
        const afterCancel = await app.invoke("get_active_profile");
        assert.equal(afterCancel?.translations?.[0]?.name, "Original action name",
          "Cancel must discard edits instead of allowing a delayed autosave");
        assert.equal(
          await app.query("#translations-json", "JSON.parse(e.value)[0].name"),
          "Original action name",
          "editor draft must be restored after Cancel",
        );
      } finally {
        const current = await app.invoke("get_active_profile");
        await app.invoke("save_profile", {
          profile: {
            ...current,
            translations: original.translations ?? [],
            translation_folders: original.translation_folders ?? [],
            midi_input_mutes: original.midi_input_mutes ?? [],
          },
          activate: true,
          createOnly: false,
        });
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
        await reloadTranslations(
          app,
          state => state.translations.length === 0 && state.cardCount === 0,
          "empty MIDI action profile loaded before folder setup",
        );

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
        await app.click(`${card} [data-role="translation-modal-save"]`);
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
