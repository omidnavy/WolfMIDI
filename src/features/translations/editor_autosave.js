/** Debounced autosave lifecycle for the MIDI Actions editor. */
export function createEditorAutosave({
  windowRef = window,
  getProfileName,
  save,
  report,
  delayMs = 550,
}) {
  let revision = 0;
  let lastSavedRevision = 0;
  let timer = 0;
  let running = null;

  function hasPendingChanges() {
    return revision > lastSavedRevision;
  }

  function markSaved(targetRevision) {
    lastSavedRevision = Math.max(lastSavedRevision, Number(targetRevision) || 0);
  }

  function schedule() {
    revision += 1;
    if (timer) windowRef.clearTimeout(timer);
    if (!getProfileName()) {
      report("Waiting for the active profile before autosaving…");
      return;
    }
    report("Unsaved MIDI changes · autosaving…");
    timer = windowRef.setTimeout(() => {
      timer = 0;
      void run(revision);
    }, delayMs);
  }

  function run(targetRevision) {
    if (running) {
      return running.then((success) => {
        if (!success) return false;
        return hasPendingChanges() ? run(revision) : true;
      });
    }
    const current = (async () => {
      try {
        return await save({ automatic: true, targetRevision });
      } finally {
        if (running === current) running = null;
      }
    })();
    running = current;
    return current;
  }

  async function flush() {
    if (timer) {
      windowRef.clearTimeout(timer);
      timer = 0;
    }
    if (!hasPendingChanges()) {
      return running ? await running : true;
    }
    // Startup can expose the editor before the first profile activation. Do
    // not block that activation; the profile-loaded handler will assign the
    // now-known target profile and flush these pending changes safely.
    if (!getProfileName()) return true;
    while (hasPendingChanges()) {
      if (running) {
        const completed = await running;
        if (!completed) return false;
        continue;
      }
      const completed = await run(revision);
      if (!completed) return false;
    }
    return true;
  }

  function reset() {
    if (timer) windowRef.clearTimeout(timer);
    timer = 0;
    revision = 0;
    lastSavedRevision = 0;
  }

  return {
    schedule,
    flush,
    reset,
    markSaved,
    hasPendingChanges,
    getRevision: () => revision,
  };
}
