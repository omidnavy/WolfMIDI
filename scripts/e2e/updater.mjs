import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eventually } from "./desktop.mjs";

async function announceUpdate(app) {
  await app.eval(`window.__TAURI__.event.emit('updater_status', {
    phase: 'available', current_version: '4.9.11', version: '4.9.12'
  })`);
  await app.shown("#topbar-update-button");
}

async function installAttempts(app) {
  return app.eval(`window.__MIDIMASTER_PERF__.snapshot().entries.filter(
    e => e.kind === 'ipc' && e.name === 'download_and_install_update'
  ).length`);
}

export const updater = [
  [
    "update dialog dismiss and skip do not start an installation",
    async (app) => {
      await app.click('.sidebar-nav-item[data-page="bindings"]');
      await announceUpdate(app);
      const before = await installAttempts(app);
      await app.click("#topbar-update-button");
      await app.shown("#alert-overlay");
      assert.match(
        await app.query("#alert-title", "e.textContent"),
        /Update Available/,
      );
      await app.click("#alert-close");
      await app.hidden("#alert-overlay");
      assert.equal(await installAttempts(app), before);
      await app.click("#topbar-update-button");
      await app.click("#alert-secondary");
      await app.hidden("#alert-overlay");
      assert.equal(
        await app.eval("localStorage.getItem('updaterSkippedVersion')"),
        "4.9.12",
      );
      assert.equal(await installAttempts(app), before);
      assert.equal(await app.visible('[data-page-panel="bindings"]'), true);
      await app.eval("localStorage.removeItem('updaterSkippedVersion')");
    },
  ],
  [
    "update dialog installation exposes failures and recovery controls",
    async (app) => {
      // The native offline mode rejects installation without downloading or
      // replacing the app. Only the available-update announcement is synthetic.
      await app.stop();
      await app.start();
      await app.click('.sidebar-nav-item[data-page="settings"]');
      await app.click('[data-settings-section="appearance"]');
      await app.click('.sidebar-nav-item[data-page="bindings"]');
      await announceUpdate(app);
      const before = await installAttempts(app);
      await app.click("#topbar-update-button");
      await app.click("#alert-ok");
      await app.hidden("#alert-overlay");
      await eventually(
        async () => (await installAttempts(app)) === before + 1,
        "one native install attempt",
      );
      await eventually(
        () =>
          app.query("#settings-update-status", "e.classList.contains('error')"),
        "installation failure reported",
      );
      assert.match(
        await app.query("#settings-update-status", "e.textContent"),
        /WolfMIDI updates are not configured yet/,
      );
      await app.shown("#settings-update-status");
      assert.equal(
        await app.query(
          "#settings-update-status",
          `(() => {
        const r = e.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })()`,
        ),
        true,
        "the error is in view without scrolling",
      );
      assert.equal(await app.query("#check-for-updates", "e.disabled"), false);
      assert.equal(await app.visible("#topbar-update-button"), false);
      await app.screenshot("update-install-failure");
      // The WolfMIDI release feed and signing key are intentionally not
      // provisioned in this source build. A retry must reach the native
      // command, remain available, and report that configuration blocker;
      // it must not turn the failed check into a false success.
      const checksBeforeRetry = await app.eval(`window.__MIDIMASTER_PERF__
        .snapshot().entries.filter(e => e.kind === 'ipc' && e.name === 'check_for_updates').length`);
      await app.click("#check-for-updates");
      await eventually(
        async () => {
          const checks = await app.eval(`window.__MIDIMASTER_PERF__
            .snapshot().entries.filter(e => e.kind === 'ipc' && e.name === 'check_for_updates').length`);
          const isError = await app.query(
            "#settings-update-status",
            "e.classList.contains('error')",
          );
          const enabled = !(await app.query("#check-for-updates", "e.disabled"));
          return checks === checksBeforeRetry + 1 && isError && enabled;
        },
        "update check can be retried and reports the unconfigured WolfMIDI feed",
      );
      assert.match(
        await app.query("#settings-update-status", "e.textContent"),
        /WolfMIDI updates are not configured yet/,
      );
      await app.click('.sidebar-nav-item[data-page="bindings"]');
    },
  ],
  [
    "updater events display download progress and network errors",
    async (app) => {
      await announceUpdate(app);
      await app.click('.sidebar-nav-item[data-page="settings"]');
      await app.click('[data-settings-section="startup"]');
      const status = "#settings-update-status";
      await app.query(
        status,
        "e.scrollIntoView({ block: 'center', behavior: 'instant' })",
      );
      const emitStatus = (payload) =>
        app.eval(
          `window.__TAURI__.event.emit('updater_status', ${JSON.stringify(payload)})`,
        );
      await emitStatus({
        phase: "downloading",
        downloaded: 25,
        content_length: 100,
      });
      await eventually(
        async () => (await app.query(status, "e.textContent")).includes("25%"),
        "download progress reaches the settings UI",
      );
      assert.equal(await app.query("#check-for-updates", "e.disabled"), true);
      await emitStatus({ phase: "downloaded" });
      await eventually(
        async () => /Installing/.test(await app.query(status, "e.textContent")),
        "installation progress reaches the settings UI",
      );
      await emitStatus({
        phase: "failed",
        message:
          "WolfMIDI updates are not configured yet. A WolfMIDI update endpoint and signing key are required.",
      });
      await eventually(
        () => app.query(status, "e.classList.contains('error')"),
        "network failure reaches the settings UI",
      );
      assert.equal(await app.query("#check-for-updates", "e.disabled"), false);
      assert.match(
        await app.query(status, "e.textContent"),
        /WolfMIDI updates are not configured yet/,
      );
      await app.query(
        status,
        "Promise.all(e.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})))",
      );
      await app.screenshot("update-network-error");
      const clip = await app.query(
        ".settings-update-card",
        `(() => {
        const r = e.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 2 };
      })()`,
      );
      const { data } = await app.session.send("Page.captureScreenshot", {
        clip,
      });
      await writeFile(
        join(app.root, "artifacts", "update-network-error-detail.png"),
        Buffer.from(data, "base64"),
      );
      await app.click('.sidebar-nav-item[data-page="bindings"]');
    },
  ],
];
