/** Navigate to the original device-binding editor inside the Bindings workspace.
 * Device Bindings is also the default view; this helper remains explicit so tests
 * never depend on whichever focused tab the user previously selected.
 */
export async function showDeviceBindings(app) {
  if (!(await app.visible("#main-screen"))) {
    await app.click('[data-page="bindings"]');
    await app.shown("#main-screen");
  }

  if (!(await app.visible("#bindings-hardware-view"))) {
    await app.click("#bindings-view-hardware");
    await app.shown("#bindings-hardware-view");
  }

  await app.shown("#binding-search");
}
