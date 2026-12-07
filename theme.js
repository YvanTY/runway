// Runs before first paint (classic script in <head>) so the page never flashes the wrong theme.
(function () {
  var root = document.documentElement;
  var pref = "auto";
  try {
    pref = localStorage.getItem("theme") || "auto";
  } catch (e) {}
  var light = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
  root.dataset.themePref = pref;
  root.dataset.theme = pref === "auto" ? (light ? "light" : "dark") : pref;
  if (/[?&]full=1/.test(location.search)) root.classList.add("full");
})();
