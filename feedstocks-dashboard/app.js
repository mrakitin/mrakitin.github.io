/* conda-forge feedstock dashboard. Reads data.json written by
 * .github/feedstocks-dashboard/generate.py (refreshed by a scheduled workflow). */
(function () {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const state = {
    data: null,
    q: "",
    filter: "all",
    showAll: false,
    sortKey: "attention",
    sortDir: -1,
    open: new Set(),
  };

  const CI = {
    success: { cls: "good", icon: "✓", label: "Passing" },
    failure: { cls: "critical", icon: "✕", label: "Failing" },
    pending: { cls: "warning", icon: "•", label: "Running" },
    neutral: { cls: "neutral", icon: "–", label: "Skipped" },
    none: { cls: "neutral", icon: "–", label: "No CI" },  // no checks on the last 20 commits
    unknown: { cls: "neutral", icon: "?", label: "Unknown" },
  };
  const CI_RANK = { failure: 4, pending: 3, unknown: 2, none: 1, neutral: 1, success: 0 };

  const FILTERS = [
    { id: "all", label: "All", test: () => true },
    { id: "ci", label: "CI failing", test: (r) => r.ci === "failure" },
    { id: "update", label: "Update available", test: (r) => r.update_available },
    { id: "unreleased", label: "Not released yet", test: (r) => r.not_released },
    { id: "prs", label: "Has open PRs", test: (r) => (r.open_prs || 0) > 0 },
    { id: "human", label: "PRs from people", test: (r) => (r.prs || []).some((p) => !p.bot) },
  ];

  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function ago(iso) {
    if (!iso) return "";
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 90) return "just now";
    const m = s / 60, h = m / 60, d = h / 24, mo = d / 30.4, y = d / 365.25;
    if (m < 60) return Math.round(m) + " min ago";
    if (h < 36) return Math.round(h) + " h ago";
    if (d < 45) return Math.round(d) + " days ago";
    if (mo < 18) return Math.round(mo) + " months ago";
    return y.toFixed(1).replace(/\.0$/, "") + " years ago";
  }
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

  // Loose version ordering, same idea as the generator.
  function vkey(v) {
    if (!v) return [];
    const out = [];
    String(v).toLowerCase().replace(/^v/, "").replace(/\d+|[a-z]+/g, (t) => {
      if (/^\d+$/.test(t)) out.push([2, +t]);
      else if (t === "post" || t === "p") out.push([3, 0]);
      else out.push([1, 0]);
      return t;
    });
    out.push([1.5, 0]);
    return out;
  }
  function vcmp(a, b) {
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    const ka = vkey(a), kb = vkey(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const x = ka[i] || [0, 0], y = kb[i] || [0, 0];
      if (x[0] !== y[0]) return x[0] - y[0];
      if (x[1] !== y[1]) return x[1] - y[1];
    }
    return 0;
  }

  function attention(r) {
    return (r.ci === "failure" ? 100 : 0) + (r.not_released ? 40 : 0) + (r.update_available ? 30 : 0) +
      ((r.prs || []).some((p) => !p.bot) ? 10 : 0) + Math.min(r.open_prs || 0, 9);
  }

  function baseRows() {
    const rows = state.data.feedstocks;
    return state.showAll ? rows : rows.filter((r) => r.is_maintainer !== false && !r.archived);
  }

  function visibleRows() {
    const f = FILTERS.find((x) => x.id === state.filter) || FILTERS[0];
    const q = state.q.trim().toLowerCase();
    let rows = baseRows().filter(f.test);
    if (q) rows = rows.filter((r) => r.feedstock.toLowerCase().includes(q) || (r.outputs || []).some((o) => o.toLowerCase().includes(q)));
    const k = state.sortKey, dir = state.sortDir;
    const val = (r) => {
      if (k === "attention") return attention(r);
      if (k === "ci") return CI_RANK[r.ci] ?? 2;
      if (k === "head_date") return r.head ? r.head.date : "";
      return r[k];
    };
    rows = rows.slice().sort((a, b) => {
      let c;
      if (["recipe_version", "released_version", "upstream_version"].includes(k)) c = vcmp(a[k], b[k]);
      else {
        const x = val(a), y = val(b);
        c = typeof x === "number" || typeof y === "number" ? (x || 0) - (y || 0) : String(x || "").localeCompare(String(y || ""));
      }
      return c * dir || a.feedstock.localeCompare(b.feedstock);
    });
    return rows;
  }

  function ciBadge(r) {
    const s = CI[r.ci] || CI.unknown;
    const systems = Object.entries(r.ci_systems || {});
    const back = r.ci_commit && r.ci_commit.behind ? `\n(from ${r.ci_commit.behind} commit${r.ci_commit.behind > 1 ? "s" : ""} back; newer ones skip CI)` : "";
    const title = systems.length
      ? systems.map(([k, v]) => k + ": " + v.state).join("\n") + back
      : r.ci === "none" ? "No checks or statuses on the latest commit" : "";
    const url = (systems.find(([, v]) => v.state === "failure") || systems[0] || [null, {}])[1].url ||
      (r.ci_commit ? r.ci_commit.url : r.head ? r.head.url : r.url);
    return `<a class="status ${s.cls}" href="${esc(url)}" title="${esc(title)}" onclick="event.stopPropagation()"><span class="dot" aria-hidden="true">${s.icon}</span>${s.label}</a>`;
  }

  function verCell(v, opts) {
    if (!v) return `<span class="muted">–</span>`;
    const cls = opts && opts.ahead ? "ahead" : "";
    const title = opts && opts.title ? ` title="${esc(opts.title)}"` : "";
    return `<span class="${cls}"${title}>${esc(v)}</span>`;
  }

  function renderRow(r) {
    const prs = r.prs || [];
    const human = prs.filter((p) => !p.bot).length;
    const tags = [];
    if (r.archived) tags.push("archived");
    if (r.is_maintainer === false) tags.push("not a maintainer");
    if (r.discovered) tags.push("new");
    const releasedTitle = [r.released_package && r.released_package !== r.name ? "package " + r.released_package : "", r.released_at ? "uploaded " + fmtDate(r.released_at) : ""].filter(Boolean).join(", ");
    const recipeTitle = r.not_released ? "Recipe is ahead of the channel: the build may have failed or is still uploading" : "";
    const upTitle = r.update_available ? "A newer upstream version exists than the recipe has" : "";
    let html = `<tr class="row" data-f="${esc(r.feedstock)}" aria-expanded="${state.open.has(r.feedstock)}">
      <td><a href="${esc(r.url)}" onclick="event.stopPropagation()">${esc(r.name)}</a>${tags.map((t) => `<span class="tag">${t}</span>`).join("")}</td>
      <td>${verCell(r.recipe_version, { ahead: r.not_released, title: recipeTitle })}</td>
      <td>${verCell(r.released_version, { title: releasedTitle })}</td>
      <td>${verCell(r.upstream_version, { ahead: r.update_available, title: upTitle })}</td>
      <td class="num">${r.open_prs == null ? '<span class="muted">?</span>' : r.open_prs ? `<a href="${esc(r.url)}/pulls" onclick="event.stopPropagation()" title="${human} from people, ${prs.length - human} from bots">${r.open_prs}</a>` : '<span class="muted">0</span>'}</td>
      <td class="num">${r.open_issues == null ? '<span class="muted">?</span>' : r.open_issues ? `<a href="${esc(r.url)}/issues" onclick="event.stopPropagation()">${r.open_issues}</a>` : '<span class="muted">0</span>'}</td>
      <td>${r.ci ? ciBadge(r) : '<span class="muted">?</span>'}</td>
      <td class="muted" title="${esc(r.head ? r.head.message : "")}">${r.head ? ago(r.head.date) : ""}</td>
    </tr>`;
    if (state.open.has(r.feedstock)) html += renderDetails(r);
    return html;
  }

  function renderDetails(r) {
    const prs = (r.prs || []).slice().sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    const prList = prs.length
      ? `<ul>${prs.map((p) => `<li><a href="${esc(p.url)}">#${p.number}</a> ${esc(p.title)} <span class="muted">· ${esc(p.author)}${p.draft ? " · draft" : ""} · ${ago(p.created_at)}</span></li>`).join("")}</ul>`
      : `<p class="muted">No open pull requests.</p>`;
    const systems = Object.entries(r.ci_systems || {});
    const ciList = systems.length
      ? `<ul>${systems.map(([k, v]) => `<li>${v.url ? `<a href="${esc(v.url)}">${esc(k)}</a>` : esc(k)}: ${esc((CI[v.state] || CI.unknown).label.toLowerCase())}</li>`).join("")}</ul>`
      : `<p class="muted">No CI results on the latest commits.</p>`;
    const ciFrom = r.ci_commit
      ? `<p class="muted">From <a href="${esc(r.ci_commit.url)}">${esc(r.ci_commit.sha.slice(0, 7))}</a> · ${esc(r.ci_commit.message)} (${fmtDate(r.ci_commit.date)})${r.ci_commit.behind ? `; the ${r.ci_commit.behind} newer commit${r.ci_commit.behind > 1 ? "s" : ""} skip CI` : ""}</p>`
      : "";
    const facts = [
      r.head ? `Latest commit: <a href="${esc(r.head.url)}">${esc(r.head.message)}</a> (${fmtDate(r.head.date)})` : "",
      r.recipe_format ? `Recipe format: ${esc(r.recipe_format)}` : "",
      r.outputs && r.outputs.length ? `Outputs: ${r.outputs.map(esc).join(", ")}` : "",
      r.released_at ? `Last upload of ${esc(r.released_package)}: ${fmtDate(r.released_at)}` : "",
      r.maintainers && r.maintainers.length ? `Maintainers: ${r.maintainers.map(esc).join(", ")}` : "",
      (r.errors || []).length ? `<span title="${esc(r.errors.join("\n"))}">Some data could not be fetched</span>` : "",
    ].filter(Boolean);
    return `<tr class="details"><td colspan="8"><div class="details-grid">
      <div><h4>Open pull requests</h4>${prList}</div>
      <div><h4>CI on ${esc(r.branch || "main")}</h4>${ciList}${ciFrom}<h4 style="margin-top:10px">Details</h4><ul>${facts.map((f) => `<li>${f}</li>`).join("")}</ul></div>
    </div></td></tr>`;
  }

  function renderTiles() {
    const rows = baseRows();
    const prs = rows.reduce((n, r) => n + (r.open_prs || 0), 0);
    const tiles = [
      { id: "all", label: "Feedstocks", value: rows.length },
      { id: "ci", label: '<span class="status critical"><span class="dot">✕</span></span>CI failing', value: rows.filter((r) => r.ci === "failure").length },
      { id: "update", label: "Update available", value: rows.filter((r) => r.update_available).length },
      { id: "unreleased", label: "Not released yet", value: rows.filter((r) => r.not_released).length },
      { id: "prs", label: "Open PRs", value: prs },
    ];
    $("#tiles").innerHTML = tiles.map((t) =>
      `<button class="tile" data-filter="${t.id}" aria-pressed="${state.filter === t.id}"><div class="label">${t.label}</div><div class="value">${t.value}</div></button>`).join("");
  }

  function renderChips() {
    const rows = baseRows();
    $("#chips").innerHTML = FILTERS.map((f) =>
      `<button class="chip" data-filter="${f.id}" aria-pressed="${state.filter === f.id}">${f.label} <span class="muted-count">${rows.filter(f.test).length}</span></button>`).join("");
  }

  function renderHeaders() {
    document.querySelectorAll("th.sortable").forEach((th) => {
      th.removeAttribute("aria-sort");
      if (th.dataset.k === state.sortKey) th.setAttribute("aria-sort", state.sortDir > 0 ? "ascending" : "descending");
    });
  }

  function render() {
    renderTiles();
    renderChips();
    renderHeaders();
    const rows = visibleRows();
    $("#rows").innerHTML = rows.map(renderRow).join("");
    $("#empty").hidden = rows.length > 0;
  }

  function renderMeta() {
    const d = state.data;
    $("#subtitle").innerHTML =
      `Packages I maintain on <a href="https://conda-forge.org">conda-forge</a>. Data updated ${esc(ago(d.generated_at))} <span class="muted">(${esc(new Date(d.generated_at).toLocaleString())})</span>.`;
    const s = d.sources || {};
    const ciSystems = new Set();
    d.feedstocks.forEach((r) => Object.keys(r.ci_systems || {}).forEach((k) => ciSystems.add(k)));
    $("#notes").innerHTML = [
      `<p><strong>Recipe</strong>: ${esc(s.recipe_version || "")}. <strong>Released</strong>: ${esc(s.released_version || "")}${d.channeldata_available === false ? " (channel data was unavailable on the last run)" : ""}. <strong>Upstream</strong>: ${esc(s.upstream_version || "")}.</p>`,
      `<p><strong>CI on main</strong>: ${esc(s.ci || "")}. Systems seen on the last run: ${ciSystems.size ? [...ciSystems].sort().map(esc).join(", ") : "none"}. Hover a CI badge for the per-system state; click a row for open PRs and details.</p>`,
      `<p>Bold recipe version: the recipe is ahead of the channel. Bold upstream version: a newer release exists. The list is refreshed daily by a GitHub Actions workflow in <a href="https://github.com/mrakitin/mrakitin.github.io">mrakitin/mrakitin.github.io</a>.</p>`,
    ].join("");
  }

  function bind() {
    $("#q").addEventListener("input", (e) => { state.q = e.target.value; render(); });
    $("#show-all").addEventListener("change", (e) => { state.showAll = e.target.checked; render(); });
    document.addEventListener("click", (e) => {
      const fb = e.target.closest("[data-filter]");
      if (fb) { state.filter = fb.dataset.filter; render(); return; }
      const th = e.target.closest("th.sortable");
      if (th) {
        const k = th.dataset.k;
        if (state.sortKey === k) state.sortDir *= -1;
        else { state.sortKey = k; state.sortDir = ["feedstock"].includes(k) ? 1 : -1; }
        render();
        return;
      }
      const tr = e.target.closest("tr.row");
      if (tr && !e.target.closest("a")) {
        const f = tr.dataset.f;
        state.open.has(f) ? state.open.delete(f) : state.open.add(f);
        render();
      }
    });
    // Deep links: #ci, #update, #unreleased, #prs, #human
    const h = location.hash.slice(1);
    if (FILTERS.some((f) => f.id === h)) state.filter = h;
  }

  fetch("data.json", { cache: "no-cache" })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((d) => { state.data = d; bind(); renderMeta(); render(); })
    .catch((e) => { $("#subtitle").textContent = "Could not load data.json (" + e.message + ")."; });
})();
