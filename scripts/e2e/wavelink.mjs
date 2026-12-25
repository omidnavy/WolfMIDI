import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { note, receive, route, withSurface } from "./midi-fixture.mjs";
import { eventually } from "./desktop.mjs";

async function serveWaveLink(app, respond) {
  const directory = join(
    app.root,
    "Local/Packages/Elgato.WaveLink_g54w8ztgkx496/LocalState",
  );
  const portFile = join(directory, "ws-info.json");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  server.on("connection", (socket) =>
    socket.on("message", (bytes) => {
      const { id, method, params } = JSON.parse(bytes);
      const result = respond(method, params, socket) ?? {};
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }),
  );
  await mkdir(directory, { recursive: true });
  await writeFile(portFile, JSON.stringify({ port: server.address().port }));
  return async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
    await unlink(portFile);
  };
}

export async function waveLinkStartup(app) {
  const channel = { id: "voice", level: 0, isMuted: false };
  const mix = { id: "monitor", level: 0, isMuted: false };
  const close = await serveWaveLink(app, (method, params) => {
    if (method === "getApplicationInfo") return { name: "Wave Link", version: "3.5" };
    if (method === "getSounds") return { sounds: [] };
    if (method === "getChannels") return { channels: [channel] };
    if (method === "getMixes") return { mixes: [mix] };
    // These setters acknowledge the restore but send no change notifications.
    if (method === "setChannel") Object.assign(channel, params);
    if (method === "setMix") Object.assign(mix, params, { level: Math.min(params.level, 0.5) });
  });
  const target = (kind, data) => ({
    Integration: { integration_id: "wavelink", kind, data },
  });
  const voice = target("channel", { identifier: channel.id });
  const monitorTarget = target("mix", { mixer_id: mix.id });
  const control = (controller, msg_type, control_kind) => ({
    device_id: route.input_device_id,
    channel: 0,
    controller,
    msg_type,
    control_kind,
  });
  const makeFader = (id, channelNumber, targetValue, extras = {}) => ({
    id,
    name: id,
    device_id: route.input_device_id,
    control: { channel: channelNumber, controller: 224, msg_type: "PitchBend" },
    control_kind: "Continuous",
    targets: [targetValue],
    action: "Volume",
    mode: "Absolute",
    deadzone: 0,
    debounce_ms: 0,
    feedback_enabled: true,
    ...extras,
  });
  const bindings = [
    makeFader("wavelink-voice", 1, voice, {
      mute_control: control(17, "Note", "Button"),
      mute_behavior: "SetFromValue",
    }),
    makeFader("wavelink-monitor", 7, monitorTarget, {
      led_enabled: true,
      feedback_mode: "FollowValue",
      led_control: control(7, "ChannelPressure", "Continuous"),
    }),
  ];
  const targetStates = [
    { target: voice, state: { volume: 0.25, muted: true } },
    { target: monitorTarget, state: { volume: 1, muted: false } },
  ];
  try {
    await withSurface(app, { bindings, targetStates, inTray: true, networkMode: "online" }, async () => {
      await eventually(() => channel.isMuted && mix.level === 0.5, "Wave Link profile restored");
      await receive(app, [
        [0xe1, 0, 32],
        note(17, 127),
        [0xe7, 0, 64],
        [0xd0, 0x76],
      ], 5000);
      assert.equal(channel.level, 0.25);
    });
  } finally {
    await close();
  }
}

export async function waveLinkSoundboards(app) {
  const original = await app.invoke("get_active_profile");
  const directory = join(
    app.root,
    "Local/Packages/Elgato.WaveLink_g54w8ztgkx496/LocalState",
  );
  const portFile = join(directory, "ws-info.json");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  let mixer;
  let sounds = [];
  const played = [];
  server.on("connection", (socket) =>
    socket.on("message", (bytes) => {
      const { id, method, params } = JSON.parse(bytes);
      let result = {};
      if (method === "getApplicationInfo") {
        mixer = socket;
        result = { name: "Wave Link", version: "3.5" };
      }
      if (method === "getSounds") result = { sounds };
      if (method === "triggerSound") played.push(params.id);
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }),
  );
  const labelSelector = "#target-panel-list .target-label-main";
  const clickOption = (label) => app.clickText(labelSelector, label);
  const openWaveLink = async () => {
    await app.click(
      "[data-binding-id='perf-binding-4'] .binding-target-dropdown > button > .caret",
    );
    await clickOption("Wave Link");
  };
  const labels = () =>
    app.eval(
      `Array.from(document.querySelectorAll(${JSON.stringify(labelSelector)}), e => e.textContent)`,
    );
  const announceSounds = () =>
    mixer.send(JSON.stringify({ jsonrpc: "2.0", method: "soundsChanged" }));
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(portFile, JSON.stringify({ port: server.address().port }));
    const button = original.bindings.find((b) => b.id === "perf-binding-4");
    await app.invoke("save_profile", {
      profile: {
        ...original,
        bindings: [{ ...button, target: "Unset", targets: [] }],
      },
    });
    await app.stop();
    await app.start("online");
    await eventually(
      () =>
        mixer &&
        app.eval(
          "window.__MIDIMASTER_PERF__.snapshot().entries.some(e => e.name === 'midi-ready')",
        ),
      "Wave Link connection and MIDI startup",
    );
    await openWaveLink();
    await eventually(
      async () => (await labels()).includes("Levels"),
      "connected Wave Link picker",
    );
    assert.ok(!(await labels()).includes("Soundboards"));

    // The artwork alone exceeds the general-purpose bridge's 1 MiB limit.
    const image = { imgData: "A".repeat(600_000) };
    sounds = [
      { id: "first", friendlyName: "One", image },
      { id: "second", friendlyName: "Two", image },
    ];
    announceSounds();
    await clickOption("Soundboards");
    assert.deepEqual(await labels(), ["One", "Two"]);
    await clickOption("Two");
    await clickOption("Play Sound");
    await app.hidden("#target-panel");
    await eventually(async () => {
      const [binding] = (await app.invoke("get_active_profile")).bindings;
      return binding.targets[0]?.Integration?.data?.sound_id === "second";
    }, "selected sound persisted");
    await app.invoke("perf_audit_inject_midi", {
      messageKind: "button",
      messageCount: 4,
      controlCount: 1,
      ratePerSecond: 10,
    });
    await eventually(
      () => played.length >= 2,
      "two MIDI presses played two sounds",
    );
    await openWaveLink();
    sounds = [];
    announceSounds();
    await eventually(async () => {
      const options = await labels();
      return options.includes("Levels") && !options.includes("Soundboards");
    }, "empty sound library hidden");
    assert.deepEqual(played, ["second", "second"]);
  } finally {
    await app.invoke("save_profile", { profile: original });
    await app.stop();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
    await unlink(portFile);
    await app.start();
  }
}
