// Runs before the first paint, so the page never flashes in the wrong colours. Dark is the default look.
(() => {
  const light = matchMedia("(prefers-color-scheme:light)");
  window.applyTheme = () => {
    let t = "dark"; try { t = JSON.parse(localStorage.getItem("frekans:theme")) || "dark"; } catch {}
    const shown = t === "auto" ? (light.matches ? "light" : "dark") : t;
    document.documentElement.dataset.theme = shown;
    document.querySelector("meta[name=theme-color]").content = shown === "light" ? "#f4f4f6" : "#0b0c10";
    return t;
  };
  light.addEventListener("change", applyTheme); applyTheme();
})();
