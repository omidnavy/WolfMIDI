const root = document.getElementById("main-screen");
const content = document.getElementById("bindings-workspace-content");
const tabs = [...document.querySelectorAll("#bindings-workspace-tabs [role=tab][data-bindings-view]")];
const panels = [...document.querySelectorAll("[data-bindings-view-panel]")];
const VALID_VIEWS = new Set(["hardware", "actions", "processing"]);

function applyView(value, { focus = false } = {}) {
  const view = VALID_VIEWS.has(value) ? value : "hardware";
  if (!root || !content) return;

  root.dataset.bindingsView = view;
  content.dataset.view = view;

  for (const tab of tabs) {
    const selected = tab.dataset.bindingsView === view;
    tab.classList.toggle("is-active", selected);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }

  for (const panel of panels) {
    const visible = panel.dataset.bindingsViewPanel === view;
    panel.classList.toggle("hidden", !visible);
    panel.setAttribute("aria-hidden", String(!visible));
  }

  if (focus) tabs.find((tab) => tab.dataset.bindingsView === view)?.focus();
  window.dispatchEvent(new CustomEvent("wolfmidi:bindings-view-changed", { detail: { view } }));
}

for (const tab of tabs) {
  tab.addEventListener("click", () => applyView(tab.dataset.bindingsView));
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = tabs.indexOf(tab);
    const nextIndex = event.key === "Home" ? 0
      : event.key === "End" ? tabs.length - 1
        : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    applyView(tabs[nextIndex].dataset.bindingsView, { focus: true });
  });
}

// Always start in the familiar MIDIMaster editor. This also safely migrates
// users whose previous workspace selection was the removed `all` overview.
applyView("hardware");
