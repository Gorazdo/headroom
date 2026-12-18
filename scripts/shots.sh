#!/usr/bin/env bash
# The visual loop: drives a real `claude --plugin-dir <repo>` in tmux with real keys and writes
# PNGs to shots/ (gitignored). One command: bash scripts/shots.sh
# The full run: the first frame (found on the marketplace, installed), "how it works" by keys, onboarding ticked by real events
# (a plan file written, a step ticked by keys, a return after a 15-min break, the Headroom chat
# started), Today, the Headroom chat row and the ← list showing it, back after 3 h, a normal plan.
# Then the first frame in the light theme.
# Fails if the first frame lacks the onboarding plan, if its marketplace wording is wrong, if an event
# does not tick its step, or if ↓ / Enter / Esc do not walk the pane.
# Needs tmux, claude, jq, pnpm (playwright-core in devDependencies; Chromium from the Playwright cache).
# Never touches your real data: HEADROOM_DIR points at shots/.data-*. No model is called; the
# Headroom chat it starts is an idle background session, stopped by its id at the end.
set -u
repo=$(cd "$(dirname "$0")/.." && pwd)
out="$repo/shots"
sock=headroom-shots
mkdir -p "$out"
rm -f "$out"/*.ansi "$out"/*.png
[ -d "$repo/node_modules/playwright-core" ] || (cd "$repo" && pnpm install --silent) || exit 1
tm() { tmux -L "$sock" "$@"; }
nap() { perl -e "select(undef,undef,undef,$1)"; }
fail=0
chat_ids=()

# wait until the screen shows $1 (a fixed string), up to $2 seconds
until_shows() {
  for _ in $(seq $((${2:-15} * 4))); do
    tm capture-pane -p -t s | grep -qF -- "$1" && return 0
    nap 0.25
  done
  echo "FAIL never showed: $1"
  tm capture-pane -p -t s | tail -40
  fail=1
  return 1
}
shot() { nap 0.6; tm capture-pane -e -p -t s >"$out/$1.ansi"; echo "shot $1"; }
iso() { date -u -r $(($(date +%s) - $1)) +%Y-%m-%dT%H:%M:%SZ; }
prompt_at() { printf '{"ts":"%s","event":"UserPromptSubmit","session_id":"%s","cwd":"%s","project":"%s","prompt":"%s"}\n' "$(iso "$1")" "${4:-shots}" "${3:-$repo}" "$(basename "${3:-$repo}")" "${2:-fix the save in writer}"; }
# the activity log with one prompt $1 seconds ago in this project
log_at() { prompt_at "$1" >"$data/activity.jsonl"; }
# onboarding step $1 (0-based) is ticked in its file, or this run fails
ticked() {
  for _ in $(seq 20); do
    [ "$(jq -r ".steps[$1].done // false" "$data/ladders/_onboarding.json" 2>/dev/null)" = true ] && { echo "PASS onboarding step $(($1 + 1)) ticked: $2"; return 0; }
    nap 0.25
  done
  echo "FAIL onboarding step $(($1 + 1)) did not tick on: $2"
  fail=1
  return 1
}
# the plan: status, how many done, which one the agent proposes (0 = none)
plan() {
  local status=$1 done=$2 maybe=${3:-0}
  jq -n --arg s "$status" --argjson d "$done" --argjson m "$maybe" '{title: "the Save button", status: $s, steps: [
    ["Map the tickets", "open the board", "look", true],
    ["Sketch the storage", "list the tables writer uses", "look", true],
    ["Hook on session start", "read session.start in the types", "do", true],
    ["Check saving", "open :10150 and press Save", "look", true],
    ["Test the empty store", "write one failing test", "do", true],
    ["Dark theme", "list the colour tokens", "do", false],
    ["Shots 320/768/1024", "run the shot script", "look", false]
  ] | to_entries | map({t: .value[0], first: .value[1], kind: .value[2], base: .value[3], done: (.key < $d), maybeDone: (.key + 1 == $m)})}' >"$data/ladders/headroom.json"
}
# give the pane the keys (ring on row 1), then ↓ until the ring is on the row that reads $1
keys_on() {
  tm send-keys -t s -l '/headroom'; nap 0.3; tm send-keys -t s Enter
  until_shows '↑↓ move · Enter acts' || return 1
  nap 0.6
  # one ↓ at a time, each waited out: a ↓ sent before the last one is drawn overshoots
  for _ in $(seq 9); do
    tm capture-pane -p -t s | grep -qE -- "›$1" && return 0
    local before
    before=$(tm capture-pane -p -t s)
    tm send-keys -t s Down
    for _ in $(seq 12); do nap 0.25; [ "$(tm capture-pane -p -t s)" != "$before" ] && break; done
    nap 0.3
  done
  echo "FAIL the ring never reached: $1"
  fail=1
  return 1
}

prep() { data="$out/.data-$1"; rm -rf "$data" && mkdir -p "$data/ladders"; }
start() { # <columns> <rows> [theme]
  tm kill-server 2>/dev/null
  printf "set -g default-terminal tmux-256color\nset -as terminal-features ',*:RGB'\n" >"$out/.tmux.conf"
  # HEADROOM_INSTALLED: the install record is a fixture here, so the real one is never read
  tm -f "$out/.tmux.conf" new-session -d -s s -x "$1" -y "$2" -c "$repo" \
    "env COLORTERM=truecolor HEADROOM_DIR='$data' HEADROOM_LOG='$data/activity.jsonl' HEADROOM_INSTALLED='$data/installed.json' claude --plugin-dir '$repo' ${3:+--settings '{\"theme\":\"$3\"}'}"
}
seat() {
  # a folder Claude Code has not seen asks for trust first
  for _ in $(seq 60); do
    s=$(tm capture-pane -p -t s)
    case "$s" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"Onboarding 2/7"*) return 0 ;; esac
    nap 0.25
  done
  # a narrow window does not seat a pane nobody asked for: ask, as a person would
  tm send-keys -t s -l '/headroom'; nap 0.3; tm send-keys -t s Enter; nap 0.5; tm send-keys -t s Escape
}
# the install record, as `claude plugin install` writes it (a fixture: the real one is never read)
installed() { printf '{"version":2,"plugins":{"headroom@gorazdo-plugins":[{"scope":"user","installPath":"/x","version":"0.3.0","installedAt":"%s"}]}}\n' "$(iso 120)" >"$data/installed.json"; }
# the one first frame: found on the marketplace, installed from it, or this run fails
marketplace_frame() {
  until_shows 'Found headroom on the marketplace' 20 && until_shows 'Installed from gorazdo-plugins.' && until_shows '✓ Found out about headroom' && first_frame
}
# the first frame: the onboarding plan with steps 1–2 ticked and step 3 current, or this run fails
first_frame() {
  for _ in $(seq 20); do [ -s "$data/ladders/_onboarding.json" ] && break; nap 0.25; done
  jq -e '(.steps | length) == 7 and ([.steps[] | .done // false] == [true, true, false, false, false, false, false])' "$data/ladders/_onboarding.json" >/dev/null ||
    { echo "FAIL first frame: no onboarding plan with steps 1–2 ticked"; fail=1; }
  until_shows '▶ Get to know headroom' && until_shows 'Onboarding 2/7'
}

# ---- the full run: by keys and real events ----
prep full
installed
start 110 50
seat
marketplace_frame && shot 01-first-frame

# step 3 by keys: Enter on the first row, four screens, Got it
keys_on ' Show me how it works' && tm send-keys -t s Enter
until_shows '1/4  Hooks write a log' && shot 02-how-1
for n in 2 3 4; do tm send-keys -t s Enter; until_shows "$n/4  "; done
tm send-keys -t s Enter
ticked 2 'Got it, after the four screens'
until_shows '▶ Make your first plan' && shot 03-first-plan

# step 4: the agent writes a plan (here, the file it would write)
log_at 240
plan draft 0
ticked 3 'a plan file written'
until_shows 'proposes 7 steps' && shot 04-draft
tm send-keys -t s C-g
until_shows '▶ open the board' && shot 05-step
# step 5: tick a step by keys (↓ to "Mark it done ✓", Enter)
keys_on ' Mark it done ✓' && shot 05a-keys-down && tm send-keys -t s Enter
until_shows 'My plan 1/7'
[ "$(jq '[.steps[] | select(.done)] | length' "$data/ladders/headroom.json")" = 1 ] || { echo "FAIL Enter on 'Mark it done' did not tick step 1"; fail=1; }
jq -e '.steps[0].doneAt' "$data/ladders/headroom.json" >/dev/null || { echo "FAIL the tick wrote no doneAt"; fail=1; }
ticked 4 'a step of yours ticked'
# Esc hands the keys back
tm send-keys -t s Escape
until_shows 'ctrl+x tab: into the pane' && shot 05b-keys-esc
tm capture-pane -p -t s | grep -qF '› ' && { echo "FAIL the ring still shows after Esc"; fail=1; }
# step 6: a return after a 15-min break, as the log records it
{
  for d in 1 1 1 2 2 2 2 2 4 4; do prompt_at $((d * 86400)) 'earlier work'; done
  for s in 2700 2580 2460 2400 1500 1320 1200; do prompt_at $s 'read the actor seam'; done
  prompt_at 2520 'fix the menu' /w/neurofolio s2
  prompt_at 0 'back at it'
} | sort >"$data/activity.jsonl"
ticked 5 'a prompt after a 15-min pause'
keys_on '○ Onboarding 6/7' && tm send-keys -t s Enter
until_shows '▶ Meet the Headroom chat' && shot 06-onboarding-mid

# Today: counted from the log, ≈ on the estimate, — where nothing is measured
keys_on '○ Today' && tm send-keys -t s Enter
until_shows 'Today with headroom' && until_shows 'since last pause' && shot 07-today

# the Headroom chat: the menu row, then started for real, then the ← list
keys_on '○ Headroom chat' && tm send-keys -t s Enter
until_shows 'Headroom chat is not running' && shot 08-chat-row
tm send-keys -t s C-g
until_shows 'Headroom chat is running' 60 && ticked 6 'the Headroom chat started' && until_shows 'Onboarding 7/7 ✓' && shot 09-chat-running
id=$(claude agents --json | jq -r --arg d "$data" '.[] | select(.name == "Headroom" and .cwd == $d) | .id' | head -1)
[ -n "$id" ] && chat_ids+=("$id") || { echo "FAIL claude agents does not list the Headroom chat"; fail=1; }
# the ← list: ← at an empty prompt opens the agent view, the same list `claude agents` draws. It is
# drawn here in a window of its own: ← would move this test session to the background, where it
# loses HEADROOM_DIR and would read the real data dir.
tm new-window -t s -n agents "claude agents"; nap 4
tm capture-pane -p -t s:agents | grep -qF Headroom || { echo "FAIL the ← list does not show the Headroom chat"; fail=1; }
tm capture-pane -e -p -t s:agents >"$out/10-left-list.ansi"; echo "shot 10-left-list"
tm kill-window -t s:agents; nap 0.5
# stop it now, by its id: a later run must not see it
for id in "${chat_ids[@]}"; do claude stop "$id" >/dev/null; claude rm "$id" >/dev/null; echo "stopped and removed the Headroom chat $id"; done

# back after 3 h: what is done, then a look step
plan accepted 3 && log_at $((3 * 3600 + 600))
keys_on "[●○] My plan" && tm send-keys -t s Enter
until_shows 'Welcome back' && shot 11-back-3h
# a normal plan, mid-way
log_at 240
until_shows '▶ open :10150 and press Save' && shot 12-plan
tm kill-server

# ---- the light theme: the pane uses theme keys only ----
prep light
installed
start 110 50 light
seat
marketplace_frame && shot 13-light-first-frame
tm kill-server

node "$repo/scripts/ansi2png.mjs" "$out" >/dev/null || fail=1
ls "$out"/*.png
[ $fail -eq 0 ] && echo "PASS shots: $out" || echo "FAIL shots"
exit $fail
