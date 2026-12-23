#!/bin/bash
# Copy the public site into this build context (nothing else is uploaded) and deploy to Railway.
#
# --no-gitignore matters: .gitignore excludes site/data and this staging copy (400 MB of
# generated open data the pipelines rebuild, deliberately kept out of git). Without the flag
# `railway up` skips them and the image builds without a site: `"/site": not found`.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# This ships whatever checkout it runs in, so an old one would roll the live site back. Stop unless HEAD
# has everything on origin/main and nothing that gets built or shipped is uncommitted.
# DEPLOY_ANY_CHECKOUT=1 skips the check, for an emergency or a deliberate rollback.
if [ "${DEPLOY_ANY_CHECKOUT:-}" != "1" ]; then
  ROOT="$HERE/../.."
  if ! git -C "$ROOT" fetch --quiet origin main; then
    echo "Deploy aborted: could not fetch origin/main, so this checkout may be out of date. DEPLOY_ANY_CHECKOUT=1 skips this check." >&2
    exit 1
  fi
  if ! git -C "$ROOT" merge-base --is-ancestor origin/main HEAD; then
    echo "Deploy aborted: this checkout is missing $(git -C "$ROOT" rev-list --count HEAD..origin/main) commit(s) from origin/main, so it would take the live site back. Update it first. DEPLOY_ANY_CHECKOUT=1 skips this check." >&2
    exit 1
  fi
  CHANGED="$(git -C "$ROOT" status --porcelain --untracked-files=normal -- site pipeline deploy)"
  if [ -n "$CHANGED" ]; then
    printf 'Deploy aborted: uncommitted changes in site/, pipeline/ or deploy/. Commit them first. DEPLOY_ANY_CHECKOUT=1 skips this check.\n%s\n' "$CHANGED" >&2
    exit 1
  fi
fi
# School Money is a separate service: build and deploy it with deploy/money/deploy.sh. build_pages
# reads site_money/data/status.json (when present) to link school pages to it.
# House offers (TermMinder, BinMinder reminders) come from the shared feed on hammantlabs.com and are
# built into the pages; a failed refresh keeps the saved copy, so the deploy never depends on it.
python3 "$HERE/../../pipeline/seo/refresh_house_offers.py" || true
if ! python3 "$HERE/../../pipeline/seo/build_pages.py"; then
  echo "Deploy aborted: static school page generation failed." >&2
  exit 1
fi
# Count actual output, so an empty or partial payload can never silently ship.
python3 - "$HERE/../../site" <<'PY_CHECK'
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
site = Path(sys.argv[1])
count = sum(1 for _ in (site / "school").glob("*/index.html"))
try:
    root = ET.parse(site / "sitemap.xml").getroot()
    locations = root.findall("{*}sitemap/{*}loc")
    valid = bool(locations) and all(
        (site / location.text.removeprefix("https://www.schoolsinreach.com/")).is_file()
        for location in locations
    )
except (OSError, ET.ParseError, AttributeError):
    valid = False
if count < 10_000 or not valid:
    sys.exit(f"Deploy aborted: SEO payload incomplete ({count:,} school pages; valid sitemap: {valid}). Need at least 10,000 school pages and a sitemap with existing child files.")
print(f"SEO deploy check passed: {count:,} school pages and sitemap present.")
PY_CHECK
# The "Your chances" report offer posts emails to its own endpoint (deploy/report-signups). Never ship a
# form that can't save: deploy the endpoint first, or empty CONFIG.parentsReport.notifyUrl.
if ! python3 "$HERE/../../pipeline/seo/report_offer.py"; then
  echo "Deploy aborted: the report sign-up endpoint is not ready." >&2
  exit 1
fi
rsync -a --delete --exclude fleet.app.yaml "$HERE/../../site/" "$HERE/site/"
# Name project, environment and service explicitly, as deploy/money/deploy.sh does. On 10 Dec 2026 a
# deploy from a fresh git worktree (deploy/railway not linked) made `railway up` create a new project
# called "railway" and deploy there, leaving the live site unchanged.
cd "$HERE" && railway up --detach --no-gitignore \
  --project 798e2bac-4dc2-4729-93fd-357bd67a7774 --environment production --service schools-in-reach "$@"
# IndexNow (Bing, Yahoo, DuckDuckGo, Ecosia): the build wrote <key>.txt into site/ (build_pages.py). Once the
# detached deploy is live (it serves the key file and the sitemap index just built), submit every page in the
# live sitemap. A no-op without INDEXNOW_KEY; a failed submission never fails the deploy.
if [ -n "${INDEXNOW_KEY:-}" ]; then
  python3 "$HERE/../../pipeline/seo/indexnow.py" submit https://www.schoolsinreach.com/sitemap.xml \
    --expect-sitemap "$HERE/../../site/sitemap.xml" --wait "${INDEXNOW_WAIT:-1200}" \
    || echo "IndexNow submission did not complete; the deploy itself is unaffected." >&2
fi
