#!/usr/bin/env bash
# scripts/make-large-fixture.sh -- large Beads fixture for the M6
# performance pass + the corresponding E2E spec.
#
# Usage:
#   scripts/make-large-fixture.sh <target_dir> [issue_count]
#
# Creates a fresh Beads workspace at <target_dir> and seeds >=1000
# issues using `bd import` (one JSONL round-trip, sub-second) so the
# M6 perf spec (tests/e2e/m6-perf-large-backlog.spec.ts) can drive
# the GUI with a backlog that would be impractical to seed one
# `bd create` call at a time (~17s per 50 issues -> 6 minutes for
# 1000). The script mirrors the contract of scripts/make-fixture.sh
# (writes `.fixture-ids.json` for downstream consumers, prints a
# summary on stdout) but is intentionally kept separate so the
# default 25-issue fixture stays cheap for the other 12+ E2E specs.
#
# Layout:
#   - <count> epics evenly spaced (every Nth issue is type=epic so
#     a 1200-issue fixture has ~120 epics; EpicView can virtualise
#     past the 200-row spec ceiling)
#   - 4 children per epic (parent-child) so the epic tree renders
#     a non-trivial subtree even at scale
#   - The remainder are standalones (task/bug/feature/chore) with
#     a wide status distribution so every filter chip has data
#   - A small set of cross-issue blocks dependencies + a 3-hop
#     blocked chain so the dep graph stays interesting
#
# ID contract: unlike make-fixture.sh the IDs are fixed (`perf-e0`,
# `perf-s0`, `perf-c0`, ...): `bd import` keeps an ID that the JSONL
# carries. `$TARGET_DIR/.fixture-ids.json` maps roles to IDs so the
# E2E spec can navigate without re-discovering them from `bd list`.
#
# The edges travel in the same import, in each row's `dependencies`
# array (the format of `bd export`). Wiring them afterwards with
# `bd dep add --file` made seeding take 28 minutes at 10,000 issues
# and over five hours at 50,000 (Collier-3jg.23); in one import they
# take about one and four minutes.
#
# Sizes used by the Native-01 reference run (A01): 1200, 10000 and
# optionally 50000.
#
# Default issue count is 1200 so the perf spec exercises ~100
# rows above the spec ceiling (1000) without requiring the script
# to take more wall-clock than the test budget allows.

set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "usage: $0 <target_dir> [issue_count]" >&2
  exit 64
fi

TARGET_DIR="$1"
ISSUE_COUNT="${2:-1200}"

if [[ ! "$ISSUE_COUNT" =~ ^[0-9]+$ || "$ISSUE_COUNT" -lt 1000 ]]; then
  echo "error: issue_count must be an integer >= 1000 (got '$ISSUE_COUNT')" >&2
  exit 1
fi

if [[ -d "$TARGET_DIR" && -n "$(ls -A "$TARGET_DIR" 2>/dev/null || true)" ]]; then
  echo "error: target dir '$TARGET_DIR' is not empty" >&2
  exit 1
fi

mkdir -p "$TARGET_DIR"
cd "$TARGET_DIR"

# Bootstrap: git + bd. `bd init` needs a git repo (it auto-commits
# issues via Dolt); --quiet suppresses the Claude/Code integration
# prompts that would otherwise hang a headless run.
git init -q
# Never inherit a sync remote (cloud sessions export BD_SYNC_REMOTE):
# bd init would clone that real database into the fixture.
env -u BD_SYNC_REMOTE bd init --quiet --prefix perf >/dev/null

# Build the JSONL payload for `bd import`. We allocate counts so the
# total hits ISSUE_COUNT exactly:
#   - EPICS:        ISSUE_COUNT / 10 (every 10th issue is an epic)
#   - CHILDREN:     4 children per epic
#   - STANDALONES:  the remainder
# 1200 -> 120 epics, 480 children, 600 standalones. The 4:1 child
# ratio gives EpicView 480 children total -- a meaningful "many"
# for the virtualizer assertion below.
EPICS=$((ISSUE_COUNT / 10))
CHILDREN=$((EPICS * 4))
STANDALONES=$((ISSUE_COUNT - EPICS - CHILDREN))

echo "Building JSONL payload: $EPICS epics + $CHILDREN children + $STANDALONES standalones = $ISSUE_COUNT issues..."

# Generate the JSONL via Python. `bd import` drops a `parent` field,
# so the parent is a `parent-child` entry in `dependencies`.
PAYLOAD_FILE="$(mktemp -t make-large-fixture-XXXXXX.jsonl)"
python3 - "$EPICS" "$CHILDREN" "$STANDALONES" >"$PAYLOAD_FILE" <<'PYEOF'
import json
import sys


def edge(issue, target, kind):
    return {"issue_id": issue, "depends_on_id": target, "type": kind}


epics = int(sys.argv[1])
children = int(sys.argv[2])
standalones = int(sys.argv[3])

# Status distribution: every status gets a slice so the filter
# chips in the sidebar all have data. 40% closed (the typical
# "lots of history" case), 20% in_progress (active work), 15%
# blocked (live blockers), 10% deferred, 15% open (still triage).
# Distribute deterministically by index modulo.
STATUSES = ["closed", "closed", "closed", "closed",
            "in_progress", "in_progress",
            "blocked",
            "deferred",
            "open", "open", "open"]
# Priorities cycle through P0..P4 so the priority sort column is
# non-trivial at scale.
PRIORITIES = [0, 1, 2, 3, 4]
TYPES_STANDALONE = ["task", "bug", "feature", "chore"]

idx = 0

# Epics first (so we can use their IDs as parent for children).
# Title includes the role so downstream consumers can grep.
for i in range(epics):
    status = STATUSES[i % len(STATUSES)]
    priority = PRIORITIES[i % len(PRIORITIES)]
    obj = {
        "id": f"perf-e{i}",
        "title": f"perf-epic-{i:04d}",
        "issue_type": "epic",
        "priority": priority,
        "status": status,
        "labels": ["perf", "epic"],
    }
    print(json.dumps(obj))
    idx += 1

# Standalones next. A few `blocks` edges, incl. a 3-hop chain
# (s0 -> s1 -> s2) plus 27 single ones, keep the dependency graph
# non-empty at scale. Standalones only, so the epic tree stays clean.
blockers = {0: 1, 1: 2}
blockers.update({3 + 2 * i: 4 + 2 * i for i in range(27)})
for i in range(standalones):
    status = STATUSES[(idx + i) % len(STATUSES)]
    priority = PRIORITIES[(idx + i) % len(PRIORITIES)]
    itype = TYPES_STANDALONE[(idx + i) % len(TYPES_STANDALONE)]
    obj = {
        "id": f"perf-s{i}",
        "title": f"perf-standalone-{i:05d}",
        "issue_type": itype,
        "priority": priority,
        "status": status,
        "labels": ["perf", itype],
    }
    if i in blockers:
        obj["dependencies"] = [
            edge(obj["id"], f"perf-s{blockers[i]}", "blocks")
        ]
    print(json.dumps(obj))
    idx += 1

# Children last, four per epic in order.
for i in range(children):
    status = STATUSES[(idx + i) % len(STATUSES)]
    priority = PRIORITIES[(idx + i) % len(PRIORITIES)]
    obj = {
        "id": f"perf-c{i}",
        "title": f"perf-child-{i:05d}",
        "issue_type": "task",
        "priority": priority,
        "status": status,
        "labels": ["perf", "child"],
        "dependencies": [
            edge(f"perf-c{i}", f"perf-e{(i // 4) % epics}", "parent-child")
        ],
    }
    print(json.dumps(obj))
    idx += 1

assert idx == epics + standalones + children, f"BUG: index drift ({idx} != {epics + standalones + children})"
PYEOF

# Import. `--dolt-auto-commit=off` skips a Dolt commit per import
# (the default `off` already does, but be explicit so a future
# config change can't silently re-introduce per-issue commits and
# balloon the wall-clock).
bd import "$PAYLOAD_FILE" --dolt-auto-commit=off >/dev/null
echo "bd import done."

# A bd that skipped rows or edges must fail here, not in a
# measurement: compare the stored counts with the payload.
bd list --all --limit 0 --json | python3 -c '
import json, sys
rows = json.load(sys.stdin)
rows = rows if isinstance(rows, list) else rows.get("data") or rows["issues"]
kinds = [d["type"] for r in rows for d in r.get("dependencies") or []]
found = (len(rows), kinds.count("parent-child"), kinds.count("blocks"))
wanted = (int(sys.argv[1]), int(sys.argv[2]), 29)
assert found == wanted, f"BUG: issues, parent-child, blocks {found} != {wanted}"
' "$ISSUE_COUNT" "$CHILDREN"

# The payload has no randomness: the same ISSUE_COUNT always yields
# the same issues (titles, types, statuses, priorities, labels,
# edges, IDs). Its hash lets the reference run (src-tauri/tests/
# perf_reference.rs) prove two runs used identical input.
PAYLOAD_SHA256="$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$PAYLOAD_FILE")"

cat >"$TARGET_DIR/.fixture-ids.json" <<JSON
{
  "ISSUE_COUNT": $ISSUE_COUNT,
  "payload_sha256": "$PAYLOAD_SHA256",
  "EPICS": $EPICS,
  "CHILDREN": $CHILDREN,
  "STANDALONES": $STANDALONES,
  "EPIC_FIRST": "perf-e0",
  "EPIC_LAST": "perf-e$((EPICS - 1))",
  "CHILD_FIRST": "perf-c0",
  "CHILD_LAST": "perf-c$((CHILDREN - 1))",
  "STANDALONE_FIRST": "perf-s0"
}
JSON

rm -f "$PAYLOAD_FILE"

echo "Fixture created at $TARGET_DIR"
echo "  issues:    $ISSUE_COUNT ($EPICS epics + $CHILDREN children + $STANDALONES standalones)"
echo "  statuses:  closed(40%) in_progress(20%) blocked(15%) deferred(10%) open(15%)"
echo "  edges:     $CHILDREN parent-child + 29 cross-issue blocks incl. 2-hop blocked chain"
echo "  ids:       $TARGET_DIR/.fixture-ids.json"