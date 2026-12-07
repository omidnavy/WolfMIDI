import { ensureBindingShape } from "../shape_helpers.js";

/** binding persistence workflow. */
export function createBindingPersistence({
  getBindings,
  getHost,
  getProfileName,
  invoke,
  saveProfile,
  setBindings,
}) {
  function cloneBinding(binding) {
    return structuredClone(binding);
  }

  function bindingSnapshot(bindings) {
    return JSON.stringify(Array.isArray(bindings) ? bindings : []);
  }

  async function persistBindingBackend(binding) {
    ensureBindingShape(binding);
    if (Array.isArray(binding.modifiers))
      binding.modifiers = binding.modifiers.filter(
        (item) => item.control?.device_id,
      );
    await invoke("add_binding", { binding });
  }

  function syncPluginHostBindings() {
    try {
      const host = typeof getHost === "function" ? getHost() : null;
      host?.setBindings?.(getBindings());
    } catch {}
  }

  function scheduleProfileSave(reason = "binding update") {
    if (typeof saveProfile !== "function") return Promise.resolve();
    const promise = saveProfile();
    promise?.catch?.((err) => {
      console.error(`Failed to save profile after ${reason}:`, err);
    });
    return promise;
  }

  function finishBindingUiMutation(reason = "binding update") {
    syncPluginHostBindings();
    scheduleProfileSave(reason);
  }

  /**
   * Atomically commit a complete binding-list edit through the native profile
   * transaction. This preserves translations, MIDI modifiers, input mutes,
   * plugin settings, and every other profile field while upserting only the
   * bindings that actually changed.
   */
  async function applyList(previous, next) {
    if (typeof invoke !== "function") {
      throw new Error("Binding persistence is unavailable.");
    }
    if (typeof setBindings !== "function") {
      throw new Error("Binding state cannot be updated after a native commit.");
    }

    const before = Array.isArray(previous) ? previous : [];
    const after = Array.isArray(next) ? next : [];
    const activeBindings = typeof getBindings === "function" ? getBindings() : before;

    // Do not allow a delayed MIDI-learn completion to overwrite a newer set
    // of edits that arrived while the device was being learned.
    if (bindingSnapshot(activeBindings) !== bindingSnapshot(before)) {
      throw new Error("Bindings changed while MIDI learning was in progress. Please learn the control again.");
    }

    const expectedProfile = String(
      typeof getProfileName === "function" ? getProfileName() || "" : "",
    ).trim();
    if (!expectedProfile) {
      throw new Error("No active profile is available for this binding edit.");
    }

    const beforeById = new Map(before.map((binding) => [String(binding.id), binding]));
    const nextIds = after.map((binding) => String(binding?.id || ""));
    if (nextIds.some((id) => !id) || new Set(nextIds).size !== nextIds.length) {
      throw new Error("The edited binding list contains a missing or duplicate ID.");
    }

    const upsert = [];
    for (const binding of after) {
      const id = String(binding.id);
      const old = beforeById.get(id);
      if (!old || JSON.stringify(old) !== JSON.stringify(binding)) {
        const updated = cloneBinding(binding);
        ensureBindingShape(updated);
        if (Array.isArray(updated.modifiers)) {
          updated.modifiers = updated.modifiers.filter(
            (item) => item.control?.device_id,
          );
        }
        upsert.push(updated);
      }
    }

    const nextIdSet = new Set(nextIds);
    const removeIds = before
      .filter((binding) => !nextIdSet.has(String(binding.id)))
      .map((binding) => String(binding.id));

    // The Rust command applies this as a single transaction against the
    // expected profile and preserves the original ordering of all rows.
    const committedIds = await invoke("edit_profile_bindings", {
      expectedProfile,
      edits: {
        upsert,
        removeIds,
        order: nextIds,
      },
    });

    if (
      !Array.isArray(committedIds) ||
      committedIds.length !== nextIds.length ||
      committedIds.some((id, index) => String(id) !== nextIds[index])
    ) {
      throw new Error("The native binding transaction returned an unexpected binding order.");
    }

    setBindings(after);
    syncPluginHostBindings();
    return after;
  }

  return {
    applyList,
    persistBindingBackend,
    syncPluginHostBindings,
    finishBindingUiMutation,
  };
}
