#!/usr/bin/env bash
# The visual loop: drives a real `claude --plugin-dir <repo>` in tmux, walks the tour and
# every pane state, and writes PNGs to shots/ (gitignored). One command: bash scripts/shots.sh
# Fails if the first run does not show the tour, a state never appears, or the keys do not
# walk the pane: ↓ must move the ring row by row, Enter must act, Esc must hand the keys back.
# Needs tmux, claude, pnpm (playwright-core in devDependencies; Chromium from the Playwright cache).
# Never touches your real data: HEADROOM_DIR points at shots/.data-*. No model is called.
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
# the activity log with one prompt $1 seconds ago in this project
log_at() { printf '{"ts":"%s","event":"UserPromptSubmit","session_id":"shots","cwd":"%s","project":"headroom","prompt":"fix the save in writer"}\n' "$(iso "$1")" "$repo" >"$data/activity.jsonl"; }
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

run() { # <label> <columns> <rows> [theme]
  local tag=$1
  data="$out/.data-$tag"
  rm -rf "$data" && mkdir -p "$data/ladders"
  tm kill-server 2>/dev/null
  printf "set -g default-terminal tmux-256color\nset -as terminal-features ',*:RGB'\n" >"$out/.tmux.conf"
  tm -f "$out/.tmux.conf" new-session -d -s s -x "$2" -y "$3" -c "$repo" \
    "env COLORTERM=truecolor HEADROOM_DIR='$data' HEADROOM_LOG='$data/activity.jsonl' claude --plugin-dir '$repo' ${4:+--settings '{\"theme\":\"$4\"}'}"
  # a folder Claude Code has not seen asks for trust first
  for _ in $(seq 40); do
    s=$(tm capture-pane -p -t s)
    case "$s" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"headroom ·"* | *"headroom: headroom"*) break ;; esac
    nap 0.25
  done
  # a narrow window does not seat a pane nobody asked for: ask, as a person would
  tm capture-pane -p -t s | grep -qF 'headroom · ' || { tm send-keys -t s -l '/headroom'; nap 0.3; tm send-keys -t s Enter; }

  # first run: the tour, or this run fails
  until_shows 'tour 1/4' 20 && shot "$tag-01-tour-1"
  for n in 2 3 4; do
    tm send-keys -t s C-g
    until_shows "tour $n/4" && shot "$tag-0$n-tour-$n"
  done
  tm send-keys -t s C-g
  until_shows 'No plan yet' && shot "$tag-05-no-plan"
  [ -e "$data/toured" ] || { echo "FAIL the tour did not set $data/toured"; fail=1; }
  ls "$data/ladders" | grep -q . && { echo "FAIL the tour wrote into the real ladders dir"; fail=1; }

  log_at 240
  plan draft 0 && until_shows 'proposes 7 steps' && shot "$tag-06-draft"
  plan accepted 3 && until_shows 'open :10150 and press Save' && shot "$tag-07-step"
  # keyboard only: /headroom gives the pane the keys, ring on the first row; ↓ ↓ Enter ticks step 4
  tm send-keys -t s -l '/headroom'; nap 0.3; tm send-keys -t s Enter
  until_shows '› Start' && until_shows '↑↓ move · Enter acts' && shot "$tag-07a-keys-open"
  tm send-keys -t s Down
  until_shows '› Skip to the next step' && shot "$tag-07b-keys-down"
  tm send-keys -t s Down
  until_shows '› Mark it done ✓' && shot "$tag-07c-keys-down-down"
  tm send-keys -t s Enter
  until_shows '4/7' && until_shows '› Start' && shot "$tag-07d-keys-enter"
  [ "$(jq '[.steps[] | select(.done)] | length' "$data/ladders/headroom.json")" = 4 ] || { echo "FAIL Enter on 'Mark it done' did not tick step 4"; fail=1; }
  tm send-keys -t s Escape
  until_shows 'ctrl+x tab: into the pane' && shot "$tag-07e-keys-esc"
  tm capture-pane -p -t s | grep -qF '› ' && { echo "FAIL the ring still shows after Esc"; fail=1; }
  plan accepted 3 4 && until_shows 'Step 4 looks done' && shot "$tag-08-confirm"
  plan accepted 5 && until_shows 'Enough for today' && shot "$tag-09-enough"
  plan accepted 3 && log_at $((3 * 3600 + 600)) && until_shows 'Welcome back' && shot "$tag-10-back-3h"
  log_at $((3 * 86400)) && until_shows 'Long time no see' && shot "$tag-11-long"
  tm kill-server
}

run narrow 110 46
run wide 200 46
run light 110 46 light # the pane follows the theme: theme keys only
node "$repo/scripts/ansi2png.mjs" "$out" >/dev/null || fail=1
ls "$out"/*-pane.png
[ $fail -eq 0 ] && echo "PASS shots: $out" || echo "FAIL shots"
exit $fail
