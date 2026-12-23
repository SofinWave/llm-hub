// Runs before the first paint so a page never flashes in the other theme.
// src/lib/theme.ts takes over once the app loads; keep the two in step.
(() => {
  const saved = localStorage.getItem("llm-hub-theme");
  const dark =
    saved === "dark" ||
    (saved !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();
