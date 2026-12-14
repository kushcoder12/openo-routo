// Apply the saved light/dark theme before first paint (kept in a file so the CSP needs no 'unsafe-inline').
(function () {
  var t = "auto";
  try { t = localStorage.getItem("theme") || "auto"; } catch (e) { /* storage blocked */ }
  var dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
