/**
 * Sphinx site: the Christmas theme, a fourth choice in the color-mode menu
 * (docs_sphinx/_templates/theme-switcher-xmas.html). It is the light theme
 * plus data-xmas on <html>, which custom.css styles. The choice is kept in
 * localStorage ("xmas-theme"), beside the theme's own "mode".
 *
 * Loaded in <head> without defer, so data-xmas is set before the page is
 * drawn and it doesn't flash light first. The MkDocs site doesn't use this:
 * there the Christmas theme is a third palette in mkdocs.yml.
 */
(function () {
  "use strict";
  var KEY = "xmas-theme";
  var root = document.documentElement;

  function isOn() {
    try { return localStorage.getItem(KEY) === "1"; } catch (e) { return false; }
  }
  function set(on) {
    try {
      if (on) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY);
    } catch (e) { /* storage blocked: the choice lasts for this page only */ }
    if (on) root.setAttribute("data-xmas", ""); else root.removeAttribute("data-xmas");
  }

  if (isOn()) root.setAttribute("data-xmas", "");

  // The theme marks the menu item of the current mode as active; with the
  // Christmas theme on, mark the Christmas item instead of Light.
  function mark() {
    var on = root.hasAttribute("data-xmas");
    document.querySelectorAll(".xmas-theme-button").forEach(function (b) {
      b.classList.toggle("active", on);
    });
    if (on) {
      document.querySelectorAll(".theme-change-button").forEach(function (b) {
        b.classList.remove("active");
      });
    }
  }

  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest(".xmas-theme-button, .theme-change-button");
    if (!b) return;
    if (b.classList.contains("xmas-theme-button")) {
      // Let the theme switch to light (its own handler), then add Christmas.
      var light = document.querySelector('.theme-change-button[data-mode="light"]');
      if (light) light.click();
      set(true);
    } else {
      set(false);
    }
    mark();
  });
  // After the theme's own script has marked the current mode.
  window.addEventListener("load", mark);
})();
