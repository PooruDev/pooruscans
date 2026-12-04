/* js/components/site-chrome.js — Theme toggle and footer year. */
// Theme toggle: one control in the top bar, saved in localStorage, applied to every view (Home, Explore, Library, Community, title pages, Reader)
(function () {
  var KEY = "pooru:theme",
    root = document.documentElement,
    btn = document.getElementById("themeToggle");
  if (!btn) return;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  function cur() {
    return root.getAttribute("data-theme") === "light" ? "light" : "dark";
  }
  function paint() {
    var light = cur() === "light";
    btn.setAttribute("aria-checked", light ? "false" : "true");
    btn.title = light ? "Switch to dark mode" : "Switch to light mode";
    meta.content = light ? "#f3f3f6" : "#08080a";
  }
  function apply(t, save) {
    root.setAttribute("data-theme", t);
    if (save) {
      try {
        localStorage.setItem(KEY, t);
      } catch (e) {}
    }
    paint();
  }
  btn.addEventListener("click", function () {
    apply(cur() === "light" ? "dark" : "light", true);
  });
  window.addEventListener("storage", function (e) {
    if (
      e.key === KEY &&
      (e.newValue === "light" || e.newValue === "dark")
    )
      apply(e.newValue, false);
  });
  paint();
})();
// Footer: keep the copyright year current
(function () {
  var y = document.getElementById("yr");
  if (y) y.textContent = new Date().getFullYear();
})();
