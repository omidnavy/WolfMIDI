// One queue serializes every full-profile writer: bindings, preferences, MIDI Actions, and MIDI reconciliation.
import { createProfileWriteQueue } from "../features/profiles/write_queue.js";

export const profileWriteQueue = createProfileWriteQueue();

export function enqueueProfileSave(operation) {
  if (typeof operation !== "function") {
    return Promise.reject(new TypeError("Profile save operation must be a function."));
  }
  return profileWriteQueue.run(operation);
}

export function flushProfileSave() {
  return profileWriteQueue.flush();
}
