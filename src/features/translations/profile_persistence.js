import { enqueueProfileSave } from "../../app/profile_save_queue.js";

/** Validate and persist all WolfMIDI translation-editor fields as one profile update. */
export async function saveTranslationsToProfile({
  invoke,
  profileName,
  translationsText,
  modifiersText,
  inputMutes,
  translationFolders = [],
  automatic = false,
  targetRevision = 0,
  markSaved = () => {},
  report,
  modifierStatus,
}) {
  if (typeof invoke !== "function") {
    report("Tauri API is unavailable.", true);
    return false;
  }

  let translations;
  let modifiers;
  try {
    translations = JSON.parse(translationsText || "[]");
    modifiers = JSON.parse(modifiersText || "[]");
    if (!Array.isArray(translations)) throw new Error("Translations root must be an array.");
    if (!Array.isArray(modifiers)) throw new Error("MIDI modifiers root must be an array.");
    const ids = new Set();
    for (const [index, item] of translations.entries()) {
      if (!item || typeof item !== "object" || !item.id || !item.name || !item.input || !item.action) {
        throw new Error(`Rule ${index + 1}: ID, name, input, and action are required.`);
      }
      if (ids.has(item.id)) throw new Error(`Duplicate translation ID: ${item.id}`);
      ids.add(item.id);
      const numeric = [item.input_min ?? 0, item.input_max ?? 127, item.output_min ?? 0, item.output_max ?? 1, item.deadzone ?? 0, item.cooldown_ms ?? 0];
      if (numeric.some(value => !Number.isFinite(Number(value)))) throw new Error(`${item.name}: all range values must be finite numbers.`);
      if (Number(item.input_min ?? 0) < 0 || Number(item.input_max ?? 127) > 16383 || Number(item.input_min ?? 0) > Number(item.input_max ?? 127)) throw new Error(`${item.name}: input range must be ordered and within 0–16383.`);
      if ([item.output_min ?? 0, item.output_max ?? 1].some(value => Number(value) < 0 || Number(value) > 1)) throw new Error(`${item.name}: output range must be within 0–1.`);
      if (Number(item.deadzone ?? 0) < 0 || Number(item.deadzone ?? 0) > 0.99) throw new Error(`${item.name}: deadzone must be within 0–0.99.`);
      if (!Number.isInteger(Number(item.cooldown_ms ?? 0)) || Number(item.cooldown_ms ?? 0) < 0 || Number(item.cooldown_ms ?? 0) > 3_600_000) throw new Error(`${item.name}: cooldown must be between 0 and 3600 seconds.`);
      if (item.input.channel != null && (item.input.channel < 0 || item.input.channel > 15)) throw new Error(`${item.name}: input channel must be 0–15.`);
      if (item.input.controller != null && (item.input.controller < 0 || item.input.controller > 127)) throw new Error(`${item.name}: input controller/note must be 0–127.`);
      const condition = item.value_match ?? { mode: "any" };
      if (!condition || typeof condition !== "object" || !["any", "exact", "oneOf", "range", "greaterThan", "lessThan"].includes(condition.mode)) {
        throw new Error(`${item.name}: raw MIDI value condition must be any, exact, oneOf, range, greaterThan, or lessThan.`);
      }
      const conditionValues = condition.mode === "range" ? [condition.min, condition.max]
        : condition.mode === "oneOf" ? condition.values
          : condition.mode === "any" ? [] : [condition.value];
      if (!Array.isArray(conditionValues) || conditionValues.some(value => !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 16383)) throw new Error(`${item.name}: raw MIDI value condition must use integers from 0 to 16383.`);
      if (condition.mode === "oneOf" && (conditionValues.length < 1 || conditionValues.length > 256 || new Set(conditionValues.map(Number)).size !== conditionValues.length)) throw new Error(`${item.name}: value list must contain 1–256 unique values.`);
      if (condition.mode === "range" && Number(condition.min) > Number(condition.max)) throw new Error(`${item.name}: raw MIDI value range minimum cannot exceed maximum.`);
      if (item.action?.type === "mouseMove") {
        const moveMode = item.action.mode ?? "continuous";
        if (!["continuous", "step", "trigger"].includes(moveMode)) throw new Error(`${item.name}: mouse movement mode must be continuous, step, or trigger.`);
        if (moveMode === "step" && condition.mode === "any") {
          throw new Error(`${item.name}: jog / encoder mouse movement needs an exact, oneOf, or range raw MIDI value condition.`);
        }
        if (moveMode === "trigger") {
          const threshold = Number(item.action.threshold ?? 0.5);
          if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
            throw new Error(`${item.name}: mouse movement trigger threshold must be between 0 and 1.`);
          }
        }
      }
    }
    if (!Array.isArray(inputMutes)) throw new Error("MIDI input filters must be an array.");
    if (inputMutes.length > 256) throw new Error("A profile can contain at most 256 MIDI input mutes.");
    const muteIds = new Set();
    for (const mute of inputMutes) {
      if (!mute || typeof mute !== "object" || !String(mute.id || "").trim() || !String(mute.name || "").trim()) throw new Error("Every MIDI input mute needs an ID and name.");
      if (muteIds.has(mute.id)) throw new Error(`Duplicate MIDI input mute ID: ${mute.id}`);
      muteIds.add(mute.id);
      if (mute.channel != null && (!Number.isInteger(Number(mute.channel)) || Number(mute.channel) < 0 || Number(mute.channel) > 15)) throw new Error(`${mute.name}: channel must be 0–15.`);
      if (mute.controller != null && (!Number.isInteger(Number(mute.controller)) || Number(mute.controller) < 0 || Number(mute.controller) > 127)) throw new Error(`${mute.name}: controller/note must be 0–127.`);
    }
    for (const item of modifiers) {
      if (!item || typeof item !== "object" || !item.id || !item.name) {
        throw new Error("Every MIDI modifier needs id and name fields.");
      }
    }
  } catch (error) {
    report(`Invalid JSON/configuration: ${error.message}`, true);
    return false;
  }

  if (!profileName) {
    report("No active profile is ready yet. MIDI changes have not been saved.", true);
    return false;
  }

  const translationsSnapshot = structuredClone(translations);
  const modifiersSnapshot = structuredClone(modifiers);
  const mutesSnapshot = structuredClone(inputMutes);
  const knownTranslationIds = new Set(translationsSnapshot.map(item => String(item?.id || "")));
  const assignedTranslationIds = new Set();
  const foldersSnapshot = (Array.isArray(translationFolders) ? translationFolders : []).map(folder => ({
    id: String(folder?.id || "").trim(),
    name: String(folder?.name || "").trim(),
    enabled: folder?.enabled !== false,
    translation_ids: [...new Set((Array.isArray(folder?.translation_ids) ? folder.translation_ids : [])
      .map(String).filter(id => knownTranslationIds.has(id) && !assignedTranslationIds.has(id) && assignedTranslationIds.add(id)))]
  }));
  const savingProfileName = profileName;
  try {
    await enqueueProfileSave(async () => {
      // Read the complete current snapshot inside the common queue. This
      // serializes MIDI autosaves with ordinary MIDIMaster settings saves.
      const profile = await invoke("get_active_profile");
      if (!profile) throw new Error("No active profile is loaded.");
      if (profile.name !== savingProfileName) {
        throw new Error(`The active profile is now '${profile.name}', not '${savingProfileName}'. No MIDI data was written to the wrong profile.`);
      }
      profile.translations = translationsSnapshot;
      profile.translation_folders = foldersSnapshot;
      profile.midi_modifiers = modifiersSnapshot;
      profile.midi_input_mutes = mutesSnapshot;
      await invoke("save_profile", { profile, activate: true, createOnly: false });
    });
    markSaved(targetRevision);
    if (modifierStatus) modifierStatus.textContent = `Saved ${modifiersSnapshot.length} modifiers to ${savingProfileName}.`;
    report(`${automatic ? "Autosaved" : "Saved"} ${translationsSnapshot.length} MIDI actions in ${foldersSnapshot.length} folders, ${mutesSnapshot.length} input filters, and ${modifiersSnapshot.length} modifiers to ${savingProfileName}.`);
    return true;
  } catch (error) {
    report(`${automatic ? "Autosave" : "Save"} failed: ${error}`, true);
    if (modifierStatus) modifierStatus.textContent = `Save failed: ${error}`;
    return false;
  }
}
