/**
 * Sphinx site: the Christmas theme, a fourth choice in the color-mode menu
 * (docs_sphinx/_templates/theme-switcher-xmas.html). It is the light theme
 * plus data-xmas on <html>, which custom.css styles. The choice is kept in
 * localStorage ("xmas-theme"), beside the theme's own "mode".
 *
 * Loaded in <head> without defer, so data-xmas is set before the page is
 * drawn and it doesn't flash light first. The MkDocs site doesn't use this:
 * there the Christmas theme is a third palette in mkdocs.yml, and
 * _static/xmas-season.js does the same season default.
 *
 * Season: from December 21 to January 1 (the reader's local date), the
 * Christmas theme is the default. On a reader's first visit in a season it
 * is turned on, and the mode they had is kept in "xmas-season-prev". If they
 * pick another theme it sticks for the rest of the season. If they haven't
 * picked one by January 2, their old mode comes back. "xmas-season" holds
 * the year the last season began, so each season turns it on once.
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

  var SEASON = "xmas-season", PREV = "xmas-season-prev";
  // The year the season holding this date began, or null outside it.
  function season(d) {
    if (d.getMonth() === 11 && d.getDate() >= 21) return String(d.getFullYear());
    if (d.getMonth() === 0 && d.getDate() === 1) return String(d.getFullYear() - 1);
    return null;
  }
  // Light, dark or auto ("System Settings"), as the theme's own script sets it.
  function setMode(mode) {
    var dark = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
    var theme = mode === "auto" ? (dark ? "dark" : "light") : mode;
    localStorage.setItem("mode", mode);
    localStorage.setItem("theme", theme);
    root.dataset.mode = mode;
    root.dataset.theme = theme;
  }
  try {
    var now = season(new Date());
    if (now && localStorage.getItem(SEASON) !== now) {
      localStorage.setItem(SEASON, now);
      if (!isOn()) {
        localStorage.setItem(PREV, localStorage.getItem("mode") || "light");
        setMode("light");
        set(true);
      }
    } else if (!now && localStorage.getItem(PREV) !== null) {
      setMode(localStorage.getItem(PREV));
      localStorage.removeItem(PREV);
      set(false);
    }
  } catch (e) { /* storage blocked: no season default */ }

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
    // The reader chose a theme: keep it after the season, too.
    try { localStorage.removeItem(PREV); } catch (err) { /* storage blocked */ }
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
