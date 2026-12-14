/**
 * MkDocs site: from December 21 to January 1 (the reader's local date), the
 * Christmas palette is the default. On a reader's first visit in a season
 * it is turned on, and the palette they had is kept in "xmas-season-prev".
 * If they pick another palette it sticks for the rest of the season. If they
 * haven't picked one by January 2, their old palette comes back.
 * "xmas-season" holds the year the last season began, so each season turns
 * it on once. The Sphinx site does the same in _static/xmas-theme.js.
 *
 * Loaded in <head> by scripts/mkdocs_hooks.py, after Material defines
 * __md_get and __md_set (which keep values per site in localStorage) and
 * before its script at the top of <body> applies the saved palette, so the
 * page is drawn in the right colors at once.
 */
(function () {
  "use strict";
  if (typeof __md_get !== "function") return;
  var SEASON = "xmas-season", PREV = "xmas-season-prev";
  // The third palette in mkdocs.yml, as Material saves it.
  var XMAS = {
    index: 2,
    color: { media: "", scheme: "christmas", primary: "custom", accent: "custom" },
  };

  // The year the season holding this date began, or null outside it.
  function season(d) {
    if (d.getMonth() === 11 && d.getDate() >= 21) return String(d.getFullYear());
    if (d.getMonth() === 0 && d.getDate() === 1) return String(d.getFullYear() - 1);
    return null;
  }

  try {
    var now = season(new Date());
    var palette = __md_get("__palette");
    var isXmas = palette && palette.color && palette.color.scheme === "christmas";
    if (now && __md_get(SEASON) !== now) {
      __md_set(SEASON, now);
      if (!isXmas) {
        __md_set(PREV, { palette: palette });  // palette is null on a first visit
        __md_set("__palette", XMAS);
      }
    } else if (!now && __md_get(PREV)) {
      var prev = __md_get(PREV).palette;
      if (prev) __md_set("__palette", prev);
      else localStorage.removeItem(__md_scope.pathname + ".__palette");
      localStorage.removeItem(__md_scope.pathname + "." + PREV);
    }
  } catch (e) { /* storage blocked: no season default */ }

  // The reader chose a palette: keep it after the season, too.
  document.addEventListener("change", function (e) {
    if (e.target && e.target.name === "__palette") {
      try { localStorage.removeItem(__md_scope.pathname + "." + PREV); } catch (err) { /* storage blocked */ }
    }
  });
})();
