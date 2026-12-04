// site.js wires the theme switch, quickstart tabs, copy buttons and the 1 or 5 app comparison.
const KEY = "pbauth-site-theme";
const root = document.documentElement;
const isDark = () =>
  root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;

const toggle = document.querySelector("[data-theme-toggle]");
const syncClass = () => root.classList.toggle("dark", isDark());
const label = () => {
  syncClass();
  toggle?.setAttribute("aria-label", isDark() ? "Switch to light theme" : "Switch to dark theme");
};
label();
toggle?.addEventListener("click", () => {
  root.dataset.theme = isDark() ? "light" : "dark";
  try {
    localStorage.setItem(KEY, root.dataset.theme);
  } catch {
    // Without storage the choice lasts for this page only.
  }
  label();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", label);

const tabs = [...document.querySelectorAll('[role="tab"]')];
const select = (tab) => {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
  }
  tab.focus();
};
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => select(tab));
  tab.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step) select(tabs[(i + step + tabs.length) % tabs.length]);
    else if (event.key === "Home") select(tabs[0]);
    else if (event.key === "End") select(tabs[tabs.length - 1]);
  });
});

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const code = button.closest(".code").querySelector("code").textContent;
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select and copy";
    }
    setTimeout(() => (button.textContent = "Copy"), 1600);
  });
}

const radios = [...document.querySelectorAll("[data-apps]")];
for (const radio of radios) {
  radio.addEventListener("click", () => {
    const apps = radio.dataset.apps;
    for (const r of radios) r.setAttribute("aria-checked", String(r === radio));
    for (const el of document.querySelectorAll(".stacks [data-one]")) el.textContent = el.dataset[apps];
  });
}
