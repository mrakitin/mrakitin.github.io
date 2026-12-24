#!/usr/bin/env python3
"""Collect the data for the conda-forge feedstock dashboard.

For every feedstock in feedstocks.txt (plus any found by code search), this
gathers:

* the recipe version on the default branch (parsed from recipe/meta.yaml or
  recipe/recipe.yaml),
* the latest version published on the conda-forge channel
  (conda.anaconda.org/conda-forge/channeldata.json),
* the latest upstream version seen by the regro autotick bot
  (regro/cf-graph-countyfair),
* open pull requests and issues,
* the CI state of the latest default-branch commit (GitHub check runs, e.g.
  Azure Pipelines and GitHub Actions, plus legacy commit statuses).

Only the Python standard library is used. Set GITHUB_TOKEN for API access.

Usage: python generate.py --list feedstocks.txt --out ../../feedstocks-dashboard/data.json
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ORG = "conda-forge"
API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"
CHANNELDATA = "https://conda.anaconda.org/conda-forge/channeldata.json"
CF_GRAPH = f"{RAW}/regro/cf-graph-countyfair/master"
ANACONDA_API = "https://api.anaconda.org/package/conda-forge"

TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or ""
SEARCH_TOKEN = os.environ.get("SEARCH_TOKEN") or TOKEN

BOTS = {
    "regro-cf-autotick-bot",
    "conda-forge-admin",
    "conda-forge-webservices[bot]",
    "conda-forge-curator[bot]",
    "github-actions[bot]",
    "dependabot[bot]",
}

BOT_VERSION_PR = re.compile(r"\sv(\d[\w.+!-]*)\s*$")
SKIP_CI = re.compile(r"\[(ci skip|skip ci|cf admin skip)\]|\*\*\*NO_CI\*\*\*|\[skip actions\]", re.I)

# Check runs / statuses that say nothing about whether packages build.
IGNORED_CHECKS = re.compile(r"linter|automerge|webservices|rerender|lint", re.I)


# --------------------------------------------------------------------------
# HTTP helpers
# --------------------------------------------------------------------------

def _request(url, *, token=None, accept="application/vnd.github+json", tries=4, timeout=60):
    headers = {"User-Agent": "feedstock-dashboard", "Accept": accept}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    last = None
    for attempt in range(tries):
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as exc:
            body = exc.read()
            if exc.code == 404:
                return 404, dict(exc.headers), body
            # Secondary rate limits and transient errors: back off and retry.
            if exc.code in (403, 429, 500, 502, 503, 504) and attempt < tries - 1:
                retry_after = exc.headers.get("Retry-After")
                reset = exc.headers.get("X-RateLimit-Reset")
                remaining = exc.headers.get("X-RateLimit-Remaining")
                if retry_after:
                    wait = int(retry_after)
                elif remaining == "0" and reset:
                    wait = max(1, int(reset) - int(time.time()) + 1)
                else:
                    wait = 2 ** (attempt + 1)
                time.sleep(min(wait, 120))
                last = exc
                continue
            return exc.code, dict(exc.headers), body
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            last = exc
            time.sleep(2 ** (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def gh_json(path, *, token=TOKEN, params=None):
    url = path if path.startswith("http") else f"{API}{path}"
    if params:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(params)
    status, _, body = _request(url, token=token)
    if status != 200:
        raise RuntimeError(f"{status} for {url}: {body[:200]!r}")
    return json.loads(body)


def raw_text(url):
    status, _, body = _request(url, accept="*/*", timeout=60)
    if status != 200:
        return None
    return body.decode("utf-8", "replace")


# --------------------------------------------------------------------------
# Recipe parsing (deliberately simple; good enough for version / names)
# --------------------------------------------------------------------------

SET_RE = re.compile(r"{%-?\s*set\s+(\w+)\s*=\s*(.+?)\s*-?%}")


def _jinja_vars(text):
    """Evaluate simple `{% set x = ... %}` lines (string literals, ~ joins, other vars)."""
    env = {}
    for name, expr in SET_RE.findall(text):
        env[name] = _eval_expr(expr, env)
    return env


def _eval_expr(expr, env):
    parts = [p.strip() for p in re.split(r"\s*~\s*|\s*\+\s*", expr)]
    out = []
    for p in parts:
        p = re.sub(r"\|\s*(lower|string|trim)\b", "", p).strip()
        m = re.fullmatch(r"""(['"])(.*)\1""", p)
        if m:
            out.append(m.group(2))
        elif re.fullmatch(r"\w+", p) and isinstance(env.get(p), str):
            out.append(env[p])
        elif re.fullmatch(r"[\d.]+", p):
            out.append(p)
        else:
            return None
    return "".join(out)


def _render(value, env):
    """Substitute {{ var }} / ${{ var }} with known variables."""
    if value is None:
        return None
    value = value.strip().strip("'\"")

    def sub(m):
        expr = m.group(1).strip()
        res = _eval_expr(expr, env)
        return res if res is not None else m.group(0)

    value = re.sub(r"\$?{{\s*(.+?)\s*}}", sub, value)
    return None if "{{" in value else value


def _yaml_block(text, key):
    """Return lines of a top-level YAML block (e.g. 'context', 'package')."""
    lines = text.splitlines()
    out, inside = [], False
    for line in lines:
        if re.match(rf"^{key}\s*:", line):
            inside = True
            continue
        if inside:
            if line and not line[0].isspace() and not line.lstrip().startswith("#"):
                break
            out.append(line)
    return out


def _block_value(block_lines, key):
    for line in block_lines:
        m = re.match(rf"^\s+{key}\s*:\s*(.+?)\s*(#.*)?$", line)
        if m:
            return m.group(1)
    return None


def parse_recipe(text, v1):
    info = {"version": None, "name": None, "outputs": [], "maintainers": []}
    if text is None:
        return info
    if v1:
        ctx = {}
        for line in _yaml_block(text, "context"):
            m = re.match(r"^\s+(\w+)\s*:\s*(.+?)\s*(#.*)?$", line)
            if m:
                ctx[m.group(1)] = _render(m.group(2), ctx)
        env = ctx
        pkg = _yaml_block(text, "package") or _yaml_block(text, "recipe")
        info["version"] = _render(_block_value(pkg, "version"), env) or ctx.get("version")
        info["name"] = _render(_block_value(pkg, "name"), env) or ctx.get("name")
    else:
        env = _jinja_vars(text)
        pkg = _yaml_block(text, "package")
        info["version"] = _render(_block_value(pkg, "version"), env) or env.get("version")
        info["name"] = _render(_block_value(pkg, "name"), env) or env.get("name")

    # outputs: "- name: foo" (meta.yaml) or "- package:\n    name: foo" (v1)
    for line in _yaml_block(text, "outputs"):
        m = re.match(r"^\s*(?:-\s+)?(?:package:\s*)?name\s*:\s*(.+?)\s*(#.*)?$", line)
        if m:
            name = _render(m.group(1), env)
            if name and name not in info["outputs"]:
                info["outputs"].append(name)

    m = re.search(r"recipe-maintainers\s*:\s*\n((?:\s*-\s*[^\n]+\n?)+)", text)
    if m:
        info["maintainers"] = [
            s.strip().strip("'\"").split("#")[0].strip()
            for s in re.findall(r"-\s*([^\n]+)", m.group(1))
        ]
    return info


# --------------------------------------------------------------------------
# Versions
# --------------------------------------------------------------------------

def version_key(v):
    """Loose ordering key: numbers compare numerically, pre-releases sort low."""
    if not v:
        return ()
    v = str(v).lower().lstrip("v")
    key = []
    for tok in re.findall(r"\d+|[a-z]+", v):
        if tok.isdigit():
            key.append((2, int(tok), ""))
        elif tok in ("post", "p"):
            key.append((3, 0, tok))
        else:  # a, b, rc, dev, alpha, beta...
            key.append((1, 0, tok))
    key.append((1.5, 0, ""))  # end marker: 2.0 > 2.0rc1, 2.0 < 2.0.1 < 2.0.post1... ordering
    return tuple(key)


def newer(a, b):
    """True if version a is newer than b."""
    if not a or not b:
        return False
    return version_key(a) > version_key(b)


def graph_paths(top, name, n=5):
    """Candidate paths of a cf-graph file (sharded by hash of the file name, or flat)."""
    fname = f"{name}.json"
    out = []
    for algo, key in (("sha1", fname), ("sha256", fname), ("sha1", name), ("sha256", name)):
        h = hashlib.new(algo, key.encode("utf-8")).hexdigest()
        out.append("/".join([top, *h[:n], fname]))
    out.append(f"{top}/{fname}")
    return out


_GRAPH_LAYOUT = {"index": None}


def bot_version(name):
    """Latest upstream version the regro autotick bot has seen, if any."""
    paths = graph_paths("versions", name)
    idx = _GRAPH_LAYOUT["index"]
    order = [paths[idx]] + [p for i, p in enumerate(paths) if i != idx] if idx is not None else paths
    for path in order:
        text = raw_text(f"{CF_GRAPH}/{path}")
        if not text:
            continue
        if _GRAPH_LAYOUT["index"] is None:
            _GRAPH_LAYOUT["index"] = paths.index(path)
            print(f"  cf-graph versions layout: {path}", file=sys.stderr)
        try:
            data = json.loads(text)
        except ValueError:
            return None
        v = data.get("new_version")
        return str(v) if v and v is not False else None
    return None


def load_channeldata():
    print("Downloading conda-forge channeldata.json ...", file=sys.stderr)
    try:
        status, _, body = _request(CHANNELDATA, accept="application/json", timeout=300)
        if status == 200:
            return json.loads(body).get("packages", {})
    except Exception as exc:  # noqa: BLE001
        print(f"  channeldata unavailable: {exc}", file=sys.stderr)
    return {}


def anaconda_latest(name):
    try:
        status, _, body = _request(f"{ANACONDA_API}/{name}", accept="application/json", timeout=120)
    except Exception:  # noqa: BLE001
        return None
    if status != 200:
        return None
    data = json.loads(body)
    return {"version": data.get("latest_version"), "timestamp": None}


# --------------------------------------------------------------------------
# GitHub data per feedstock
# --------------------------------------------------------------------------

def ci_state(repo, sha):
    """Combine check runs and legacy statuses of one commit."""
    systems = {}

    def add(system, state, url):
        cur = systems.get(system)
        order = {"failure": 3, "pending": 2, "success": 1, "neutral": 0}
        if cur is None or order[state] > order[cur["state"]]:
            systems[system] = {"state": state, "url": url}

    page = 1
    while True:
        data = gh_json(f"/repos/{ORG}/{repo}/commits/{sha}/check-runs",
                       params={"per_page": 100, "page": page})
        runs = data.get("check_runs", [])
        for run in runs:
            name = run.get("name", "")
            app = (run.get("app") or {}).get("slug") or "checks"
            if IGNORED_CHECKS.search(name) or IGNORED_CHECKS.search(app):
                continue
            if run.get("status") != "completed":
                state = "pending"
            else:
                conc = run.get("conclusion")
                if conc == "success":
                    state = "success"
                elif conc in ("neutral", "skipped"):
                    state = "neutral"
                elif conc == "cancelled":
                    state = "neutral"
                else:
                    state = "failure"
            add(app, state, run.get("html_url") or run.get("details_url"))
        if len(runs) < 100:
            break
        page += 1

    status = gh_json(f"/repos/{ORG}/{repo}/commits/{sha}/status", params={"per_page": 100})
    for st in status.get("statuses", []):
        ctx = st.get("context", "")
        if IGNORED_CHECKS.search(ctx):
            continue
        state = {"success": "success", "pending": "pending"}.get(st.get("state"), "failure")
        system = ctx.split("/")[0].split(" ")[0] or "status"
        add(system, state, st.get("target_url"))

    states = [s["state"] for s in systems.values() if s["state"] != "neutral"]
    if not systems:
        overall = "none"
    elif "failure" in states:
        overall = "failure"
    elif "pending" in states:
        overall = "pending"
    elif states:
        overall = "success"
    else:
        overall = "neutral"
    return overall, systems


def collect(repo, maintainer, channel):
    name = repo[: -len("-feedstock")] if repo.endswith("-feedstock") else repo
    row = {
        "feedstock": repo,
        "name": name,
        "url": f"https://github.com/{ORG}/{repo}",
        "errors": [],
    }
    try:
        meta = gh_json(f"/repos/{ORG}/{repo}")
    except RuntimeError as exc:
        row["errors"].append(f"repo: {exc}")
        return row
    branch = meta.get("default_branch", "main")
    row.update(
        archived=meta.get("archived", False),
        branch=branch,
        pushed_at=meta.get("pushed_at"),
    )

    # Recipe
    recipe, v1 = None, False
    for fname, is_v1 in (("recipe/recipe.yaml", True), ("recipe/meta.yaml", False)):
        text = raw_text(f"{RAW}/{ORG}/{repo}/{branch}/{fname}")
        if text:
            recipe, v1 = text, is_v1
            break
    info = parse_recipe(recipe, v1)
    row.update(
        recipe_format="v1 (recipe.yaml)" if v1 else ("meta.yaml" if recipe else None),
        recipe_version=info["version"],
        package=info["name"] or name,
        outputs=info["outputs"],
        maintainers=info["maintainers"],
        is_maintainer=maintainer.lower() in [m.lower() for m in info["maintainers"]],
    )
    if recipe is None:
        row["errors"].append("recipe not found")

    # Released version on the channel
    candidates = [c for c in [row["package"], name, *info["outputs"]] if c]
    released = None
    for cand in dict.fromkeys(candidates):
        entry = channel.get(cand)
        if entry:
            released = {"package": cand, "version": entry.get("version"),
                        "timestamp": entry.get("timestamp")}
            break
    if released is None and not channel:
        for cand in dict.fromkeys(candidates):
            got = anaconda_latest(cand)
            if got and got.get("version"):
                released = {"package": cand, **got}
                break
    if released:
        row["released_version"] = released["version"]
        row["released_package"] = released["package"]
    else:
        row["released_version"] = None

    # Upstream version according to the autotick bot
    try:
        row["upstream_version"] = bot_version(name)
    except Exception as exc:  # noqa: BLE001
        row["upstream_version"] = None
        row["errors"].append(f"bot version: {exc}")

    # Open pull requests
    try:
        pulls = gh_json(f"/repos/{ORG}/{repo}/pulls", params={"state": "open", "per_page": 100})
        row["prs"] = [
            {
                "number": p["number"],
                "title": p["title"],
                "author": (p.get("user") or {}).get("login"),
                "bot": (p.get("user") or {}).get("login") in BOTS
                or (p.get("user") or {}).get("type") == "Bot",
                "draft": p.get("draft", False),
                "created_at": p.get("created_at"),
                "url": p["html_url"],
            }
            for p in pulls
        ]
        row["open_prs"] = len(pulls)
        row["open_issues"] = max(0, meta.get("open_issues_count", 0) - len(pulls))
    except RuntimeError as exc:
        row["errors"].append(f"pulls: {exc}")

    # CI: latest default-branch commit that ran CI. conda-forge admin/bot commits
    # such as "[ci skip] ***NO_CI***" run nothing, so skip past them.
    try:
        commits = gh_json(f"/repos/{ORG}/{repo}/commits", params={"sha": branch, "per_page": 20})
        head = commits[0]
        row["head"] = {
            "sha": head["sha"],
            "date": head["commit"]["committer"]["date"],
            "message": head["commit"]["message"].splitlines()[0][:120],
            "url": head["html_url"],
        }
        row["ci"], row["ci_systems"], row["ci_commit"] = "none", {}, None
        tried = 0
        for i, c in enumerate(commits):
            if SKIP_CI.search(c["commit"]["message"]):
                continue
            overall, systems = ci_state(repo, c["sha"])
            tried += 1
            if systems:
                row["ci"], row["ci_systems"] = overall, systems
                row["ci_commit"] = {
                    "sha": c["sha"],
                    "date": c["commit"]["committer"]["date"],
                    "message": c["commit"]["message"].splitlines()[0][:120],
                    "url": c["html_url"],
                    "behind": i,
                }
                break
            if tried >= 3:
                break
    except (RuntimeError, IndexError, KeyError) as exc:
        row["ci"] = "unknown"
        row["errors"].append(f"ci: {exc}")

    # The bot's open version PRs ("foo v1.2.3", "[bot-automerge] foo v1.2.3") also
    # tell which upstream release is out.
    pr_versions = []
    for p in row.get("prs", []):
        if p["author"] == "regro-cf-autotick-bot":
            m = BOT_VERSION_PR.search(p["title"])
            if m:
                pr_versions.append(m.group(1))
    if pr_versions:
        best = max(pr_versions, key=version_key)
        if not row.get("upstream_version") or newer(best, row["upstream_version"]):
            row["upstream_version"] = best

    # Flags
    rv, pv, uv = row.get("recipe_version"), row.get("released_version"), row.get("upstream_version")
    row["update_available"] = bool(uv and rv and newer(uv, rv))
    row["not_released"] = bool(rv and pv and newer(rv, pv))
    return row


def search_feedstocks(maintainer):
    """Find feedstocks whose recipe mentions the maintainer. Needs a token that may use code search."""
    found = set()
    waited = False
    for fname in ("meta.yaml", "recipe.yaml"):
        page = 1
        while page <= 10:
            try:
                data = gh_json("/search/code", token=SEARCH_TOKEN, params={
                    "q": f"{maintainer} org:{ORG} filename:{fname}",
                    "per_page": 100, "page": page})
            except RuntimeError as exc:
                m = re.search(r"try again in ([\d.]+)s", str(exc))
                if m and float(m.group(1)) <= 400 and not waited:
                    waited = True
                    print(f"  code search rate limited; waiting {m.group(1)} s", file=sys.stderr)
                    time.sleep(float(m.group(1)) + 2)
                    continue
                print(f"  code search unavailable ({fname}): {str(exc)[:160]}", file=sys.stderr)
                return None
            items = data.get("items", [])
            for it in items:
                name = it["repository"]["name"]
                if name.endswith("-feedstock"):
                    found.add(name)
            if len(items) < 100:
                break
            page += 1
            time.sleep(7)  # code search allows ~10 requests per minute
    return found


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--maintainer", default="mrakitin")
    ap.add_argument("--list", required=True, help="text file with one feedstock repo per line")
    ap.add_argument("--out", required=True)
    ap.add_argument("--no-search", action="store_true", help="skip code-search discovery")
    ap.add_argument("--only", nargs="*", help="limit to these feedstocks (for testing)")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    with open(args.list) as fh:
        listed = [ln.strip() for ln in fh if ln.strip() and not ln.startswith("#")]
    repos = set(listed)
    discovered = []
    if not args.no_search and not args.only:
        found = search_feedstocks(args.maintainer)
        if found:
            discovered = sorted(found - repos)
            repos |= found
            print(f"Code search found {len(found)} feedstocks ({len(discovered)} new).", file=sys.stderr)
    if args.only:
        repos = set(args.only)

    channel = load_channeldata()
    print(f"channeldata: {len(channel)} packages", file=sys.stderr)

    rows = []
    with cf.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(collect, r, args.maintainer, channel): r for r in sorted(repos)}
        for fut in cf.as_completed(futs):
            repo = futs[fut]
            try:
                row = fut.result()
            except Exception as exc:  # noqa: BLE001
                row = {"feedstock": repo, "name": repo.removesuffix("-feedstock"),
                       "url": f"https://github.com/{ORG}/{repo}", "errors": [str(exc)]}
            row["discovered"] = repo in discovered
            rows.append(row)
            print(f"  {repo}: recipe={row.get('recipe_version')} released={row.get('released_version')} "
                  f"upstream={row.get('upstream_version')} prs={row.get('open_prs')} ci={row.get('ci')}"
                  + (f" errors={row['errors']}" if row.get("errors") else ""), file=sys.stderr)

    rows.sort(key=lambda r: r["feedstock"])
    out = {
        "generated_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
        "maintainer": args.maintainer,
        "sources": {
            "recipe_version": "recipe/meta.yaml or recipe/recipe.yaml on the default branch",
            "released_version": "conda.anaconda.org/conda-forge channeldata.json (latest version on the channel)",
            "upstream_version": "regro autotick bot: its open version-update PRs, and its version data in regro/cf-graph-countyfair",
            "ci": "GitHub check runs (e.g. Azure Pipelines, GitHub Actions) and commit statuses on the latest default-branch commit that ran CI (commits marked [ci skip] / ***NO_CI*** are skipped); linter and bot checks are ignored",
            "prs": "open pull requests on the feedstock",
        },
        "channeldata_available": bool(channel),
        "feedstocks": rows,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as fh:
        json.dump(out, fh, indent=1, sort_keys=False)
        fh.write("\n")
    n_err = sum(1 for r in rows if r.get("errors"))
    print(f"Wrote {len(rows)} feedstocks to {args.out} ({n_err} with errors).", file=sys.stderr)


if __name__ == "__main__":
    main()
