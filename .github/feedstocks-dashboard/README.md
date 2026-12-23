# Feedstocks dashboard

Source for https://mrakitin.github.io/feedstocks-dashboard/.

- `feedstocks.txt`: the conda-forge feedstocks to show. The generator also reads each
  recipe's `recipe-maintainers`, so feedstocks where `mrakitin` is no longer listed are
  hidden by default (the page has a toggle to show them).
- `generate.py`: collects the data (standard library only) and writes
  `feedstocks-dashboard/data.json`:
  - recipe version from `recipe/meta.yaml` or `recipe/recipe.yaml` on the default branch,
  - released version from `conda.anaconda.org/conda-forge/channeldata.json`,
  - upstream version from the regro autotick bot (`regro/cf-graph-countyfair`),
  - open PRs and issues,
  - CI of the latest default-branch commit: GitHub check runs (Azure Pipelines,
    GitHub Actions, ...) and legacy commit statuses; linter and bot checks are ignored.
- `.github/workflows/feedstocks-dashboard.yml` runs it twice a day (and on demand from the
  Actions tab) and commits `data.json` to `main`. On pull requests it commits the data to the PR branch (same-repo PRs only).

New feedstocks: add the name to `feedstocks.txt`, or add a repository secret
`FEEDSTOCKS_SEARCH_TOKEN` (a personal token that may use GitHub code search) so the
workflow finds them by itself.

Run locally:

```bash
GITHUB_TOKEN=$(gh auth token) python .github/feedstocks-dashboard/generate.py \
  --list .github/feedstocks-dashboard/feedstocks.txt --out feedstocks-dashboard/data.json
python -m http.server -d feedstocks-dashboard
```
