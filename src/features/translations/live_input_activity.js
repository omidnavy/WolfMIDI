/** Return whether a received MIDI input event belongs to a rule's input signal.
 * Value conditions are intentionally ignored: this indicator diagnoses the
 * incoming signal itself, not whether a particular value condition fired.
 */
export function midiInputMatchesEvent(input, event) {
  if (!input || typeof input !== "object" || !event || typeof event !== "object") return false;

  const expectedType = String(input.message_type || "ControlChange");
  const actualType = String(event.msg_type || event.message_type || event.msgType || "ControlChange");
  if (expectedType !== actualType) return false;

  const expectedDevice = input.device_id == null ? "" : String(input.device_id).trim();
  const actualDevice = event.device_id == null ? "" : String(event.device_id).trim();
  if (expectedDevice && expectedDevice !== actualDevice) return false;

  if (input.channel != null && input.channel !== "" && Number(input.channel) !== Number(event.channel)) return false;
  if (input.controller != null && input.controller !== "" && Number(input.controller) !== Number(event.controller)) return false;

  return true;
}

export function matchingMidiRuleIndexes(rules, event) {
  if (!Array.isArray(rules)) return [];
  const matches = [];
  rules.forEach((rule, index) => {
    if (midiInputMatchesEvent(rule?.input, event)) matches.push(index);
  });
  return matches;
}
