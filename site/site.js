// site.js wires the theme switch and code copy buttons on the static docs and 404 pages.
const KEY = "pbauth-site-theme";
const root = document.documentElement;
const isDark = () =>
  root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;

const toggle = document.querySelector("[data-theme-toggle]");
const label = () => {
  const dark = isDark();
  root.classList.toggle("dark", dark);
  toggle?.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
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

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const code = button.closest(".code")?.querySelector("code")?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select and copy";
    }
    setTimeout(() => (button.textContent = "Copy"), 1600);
  });
}
