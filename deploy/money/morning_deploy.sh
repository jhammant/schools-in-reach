#!/bin/bash
# Morning deploy of School Money (a scheduled job runs it at 09:15): only when the parents' association
# data (pta.json, pta_accounts.json) changed since the last deploy, only when the money tests pass, only from a checkout
# that contains the last deployed commit, and never at the same time as another deploy (the shared lock directory).
# last_deploy holds the hash of the data and the commit that were deployed; an empty one (as before 22 Dec 2026)
# deploys once. A deploy.sh run by hand is recognised by the archive it leaves behind (see deployed_commits).
#
# MONEY_DEPLOY_ANY_COMMIT=1   deploy a checkout that does not contain the last deployed commit (after a squash, say)
# MONEY_DEPLOY_LOCK_WAIT      seconds to wait for another deploy before giving up
# MONEY_CACHE, MONEY_DEPLOY_CMD   the cache folder and the deploy script (the tests replace them)
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.asdf/shims:$HOME/.asdf/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"   # asdf: the railway CLI
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
CACHE="${MONEY_CACHE:-$REPO/pipeline/.cache/money}"
DEPLOY="${MONEY_DEPLOY_CMD:-$REPO/deploy/money/deploy.sh}"
LOCK_WAIT="${MONEY_DEPLOY_LOCK_WAIT:-1800}"
MARK="$CACHE/last_deploy"
LOCK="$CACHE/deploy.lock"
cd "$REPO"
log() { echo "$(date '+%F %T') $*"; }
marked() { sed -n "s/^$1 //p" "$MARK" 2>/dev/null; }
# The content that reaches the site: the files' times, pta.json's "generated" date and the time an association without
# accounts online was last looked up change when nothing else does. Unreadable accounts fail here: load would hide them.
data_hash() {
  python3 - "$CACHE" <<'PY'
import hashlib, json, sys
from pathlib import Path
from pipeline.money import pta_accounts_view
cache = Path(sys.argv[1])
accounts = cache / "pta_accounts.json"
if accounts.exists():
    json.loads(accounts.read_text(encoding="utf-8"))
data = [json.loads((cache / "pta.json").read_text(encoding="utf-8"))["schools"],
        pta_accounts_view.load(accounts, log=lambda line: None)]
print(hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest())
PY
}
# The commits the live site may be from: the one in last_deploy, and that of any deploy.sh run since. deploy.sh records
# no commit, but it writes site.tar.zst just before the upload, so that is what its checkout had at that moment. This
# covers runs by hand (from any worktree of this repo) and a run of this job killed before it wrote last_deploy.
deployed_commits() {
  marked commit
  git worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r tree; do
    archive="$tree/deploy/money/site.tar.zst"
    if [ "$archive" -nt "$MARK" ]; then git -C "$tree" rev-parse "HEAD@{$(date -r "$archive" +%s)}" 2>/dev/null || echo unknown; fi
  done
}
# Sets $head. A checkout switched to an older or unrelated branch would put an older site live.
check_commit() {
  local deployed
  head=$(git rev-parse HEAD) || { log "cannot read the checkout's commit; not deploying"; return 1; }
  if [ -n "${MONEY_DEPLOY_ANY_COMMIT:-}" ]; then return 0; fi
  for deployed in $(deployed_commits); do
    if git merge-base --is-ancestor "$deployed" "$head" 2>/dev/null; then continue; fi
    log "this checkout ($(git rev-parse --abbrev-ref HEAD), ${head:0:9}) does not contain ${deployed:0:9}, the last deployed commit; not deploying (MONEY_DEPLOY_ANY_COMMIT=1 overrides)"
    return 1
  done
}
# Left behind by a crash: its process is gone (or, as its number may have been reused, it is over three hours old: a slow
# deploy takes over one). A lock made by hand names no process and is stale after an hour.
lock_is_stale() {
  local pid limit=60; pid=$(cat "$LOCK/pid" 2>/dev/null)
  if [ -n "$pid" ]; then
    if ! ps -p "$pid" >/dev/null 2>&1; then return 0; fi
    limit=180
  fi
  [ -n "$(find "$LOCK" -maxdepth 0 -mmin "+$limit" 2>/dev/null)" ]
}
# One run at a time looks again and removes, or a second run could remove the lock the first has just made in its place.
# The system drops this inner lock (lockf) when its process ends, so it cannot itself be left behind.
remove_stale_lock() { ( lockf -s -t 10 9 && lock_is_stale && rm -rf "$LOCK" ) 9>"$LOCK.guard"; }
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  if lock_is_stale && remove_stale_lock; then log "taking over a lock left by an earlier deploy"; continue; fi
  if [ "$waited" -ge "$LOCK_WAIT" ]; then log "gave up after waiting ${waited}s for another deploy ($LOCK)"; exit 1; fi
  log "waiting for another deploy"
  nap=$((LOCK_WAIT - waited)); if [ "$nap" -gt 60 ]; then nap=60; fi
  sleep "$nap"; waited=$((waited + nap))
done
echo $$ >"$LOCK/pid"
trap 'if [ "$(cat "$LOCK/pid" 2>/dev/null)" = $$ ]; then rm -rf "$LOCK"; fi' EXIT   # not one taken over from this run
check_commit || exit 1
# Fold in anything the PTA website crawl found (its journal outlives the session that ran it). A merge that lowers
# the number of schools with a matched association is rolled back. cp -p keeps pta.json older than the crawl's finds
# when a merge fails, so the next run tries again.
if [ -f "$CACHE/pta_crawl.results.jsonl" ]; then
  python3 -c "import sys; from pipeline.money import pta_crawl as c; out = sys.argv[1]; c.write_outputs(out, c.Journal(c.journal_path(out)).latest())" "$CACHE/pta_crawl.json" \
    || log "could not rebuild the crawl outputs"
  if [ "$CACHE/pta_crawl.json" -nt "$CACHE/pta.json" ]; then
    before=$(python3 -c "import json; print(len(json.load(open('$CACHE/pta.json'))['schools']))")
    cp -p "$CACHE/pta.json" "$CACHE/pta.json.morning-prev"
    if python3 -m pipeline.money.pta --out "$CACHE/pta.json" --report "$CACHE/REPORT_pta.md" >"$CACHE/morning_pta.log" 2>&1; then
      after=$(python3 -c "import json; print(len(json.load(open('$CACHE/pta.json'))['schools']))")
      if [ "$after" -lt "$before" ]; then cp -p "$CACHE/pta.json.morning-prev" "$CACHE/pta.json"; log "PTA merge lowered matched schools ($before -> $after); rolled back"
      else log "merged crawl finds: $before -> $after schools with an association"; fi
    else cp -p "$CACHE/pta.json.morning-prev" "$CACHE/pta.json"; log "pta.py failed; pta.json restored"; fi
  fi
fi
unreadable="cannot read pta.json or pta_accounts.json; not deploying"
data=$(data_hash) || { log "$unreadable"; exit 1; }
if [ "$data" = "$(marked data)" ]; then log "no new parents' association data since the last deploy"; exit 0; fi
python3 -m pipeline.money.pta_accounts --reverify || log "re-verify failed"
# The two timing benchmarks are left out: they fail when the Mac is busy (the local models reading accounts push the
# load average past 400), which says nothing about whether the site is right.
if ! python3 -m pytest -q -p no:cacheprovider pipeline/money tests -k "money or areas or a1_ or a4_ or a5_ or b1_ or b3_ or shell or search or deploy" \
     --deselect pipeline/money/test_build_money.py::HardeningTest::test_six_thousand_schools_build_in_under_a_minute \
     --deselect pipeline/money/test_build_money.py::RealNearbyTest::test_add_nearby_runs_in_a_few_seconds >"$CACHE/morning_tests.log" 2>&1; then
  log "tests failed; not deploying (see $CACHE/morning_tests.log)"; exit 1
fi
check_commit || exit 1   # again: the checkout may have been switched while the tests ran
data=$(data_hash) || { log "$unreadable"; exit 1; }   # again: the re-verify may have changed it
log "deploying ${head:0:9}"
if "$DEPLOY"; then printf 'data %s\ncommit %s\n' "$data" "$head" >"$MARK.tmp" && mv "$MARK.tmp" "$MARK"; log "deployed"; else log "deploy FAILED"; exit 1; fi
