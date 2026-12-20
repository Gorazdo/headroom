#!/usr/bin/env bash
# The visual loop: drives a real `claude --plugin-dir <repo>` in tmux and writes PNGs to shots/ (gitignored).
# One command: bash scripts/shots.sh
#   01 the empty state · 02–04 the pane at about 22, 40 and 60 rows (this chat tied to a ticket, others with and without) · 05 under the minimum
#   06 live: /color purple and one real `now` tool call (haiku, a few cents) · 07 the status line in a narrow window
# Never touches your real data: HEADROOM_DIR points at shots/.data, the chats are fixtures plus this run's own.
# Every claude it starts lives in this tmux server and ends with it. Outside 06 the model is unreachable.
# Needs tmux, claude, gh, jq, pnpm (playwright-core in devDependencies; Chromium from the Playwright cache).
set -u
repo=$(cd "$(dirname "$0")/.." && pwd)
out="$repo/shots"
data="$out/.data"
proj="$out/.proj"
sock=headroom-shots
mkdir -p "$out" "$proj"
rm -f "$out"/*.ansi "$out"/*.png
[ -d "$repo/node_modules/playwright-core" ] || (cd "$repo" && pnpm install --silent) || exit 1
tm() { tmux -L "$sock" "$@"; }
nap() { perl -e "select(undef,undef,undef,$1)"; }
fail=0

# wait until the screen shows $1 (a fixed string), up to $2 seconds
until_shows() {
  for _ in $(seq $((${2:-20} * 4))); do
    tm capture-pane -p -t s | grep -qF -- "$1" && return 0
    nap 0.25
  done
  echo "FAIL never showed: $1"
  tm capture-pane -p -t s | tail -50
  fail=1
  return 1
}
shot() { nap 0.8; tm capture-pane -e -p -t s >"$out/$1.ansi"; echo "shot $1"; }
iso() { date -u -r $(($(date +%s) - $1)) +%Y-%m-%dT%H:%M:%SZ; }
ev() { printf '{"ts":"%s","event":"%s","session_id":"%s","cwd":"%s","project":"p"}\n' "$(iso "$1")" "$2" "${3:-x1}" "$proj"; }

# `claude agents --json` from the pane goes through this wrapper: this run's own sessions (cwd = shots/.proj)
# plus fixture chats, so no real chat of the owner's shows in a shot. Anything else is the real claude.
real=$(command -v claude)
mkdir -p "$out/.bin"
cat >"$out/.bin/claude" <<'WRAP'
#!/usr/bin/env bash
if [ "${1:-} ${2:-}" = "agents --json" ]; then
  "$REAL_CLAUDE" agents --json | jq -c --arg d "$SHOTS_PROJ" --slurpfile f "$FIXTURE_CHATS" '[.[] | select(.cwd == $d)] + $f[0]'
  exit 0
fi
exec "$REAL_CLAUDE" "$@"
WRAP
chmod +x "$out/.bin/claude"
aug=$(($(date -j -f %Y-%m-%d 2026-08-04 +%s) * 1000))
jq -n --arg p "$proj" --argjson aug "$aug" --argjson t "$(($(date +%s) * 1000 - 3600000))" '[
  {sessionId: "f1", cwd: $p, name: "Software factory research and plan", kind: "interactive", status: "busy", startedAt: $t},
  {sessionId: "f2", cwd: $p, name: "Slow Ask page on HDD", kind: "interactive", status: "waiting", startedAt: $t},
  {sessionId: "f3", cwd: "/w/other", name: "supabase-preview-deploy-fix", kind: "interactive", status: "idle", startedAt: $t},
  {sessionId: "f4", cwd: $p, name: "Live MDX Components", kind: "background", state: "blocked", startedAt: $aug},
  {sessionId: "f5", cwd: $p, name: "TRL-6 | Work", kind: "background", state: "blocked", startedAt: $aug}]' >"$out/.chats.json"

start() { # <columns> <rows> [live: a reachable model, haiku]
  local model="ANTHROPIC_BASE_URL=http://127.0.0.1:9 claude"
  [ -n "${3:-}" ] && model="claude --model haiku"
  tm kill-server 2>/dev/null
  printf "set -g default-terminal tmux-256color\nset -as terminal-features ',*:RGB'\n" >"$out/.tmux.conf"
  tm -f "$out/.tmux.conf" new-session -d -s s -x "$1" -y "$2" -c "$proj" \
    "env COLORTERM=truecolor PATH='$out/.bin:$PATH' REAL_CLAUDE='$real' SHOTS_PROJ='$proj' FIXTURE_CHATS='$out/.chats.json' HEADROOM_DIR='$data' $model --plugin-dir '$repo'"
  # a folder Claude Code has not seen asks for trust first
  for _ in $(seq 80); do
    case "$(tm capture-pane -p -t s)" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"╭─ NOW"* | *"headroom · "*) return 0 ;; esac
    nap 0.25
  done
}
# this run's session id: the newest interactive session in shots/.proj
sid() { "$real" agents --json | jq -r --arg d "$proj" '[.[] | select(.cwd == $d and .kind == "interactive")] | sort_by(.startedAt) | last | .sessionId'; }
prep() { rm -rf "$data" && mkdir -p "$data"; }

# ---- 01 the empty state: no note, no milestone, an empty log ----
prep
start 170 44
until_shows '╭─ CHATS' && until_shows 'nothing noted yet' && until_shows 'no milestone' 40 && shot 01-empty

# ---- 02–05 the full pane at three heights and under the minimum ----
prep
{
  for a in 20000 19000 18500 3000 2400 1500 900 600 300; do ev $a UserPromptSubmit; ev $((a - 60)) Stop; done
  ev 7000 UserPromptSubmit x2
  ev 6900 Stop x2
} >"$data/activity.jsonl"
jq -n --arg p "$proj" '{($p): "Gorazdo/neurofolio#1257"}' >"$data/milestones.json"
# fixture chats' /color: one agent-color row each in a transcript beside this run's own (f4, f5: none, plain)
tdir="$HOME/.claude/projects/$(printf %s "$proj" | tr -c 'a-zA-Z0-9\n' -)"
mkdir -p "$tdir"
for fc in f1:red f2:green f3:orange; do echo "{\"type\":\"agent-color\",\"agentColor\":\"${fc#*:}\"}" >"$tdir/${fc%%:*}.jsonl"; done
start 170 44
until_shows '╭─ CHATS'
id=$(sid)
[ -n "$id" ] && [ "$id" != null ] || { echo "FAIL no session id for the shots session"; fail=1; }
mkdir -p "$data/now"
# fixture chats noted steps: one on the milestone with a ticket; 9 steps (one cell each) and 14 (scaled to the bar), no milestone
jq -n '{steps: [{t: "a", state: "done"}, {t: "b", state: "done"}, {t: "c", state: "doing"}, {t: "d", state: "planned"}], milestone: "Gorazdo/neurofolio#1257", ticket: 1264}' >"$data/now/f1.json"
jq -n '{steps: ([range(9)] | map({t: "s", state: (if . < 5 then "done" else "planned" end)}))}' >"$data/now/f2.json"
jq -n '{steps: ([range(14)] | map({t: "s", state: (if . < 3 then "done" else "planned" end)}))}' >"$data/now/f3.json"
jq -n '{milestone: "Gorazdo/neurofolio#1257", ticket: 1262, now: "Porting the approved pane into the plugin", next: "Open the PNGs and say what reads as a mess",
  steps: [{t: "Read the approved layout", state: "done"}, {t: "Port the pane", state: "done"}, {t: "Take real-frame shots", state: "doing"},
          {t: "Run the checks", state: "planned"}, {t: "Ship 1.0.0", state: "planned"}, {t: "Update the marketplace", state: "planned"}]}' >"$data/now/$id.json"
until_shows "Headless v1" 60 && until_shows "for #1262" && until_shows "▸ " && until_shows "Take real-frame shots" && until_shows "other folders" 40
# the pane gets about 8 rows fewer than the terminal
for size in "30 02-rows-22" "48 03-rows-40" "68 04-rows-60" "20 05-under-minimum"; do
  set -- $size
  tm resize-window -t s -x 170 -y "$1"
  nap 3
  shot "$2"
done
tm kill-server
rm -f "$tdir"/f[1-5].jsonl

# ---- 06 live: the chat colour from /color, one real call of the now tool keyed by this session ----
prep
start 170 44 live
until_shows '╭─ CHATS'
id=$(sid)
# the NOW frame in the fallback teal, before /color
frame() { tm capture-pane -e -p -t s | grep -F "NOW" | grep -oE "38;5;[0-9]+m(.\[48;5;[0-9]+m)?╭" | head -1; }
teal=$(frame)
tm send-keys -t s -l '/color purple'; nap 0.5; tm send-keys -t s Enter; nap 2
tm send-keys -t s -l 'Call the mcp__headroom__now tool once with now "Checking the live tool", next "Open the PNGs", steps [{"t":"Write the pane","state":"done"},{"t":"Take shots","state":"doing"},{"t":"Ship 1.0.0","state":"planned"}]. Then reply "ok" and nothing else.'
nap 0.5; tm send-keys -t s Enter
for _ in $(seq 480); do [ -s "$data/now/$id.json" ] && break; nap 0.25; done
[ -s "$data/now/$id.json" ] && echo "PASS the now tool wrote now/$id.json, this session's id" || { echo "FAIL the now tool did not write now/$id.json"; ls -R "$data"; fail=1; }
# the colour is read every 30 s
for _ in $(seq 200); do [ "$(frame)" != "$teal" ] && break; nap 0.25; done
[ -n "$(frame)" ] && [ "$(frame)" != "$teal" ] && echo "PASS the pane took /color purple: $teal -> $(frame)" || { echo "FAIL the pane did not take /color purple"; fail=1; }
shot 06-live-color
tm kill-server

# ---- 07 a narrow window (under 110 columns no pane seats, even one once opened): the quiet status line ----
start 100 30
until_shows 'headroom · ' && shot 07-status-narrow
tm kill-server

node "$repo/scripts/ansi2png.mjs" "$out" >/dev/null || fail=1
ls "$out"/*.png
[ $fail -eq 0 ] && echo "PASS shots: $out" || echo "FAIL shots"
exit $fail
