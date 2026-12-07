// Serialize full-profile saves across the original MIDIMaster settings editor
// and the WolfMIDI translation editor. Every writer must read the active
// snapshot inside this queue before changing its own fields.
let saveTail = Promise.resolve();

export function enqueueProfileSave(operation) {
  if (typeof operation !== "function") {
    return Promise.reject(new TypeError("Profile save operation must be a function."));
  }
  const run = saveTail.catch(() => {}).then(operation);
  saveTail = run.catch(() => {});
  return run;
}
