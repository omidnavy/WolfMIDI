import assert from "node:assert/strict";
import {
  buttonBinding,
  desk,
  feedback,
  monitor,
  note,
  receive,
  route,
  send,
  setPorts,
  withSurface,
} from "./midi-fixture.mjs";

export const midiHardware = [
  [
    "simulated controller press and release traverse the real native MIDI callback",
    async (app) => {
      const binding = buttonBinding();
      await withSurface(app, { bindings: [binding] }, async (profileName) => {
        const receiveEvents = await monitor(app);
        await send(app, [note(32, 127), note(32, 0)]);

        const events = await receiveEvents(2);
        const mapped = events.filter((event) => event.mapped?.binding_id === binding.id);
        assert.equal(mapped.length, 2, "both physical button edges must reach the native dispatcher");
        assert.deepEqual(
          mapped.map((event) => event.value),
          [127, 0],
          "the native callback must retain press and release values",
        );
        assert.deepEqual(
          mapped.map((event) => event.mapped.position),
          [1, 0],
          "the UI receives the positions resolved by the native runtime",
        );
        assert.deepEqual(
          mapped.map((event) => event.mapped.toggle),
          [true, false],
          "stateful integration metadata must resolve consistently on both edges",
        );
        assert.ok(mapped.every((event) => event.mapped.profile === profileName));

        // Feedback goes through the normal Tauri command, shared cache, MIDI
        // transport, protocol encoder, and the simulated output connection.
        await feedback(app, binding.id, 1);
        await receive(app, [note(32, 127)]);
      });
    },
  ],
  [
    "stopping and reopening a saved route resets held button state",
    async (app) => {
      const binding = buttonBinding("reopened-stateful-button", 41);

      await withSurface(app, { bindings: [binding] }, async (profileName) => {
        const firstEvents = await monitor(app);
        await send(app, [note(41, 127)]);
        const [first] = await firstEvents(1);

        assert.equal(first.mapped?.binding_id, binding.id);
        assert.equal(first.mapped?.toggle, true);

        // Explicit stop must retire the edge cache, even though the next start
        // uses the exact same saved assignment.
        await app.invoke("stop_midi_route", {
          inputDeviceId: route.input_device_id,
        });
        await feedback(app, binding.id, 0);

        const result = await app.invoke("start_midi_device_routes", {
          routes: [route],
          force: false,
          desiredRoutes: [route],
          expectedProfileName: profileName,
        });
        assert.equal(result.complete, true, "the saved route should reconnect");

        const reopenedEvents = await monitor(app);
        await send(app, [note(41, 127)]);
        const [reopened] = await reopenedEvents(1);

        assert.equal(reopened.mapped?.binding_id, binding.id);
        assert.equal(
          reopened.mapped?.toggle,
          true,
          "the first press after reconnect must be treated as a fresh edge",
        );
      });
    },
  ],
  [
    "first-open controller feedback survives a late output and replays without periodic refresh",
    async (app) => {
      const binding = buttonBinding("late-feedback-button", 40);
      const initiallyMissingOutput = { inputs: ["Desk"], outputs: ["Microsoft GS Wavetable Synth"] };

      await withSurface(
        app,
        {
          bindings: [binding],
          routes: [route],
          ports: initiallyMissingOutput,
          configured: true,
        },
        async (profileName) => {
          // The desired light state is published before its saved output route
          // can open. It must not be discarded by first-open reconciliation.
          await feedback(app, binding.id, 1);
          await setPorts(app, desk);

          const result = await app.invoke("start_midi_device_routes", {
            routes: [route],
            force: false,
            desiredRoutes: [route],
            expectedProfileName: profileName,
          });
          assert.equal(result.complete, true, "the saved route should connect once its output appears");

          // First packet verifies that the early plugin/button state survived
          // route creation. The next one verifies the 2s startup replay with
          // periodic_feedback explicitly disabled on the saved route.
          await receive(app, [note(40, 127)], 10000);
          await receive(app, [note(40, 127)], 6000);
        },
      );
    },
  ],
];
