import assert from "node:assert/strict";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { eventually } from "./desktop.mjs";

export const synth = "Microsoft GS Wavetable Synth";
export const desk = { inputs: ["Desk"], outputs: [synth, "Desk"] };
export const route = {
  input_device_id: "midi:0",
  input_device_name: "Desk",
  output_device_id: "midi:1",
  output_device_name: "Desk",
  enabled: true,
  periodic_feedback: false,
};

export function buttonBinding(id = "midi-e2e-button", controller = 32) {
  return {
    id,
    name: id,
    device_id: route.input_device_id,
    control: { channel: 0, controller, msg_type: "Note" },
    control_kind: "Button",
    targets: [{
      Integration: {
        integration_id: "e2e-midi",
        kind: "button",
        data: { identifier: id, action_kind: "stateful" },
      },
    }],
    action: "ToggleEffect",
    mute_behavior: "SetFromValue",
    mode: "Absolute",
    deadzone: 0,
    debounce_ms: 0,
    feedback_enabled: true,
  };
}

export async function setPorts(app, ports) {
  const file = join(app.data, "e2e-midi.json");
  const temporary = file + ".tmp";
  await writeFile(temporary, JSON.stringify(ports));
  await rename(temporary, file);
}

async function readOptional(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function restoreOptional(path, original) {
  if (original == null) {
    await unlink(path).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
  } else {
    await writeFile(path, original);
  }
}

// Start the real desktop from a saved profile. Only the MIDI driver and
// integration target are synthetic. Restore suite files after every run.
export async function withSurface(
  app,
  { bindings, routes = [route], ports = desk, configured = true, targetStates = [], legacyFeedback = false, networkMode = "offline" },
  run,
) {
  const { name, osd_settings } = await app.invoke("get_active_profile");
  const profilesPath = join(app.data, "profiles.json");
  const portsPath = join(app.data, "e2e-midi.json");
  await app.stop();
  const originalProfiles = await readFile(profilesPath);
  const originalPorts = await readOptional(portsPath);

  try {
    await setPorts(app, ports);
    await writeFile(
      profilesPath,
      JSON.stringify([{
        name,
        bindings,
        target_states: targetStates,
        osd_settings: { ...osd_settings, enabled: false },
        midi_device_preference: { routes },
        midi_device_preference_set: configured,
        ...(!legacyFeedback && { midi_feedback_defaults_version: 1 }),
      }]),
    );
    await app.start(networkMode);
    await eventually(
      () => app.eval("window.__MIDIMASTER_PERF__.snapshot().entries.some(e => e.name === 'midi-ready')"),
      "MIDI startup",
    );
    assert.deepEqual(
      (await app.invoke("get_active_profile")).bindings.map((binding) => binding.id),
      bindings.map((binding) => binding.id),
    );
    await run(name);
  } finally {
    await app.stop();
    await writeFile(profilesPath, originalProfiles);
    await restoreOptional(portsPath, originalPorts);
    await app.start();
  }
}

export const send = (app, messages, inputDeviceId = route.input_device_id) =>
  app.invoke("e2e_midi_input", { inputDeviceId, messages });

export const feedback = (app, bindingId, value) =>
  app.invoke("set_binding_feedback", { bindingId, value, silent: true });

export const output = async (app) =>
  (await app.invoke("e2e_midi_output")).map(([, , raw]) => raw);

export const cc = (controller, value) => [0xb0, controller, value];
export const note = (controller, value) => [0x90, controller, value];

export async function monitor(app, event = "midi_event") {
  await app.eval(`(async () => {
    window.__midiHardwareEvents = [];
    await window.__TAURI__.event.listen(${JSON.stringify(event)}, e => {
      window.__midiHardwareEvents.push(e.payload);
    });
  })()`);
  return async (count) => {
    await eventually(
      () => app.eval(`window.__midiHardwareEvents.length >= ${count}`),
      `${count} ${event} events`,
    );
    return app.eval("window.__midiHardwareEvents.splice(0)");
  };
}

export async function receive(app, expected, timeout = 10000, listenFromMs = 0) {
  const packets = [];
  await eventually(
    async () => {
      const batch = await app.invoke("e2e_midi_output");
      packets.push(...batch.filter(([, ms]) => ms >= listenFromMs));
      return expected.every((bytes) =>
        packets.some(([, , raw]) => isDeepStrictEqual(raw, bytes)),
      );
    },
    "MIDI output " + JSON.stringify(expected),
    timeout,
  );
  return packets;
}
