import {
  normalizeMidiPreference as toClientMidiDevicePreference,
  buildPersistedMidiPreference as buildPersistedMidiDevicePreference,
} from "../../../core/midi_preferences.js";
import { fromOsdSettings, DEFAULT_OSD_SETTINGS } from "../../../core/osd_settings.js";
import { createProfileWriteQueue } from "../write_queue.js";

/** profile loading workflow. */
export function createProfileLoading({
  applyOsdSettings,
  bindingFallbackName,
  buildPersistedOsdSettings,
  closeProfileDropdown,
  defaults,
  flushProfileSave,
  getActiveProfileName,
  getCurrentMidiPreference,
  getOsdSettings,
  getPluginHost,
  invoke,
  normalizeBinding,
  normalizeProfileName,
  onProfileLoaded,
  refreshProfiles,
  renderBindings,
  setActiveProfileMidiPreference,
  setActiveProfileName,
  setBindings,
  setOsdSettings,
  setProfilePluginSettings,
  setProfileSelection,
  startPluginHostIfNeeded,
  targetState,
  showAlert,
  t,
  setProfileLoadingBusy = () => {},
}) {
  // Serialize profile transitions so rapid MIDI profile buttons execute in order.
  // This queue is separate from profile writes because a transition flushes those
  // writes and can enqueue new ones while MIDI routes are being reconciled.
  const transitions = createProfileWriteQueue();
  let pendingOperations = 0;
  const enqueue = (operation) => async (...args) => {
    if (++pendingOperations === 1) setProfileLoadingBusy(true);
    try {
      return await transitions.run(() => operation(...args));
    } finally {
      if (--pendingOperations === 0) setProfileLoadingBusy(false);
    }
  };
  async function loadProfileByName(name, options = {}) {
    const {
      applyOsd = true,
      persistActiveProfile = true,
      render = true,
      startPlugins = true,
      syncMidi = true,
      fromMidi = false,
    } = options && typeof options === "object" ? options : {};
    const n = String(name || "").trim();
    const activeProfileName =
      typeof getActiveProfileName === "function" ? getActiveProfileName() : "";
    // Check after earlier transitions complete: A → B → A must end on A.
    if (!n || (fromMidi && n === activeProfileName)) return;
    // Do not switch profiles while debounced MIDI editor changes are pending.
    // A failed autosave aborts the switch instead of silently discarding edits.
    if (typeof window !== "undefined" && typeof window.__wolfmidiFlushMidiEditorAutosave === "function") {
      const flushed = await window.__wolfmidiFlushMidiEditorAutosave();
      if (flushed === false) throw new Error("Could not autosave MIDI Actions. The profile was not switched so your edits are preserved.");
    }
    await flushProfileSave();
    if (options.checkpoint !== false) await targetState?.beforeSwitch();
    let profile;
    try {
      profile = await invoke("load_profile", { name: n, captureCurrent: !targetState && options.checkpoint !== false });
    } catch (error) {
      targetState?.resume();
      throw error;
    }

    if (typeof setActiveProfileName === "function") {
      setActiveProfileName(profile.name);
    }
    try {
      localStorage.setItem("activeProfileName", profile.name);
    } catch {}
    if (persistActiveProfile) {
      await invoke("set_active_profile_preference", { profileName: profile.name }).catch(() => {});
    }

    const pps =
      profile.plugin_settings && typeof profile.plugin_settings === "object" ? profile.plugin_settings : {};
    if (typeof setProfilePluginSettings === "function") {
      setProfilePluginSettings(pps);
    }
    const midiPref = toClientMidiDevicePreference({
      ...(profile.midi_device_preference || {}),
      midi_device_preference_set: profile.midi_device_preference_set,
    });
    if (typeof setActiveProfileMidiPreference === "function") {
      setActiveProfileMidiPreference(midiPref);
    }

    const nextBindings = (profile.bindings || []).map((binding, index) => {
      const normalized = typeof normalizeBinding === "function" ? normalizeBinding(binding) : { ...binding };
      normalized.name =
        normalized.name?.trim() ||
        (typeof bindingFallbackName === "function"
          ? bindingFallbackName(normalized, index)
          : normalized.name || "Binding");
      return normalized;
    });
    if (typeof setBindings === "function") {
      setBindings(nextBindings);
    }

    const host = typeof getPluginHost === "function" ? getPluginHost() : null;
    if (host) {
      try {
        host.setBindings(nextBindings);
      } catch {}
      try {
        host.setProfileState({ name: profile.name, plugin_settings: pps });
      } catch {}
    }
    if (startPlugins && typeof startPluginHostIfNeeded === "function") {
      await startPluginHostIfNeeded().catch(() => {});
    }
    await targetState?.loaded(profile);

    if (profile.osd_settings) {
      const nextOsd = fromOsdSettings(profile.osd_settings, {
        ...DEFAULT_OSD_SETTINGS,
        ...defaults,
        enabled: false,
      });
      if (typeof setOsdSettings === "function") {
        setOsdSettings(nextOsd);
      }
      if (applyOsd && typeof applyOsdSettings === "function") {
        await applyOsdSettings(nextOsd);
      }
    }

    if (render && typeof renderBindings === "function") {
      renderBindings();
    }
    setProfileSelection(profile.name);
    if (syncMidi && typeof onProfileLoaded === "function") {
      await onProfileLoaded({
        name: profile.name,
        midiDevicePreference: midiPref,
        midiDevicePreferenceSet: Boolean(profile.midi_device_preference_set || midiPref.configured),
      });
    }
    // Feature modules load alongside app startup; notify them only after the
    // backend has activated the profile and all profile state is synchronized.
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("wolfmidi:profile-loaded", {
        detail: {
          profileName: profile.name,
          forceMidiEditorReload: options.forceMidiEditorReload === true,
        },
      }));
    }
    if (fromMidi) await refreshProfiles(profile.name);
    return profile;
  }

  async function deleteProfileByName(name) {
    const n = String(name || "").trim();
    if (!n || n === "Default") return;
    if (typeof window !== "undefined" && typeof window.__wolfmidiFlushMidiEditorAutosave === "function") {
      const flushed = await window.__wolfmidiFlushMidiEditorAutosave();
      if (flushed === false) throw new Error("Could not autosave MIDI Actions. The profile was not deleted so your edits are preserved.");
    }
    await flushProfileSave();
    await invoke("delete_profile", { name: n });

    const current = typeof getActiveProfileName === "function" ? getActiveProfileName() || "" : "";
    if (n === current) {
      let profiles = await invoke("list_profiles");

      const hasDefault = profiles.some((p) => p && p.name === "Default");
      if (!hasDefault) {
        await invoke("save_profile", {
          profile: {
            name: "Default",
            bindings: [],
            osd_settings: buildPersistedOsdSettings(
              typeof getOsdSettings === "function" ? getOsdSettings() || defaults : defaults,
            ),
            plugin_settings: {},
            midi_device_preference: buildPersistedMidiDevicePreference(
              typeof getCurrentMidiPreference === "function" ? getCurrentMidiPreference() : null,
            ),
            midi_device_preference_set: true,
          },
        });
        profiles = await invoke("list_profiles");
      }

      const fallbackName =
        profiles.find((p) => p && p.name === "Default")?.name || profiles[0]?.name || "Default";

      await loadProfileByName(fallbackName);
      await refreshProfiles(fallbackName);
      return;
    }
    await refreshProfiles(
      typeof getActiveProfileName === "function" ? getActiveProfileName() || "Default" : "Default",
    );
  }

  async function createProfileByName(rawName) {
    const name = normalizeProfileName(rawName);
    if (!name) return;
    await flushProfileSave();
    const profiles = await invoke("list_profiles");
    if (profiles.some((profile) => profile.name === name)) {
      await showAlert?.(t("profiles.alreadyExistsTitle"), t("profiles.alreadyExistsMessage", { name }));
      return false;
    }
    await invoke("save_profile", {
      activate: false,
      createOnly: true,
      profile: {
        name,
        bindings: [],
        osd_settings: buildPersistedOsdSettings(
          typeof getOsdSettings === "function" ? getOsdSettings() || defaults : defaults,
        ),
        plugin_settings: {},
        midi_device_preference: buildPersistedMidiDevicePreference({ routes: [] }),
        midi_device_preference_set: true,
      },
    });
    await loadProfileByName(name);
    await refreshProfiles(name);
    closeProfileDropdown();
    return true;
  }

  return {
    loadProfileByName: enqueue(loadProfileByName),
    deleteProfileByName: enqueue(deleteProfileByName),
    createProfileByName: enqueue(createProfileByName),
    flushTransitions: transitions.flush,
  };
}
