#!/bin/bash
# Build School Money (site_money/), check the payload, stage it into this build context and deploy
# the "school-money" Railway service (money.schoolsinreach.com).
#
# --no-gitignore matters: .gitignore excludes site_money/ and the site.tar.zst staged here (generated
# from open data the pipelines rebuild, deliberately kept out of git). Without the flag `railway up`
# skips the archive and the image builds without a site: `"site.tar.zst": not found`.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# This ships whatever checkout it runs in, so an old one would roll the live site back. Stop unless HEAD has everything
# on origin/main and nothing that gets built or shipped is uncommitted (the same check as deploy/railway/deploy.sh).
# DEPLOY_ANY_CHECKOUT=1 skips the check, for an emergency or a deliberate rollback.
if [ "${DEPLOY_ANY_CHECKOUT:-}" != "1" ]; then
  if ! git -C "$REPO" fetch --quiet origin main; then
    echo "Deploy aborted: could not fetch origin/main, so this checkout may be out of date. DEPLOY_ANY_CHECKOUT=1 skips this check." >&2
    exit 1
  fi
  if ! git -C "$REPO" merge-base --is-ancestor origin/main HEAD; then
    echo "Deploy aborted: this checkout is missing $(git -C "$REPO" rev-list --count HEAD..origin/main) commit(s) from origin/main, so it would take the live site back. Update it first. DEPLOY_ANY_CHECKOUT=1 skips this check." >&2
    exit 1
  fi
  CHANGED="$(git -C "$REPO" status --porcelain --untracked-files=normal -- site pipeline deploy)"
  if [ -n "$CHANGED" ]; then
    printf 'Deploy aborted: uncommitted changes in site/, pipeline/ or deploy/. Commit them first. DEPLOY_ANY_CHECKOUT=1 skips this check.\n%s\n' "$CHANGED" >&2
    exit 1
  fi
fi
# finance_history.jsonl comes from pipeline/dfe/finance_history.py (cached DfE workbooks);
# pta.json from pipeline/money/pta.py. Both are read from pipeline/.cache by default.
# The live site counts page views with the owner's cookieless loader (no cookies, no recording); a build without
# this variable has no analytics at all. Set MONEY_ANALYTICS_SCRIPT= (empty) to deploy without it.
export MONEY_ANALYTICS_SCRIPT="${MONEY_ANALYTICS_SCRIPT-https://hammantlabs.com/a.js}"
if ! (cd "$REPO" && python3 -m pipeline.money.build_money); then
  echo "Deploy aborted: School Money generation failed." >&2
  exit 1
fi
# Count actual output, so an empty or partial payload can never silently ship.
python3 - "$REPO/site_money" <<'PY_CHECK'
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

site = Path(sys.argv[1])
BASE = "https://money.schoolsinreach.com/"


def resolves(loc):
    rel = loc.removeprefix(BASE)
    target = site / rel
    return loc.startswith(BASE) and (target.is_file() or (target / "index.html").is_file() or (rel == "" and (site / "index.html").is_file()))


schools = sum(1 for _ in (site / "school").glob("*/index.html"))
problems = []
if schools < 20_000:
    problems.append(f"only {schools:,} school pages (need 20,000)")
try:
    index = ET.parse(site / "sitemap.xml").getroot()
    maps = [n.text for n in index.findall("{*}sitemap/{*}loc")]
    if not maps or not all(resolves(m) for m in maps):
        problems.append("sitemap index empty or points at missing files")
    for m in maps:
        child = ET.parse(site / m.removeprefix(BASE)).getroot()
        locs = [n.text for n in child.findall("{*}url/{*}loc")]
        missing = [loc for loc in locs if not resolves(loc)]
        if not locs or missing:
            problems.append(f"{m}: {len(missing)} of {len(locs)} locs do not resolve (first: {missing[:3]})")
except (OSError, ET.ParseError, AttributeError) as exc:
    problems.append(f"sitemap unreadable: {exc}")
try:
    if not json.loads((site / "data/search.json").read_text(encoding="utf-8")):
        problems.append("/data/search.json is empty")
except (OSError, ValueError) as exc:
    problems.append(f"/data/search.json unreadable: {exc}")
if not (site / "robots.txt").is_file():
    problems.append("robots.txt missing")
if not (site / "404.html").is_file():
    problems.append("404.html missing")
if problems:
    sys.exit("Deploy aborted: " + "; ".join(problems))
print(f"School Money deploy check passed: {schools:,} school pages, sitemap, search index, robots and 404 present.")
PY_CHECK
# The postcode district files the search boxes read (at least 2,000, with N16 and E8), every file the shipped scripts
# fetch, and no macOS '._*' files: deploy/money/check_site.py (tested in tests/test_deploy_money.py).
python3 "$HERE/check_site.py" "$REPO/site_money"
# A fingerprint of the pages, for the IndexNow step at the end to tell whether any changed and when they are live.
python3 "$HERE/fingerprint.py" write "$REPO/site_money"
# One long-window zstd archive (see the Dockerfile): loose files make an upload Railway refuses as too large.
# COPYFILE_DISABLE stops macOS tar adding '._*' AppleDouble entries of its own.
rm -rf "$HERE/site"
COPYFILE_DISABLE=1 tar cf - -C "$REPO/site_money" . | zstd -q -19 --long=30 -T0 -f -o "$HERE/site.tar.zst"
SIZE=$(wc -c < "$HERE/site.tar.zst")
if [ "$SIZE" -gt 140000000 ]; then
  echo "Deploy aborted: site archive is $SIZE bytes; Railway refuses uploads much above 140 MB." >&2
  exit 1
fi
echo "Site archive: $((SIZE / 1048576)) MB."
# Name project, environment and service explicitly: the repo root is linked to another Railway
# project, and a directory link can change under you.
cd "$HERE" && railway up --detach --no-gitignore \
  --project 798e2bac-4dc2-4729-93fd-357bd67a7774 --environment production --service school-money "$@"
# IndexNow (Bing, Yahoo, DuckDuckGo, Ecosia): build_money wrote <key>.txt into site_money/. When a page has changed since
# the last accepted submission (its fingerprint is kept in the cache folder), wait until the detached deploy is live, then
# submit every page in the live sitemap. A no-op without INDEXNOW_KEY; a failed submission never fails the deploy, and
# the next deploy tries again.
if [ -n "${INDEXNOW_KEY:-}" ]; then
  PAGES="$REPO/site_money/data/pages.sha256"
  ANNOUNCED="${MONEY_CACHE:-$REPO/pipeline/.cache/money}/indexnow_announced"
  if cmp -s "$PAGES" "$ANNOUNCED"; then
    echo "IndexNow: no page has changed since the last submission; nothing submitted."
  else
    { python3 "$HERE/fingerprint.py" wait "$REPO/site_money" --seconds "${INDEXNOW_WAIT:-1200}" \
      && python3 "$REPO/pipeline/seo/indexnow.py" submit https://money.schoolsinreach.com/sitemap.xml \
        --expect-sitemap "$REPO/site_money/sitemap.xml" --wait "${INDEXNOW_WAIT:-1200}" \
      && cp "$PAGES" "$ANNOUNCED"; } \
      || echo "IndexNow submission did not complete; the deploy itself is unaffected." >&2
  fi
fi
