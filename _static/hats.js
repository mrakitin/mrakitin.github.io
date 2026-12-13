/**
 * Projects page "hats": role filters. A hat button shows only the cards
 * whose data-hats list has that hat, hides groups left empty, and puts the
 * hat on the photo. The choice goes into the URL (?hat=devops) so a role
 * view can be linked; "All" removes it.
 *
 * Works on both sites: Sphinx wraps each "## group" in a <section>, MkDocs
 * leaves the heading, index and grid as siblings. Uses MkDocs Material's
 * document$ (instant navigation) when present.
 */
(function () {
  "use strict";

  function groupParts(grid) {
    // The elements that belong to one group: heading, index row, grid.
    var parent = grid.parentElement;
    if (parent && parent.tagName === "SECTION" && parent.querySelector(":scope > h2")) {
      return [parent];
    }
    var parts = [grid];
    var el = grid.previousElementSibling;
    while (el && el.tagName !== "H2") {
      parts.push(el);
      el = el.previousElementSibling;
    }
    if (el) parts.push(el);
    return parts;
  }

  function apply(hat, push) {
    var bar = document.querySelector(".hat-bar");
    if (!bar) return;
    bar.querySelectorAll(".hat-btn").forEach(function (b) {
      var on = b.dataset.hat === hat;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    bar.querySelectorAll(".hat-photo-alt").forEach(function (img) {
      img.classList.toggle("is-on", img.dataset.hat === hat);
    });
    function has(el) {
      return !hat || (el.dataset.hats || "").split(" ").indexOf(hat) >= 0;
    }
    document.querySelectorAll(".proj-card").forEach(function (c) {
      c.hidden = !has(c);
    });
    document.querySelectorAll(".proj-index a").forEach(function (a) {
      a.hidden = !has(a);
    });
    document.querySelectorAll(".proj-grid").forEach(function (grid) {
      var empty = !grid.querySelector(".proj-card:not([hidden])");
      groupParts(grid).forEach(function (el) { el.hidden = empty; });
    });
    if (push) {
      var url = new URL(window.location.href);
      if (hat) url.searchParams.set("hat", hat); else url.searchParams.delete("hat");
      history.replaceState(history.state, "", url);
    }
  }

  function init() {
    var bar = document.querySelector(".hat-bar");
    if (!bar || bar.dataset.ready) return;
    bar.dataset.ready = "1";
    bar.addEventListener("click", function (e) {
      var b = e.target.closest(".hat-btn");
      if (b) apply(b.dataset.hat, true);
    });
    var hat = new URL(window.location.href).searchParams.get("hat") || "";
    if (hat && !bar.querySelector('.hat-btn[data-hat="' + hat + '"]')) hat = "";
    apply(hat, false);
  }

  // Run on page load, and again after each MkDocs instant-navigation page
  // change (document$). Both: document$ does not emit when the site is
  // opened from file://. init() skips a bar it has already set up.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
  if (typeof window.document$ !== "undefined" && window.document$.subscribe) {
    window.document$.subscribe(init);
  }
})();
