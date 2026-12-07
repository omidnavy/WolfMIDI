import { matchingMidiRuleIndexes } from "./live_input_activity.js";

/** Attach a short-lived receiving pulse to each rule's input badge. */
export function initializeLiveInputBadges({ windowRef, visualList, getRules }) {
  const activityUntil = new Map();
  const activityTimers = new Map();
  const activityDurationMs = 520;

  function currentRules() {
    const rules = getRules?.();
    return Array.isArray(rules) ? rules : [];
  }

  function setBadgeState(badge, receiving) {
    if (!badge) return;
    badge.classList.toggle("is-receiving", receiving);
    badge.title = receiving ? "Receiving this MIDI input" : "Waiting for this MIDI input";
    badge.setAttribute("aria-label", receiving ? "MIDI input receiving" : "MIDI input waiting");
  }

  function scheduleExpiry(ruleId) {
    const previous = activityTimers.get(ruleId);
    if (previous) windowRef.clearTimeout(previous);
    const until = activityUntil.get(ruleId) || 0;
    const delay = Math.max(0, until - Date.now()) + 24;
    const timer = windowRef.setTimeout(() => {
      activityTimers.delete(ruleId);
      if ((activityUntil.get(ruleId) || 0) > Date.now()) {
        scheduleExpiry(ruleId);
        return;
      }
      activityUntil.delete(ruleId);
      const index = currentRules().findIndex((rule, ruleIndex) => String(rule?.id || `rule-${ruleIndex}`) === ruleId);
      if (index >= 0) {
        const badge = visualList?.querySelector(`[data-rule-index="${index}"] [data-input-activity-badge]`);
        setBadgeState(badge, false);
      }
    }, delay);
    activityTimers.set(ruleId, timer);
  }

  function markRuleActivity(rule, index) {
    const ruleId = String(rule?.id || `rule-${index}`);
    activityUntil.set(ruleId, Date.now() + activityDurationMs);
    const badge = visualList?.querySelector(`[data-rule-index="${index}"] [data-input-activity-badge]`);
    setBadgeState(badge, true);
    scheduleExpiry(ruleId);
  }

  function handleLiveMidiInput(event) {
    const rules = currentRules();
    for (const index of matchingMidiRuleIndexes(rules, event?.detail)) {
      markRuleActivity(rules[index], index);
    }
  }

  windowRef.addEventListener("wolfmidi:midi-event-received", handleLiveMidiInput);

  // Rendering is intentionally kept outside this module, but the activity
  // timestamps remain private. A freshly-rendered badge can ask this owner
  // whether its rule is still inside the receiving pulse window.
  function syncBadge(badge, ruleId) {
    const activeUntil = activityUntil.get(String(ruleId)) || 0;
    const receiving = activeUntil > Date.now();
    setBadgeState(badge, receiving);
    return receiving;
  }

  return { syncBadge };
}
