#!/usr/bin/env bash
# The visual loop: drives a real `claude --plugin-dir <repo>` in tmux with real keys and writes
# PNGs to shots/ (gitignored). One command: bash scripts/shots.sh
# The full run: the first frame (found on the marketplace, installed), "how it works" by keys, onboarding ticked by real events
# (a plan file written, a step ticked by keys, a return after a 15-min break, the Headroom chat
# started), Today, the Headroom chat row and the ← list showing it, back after 3 h, a normal plan.
# Then 0.4 with the model unreachable: the waiting section, a card opened by Enter and closed by Esc, one
# accepted by a second Enter, a draft parked by ctrl+p and by /headroom park, the return card with a handoff note.
# Then 0.4.1, the calm pass: the home with nothing waiting, with one fresh item beside three stale chats,
# the same pane in a short, a medium and a tall terminal, and the status line alone in a narrow one.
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
  until_shows "↑↓ move · enter" || return 1
  nap 0.6
  # one ↓ at a time, each waited out: a ↓ sent before the last one is drawn overshoots
  for _ in $(seq 9); do
    tm capture-pane -p -t s | grep -qE -- "› ?$1" && return 0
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

# the pane's `claude agents --json` goes through this wrapper: this run's own sessions (cwd = the data dir)
# plus the fixture chats in shots/.chats.json, so no real session of the owner's shows in a shot. Anything
# else is the real claude.
real=$(command -v claude)
mkdir -p "$out/.bin"
cat >"$out/.bin/claude" <<'WRAP'
#!/usr/bin/env bash
if [ "${1:-} ${2:-}" = "agents --json" ]; then
  "$REAL_CLAUDE" agents --json | jq -c --arg d "$HEADROOM_DIR" --slurpfile f "$FIXTURE_CHATS" '[.[] | select(.cwd == $d)] + $f[0]'
  exit 0
fi
exec "$REAL_CLAUDE" "$@"
WRAP
chmod +x "$out/.bin/claude"
# the fixture chats: one blocked on you with no start time (fresh) unless a part says otherwise
chats() { printf '%s\n' "$1" >"$out/.chats.json"; }
chats '[{"id": "f00d", "name": "e2e fixer", "kind": "background", "state": "blocked", "cwd": "/w/app"}]'

prep() { data="$out/.data-$1"; rm -rf "$data" && mkdir -p "$data/ladders"; }
start() { # <columns> <rows> [theme] [dead: the model unreachable, so a sent prompt costs nothing]
  tm kill-server 2>/dev/null
  printf "set -g default-terminal tmux-256color\nset -as terminal-features ',*:RGB'\n" >"$out/.tmux.conf"
  # HEADROOM_INSTALLED: the install record is a fixture here, so the real one is never read
  tm -f "$out/.tmux.conf" new-session -d -s s -x "$1" -y "$2" -c "$repo" \
    "env COLORTERM=truecolor PATH='$out/.bin:$PATH' REAL_CLAUDE='$real' FIXTURE_CHATS='$out/.chats.json' HEADROOM_DIR='$data' HEADROOM_LOG='$data/activity.jsonl' HEADROOM_INSTALLED='$data/installed.json' ${4:+ANTHROPIC_BASE_URL=http://127.0.0.1:9} claude --plugin-dir '$repo' ${3:+--settings '{\"theme\":\"$3\"}'}"
}
seat() {
  # a folder Claude Code has not seen asks for trust first
  for _ in $(seq 60); do
    s=$(tm capture-pane -p -t s)
    case "$s" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"step 3 of 7"*) return 0 ;; esac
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
  until_shows "● Get to know headroom" && until_shows "step 3 of 7"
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
until_shows 'open the board' && until_shows 'step 1 of 7' && shot 05-step
# step 5: tick a step by keys (↓ to "Mark it done", Enter)
keys_on ' Mark it done' && shot 05a-keys-down && tm send-keys -t s Enter
until_shows 'step 2 of 7'
[ "$(jq '[.steps[] | select(.done)] | length' "$data/ladders/headroom.json")" = 1 ] || { echo "FAIL Enter on 'Mark it done' did not tick step 1"; fail=1; }
jq -e '.steps[0].doneAt' "$data/ladders/headroom.json" >/dev/null || { echo "FAIL the tick wrote no doneAt"; fail=1; }
ticked 4 'a step of yours ticked'
# Esc hands the keys back
tm send-keys -t s Escape
until_shows "/headroom to use the keys" && shot 05b-keys-esc
tm capture-pane -p -t s | grep -qF '› ' && { echo "FAIL the ring still shows after Esc"; fail=1; }
# step 6: a return after a 15-min break, as the log records it
{
  for d in 1 1 1 2 2 2 2 2 4 4; do prompt_at $((d * 86400)) 'earlier work'; done
  for s in 2700 2580 2460 2400 1500 1320 1200; do prompt_at $s 'read the actor seam'; done
  prompt_at 2520 'fix the menu' /w/neurofolio s2
  prompt_at 0 'back at it'
} | sort >"$data/activity.jsonl"
ticked 5 'a prompt after a 15-min pause'
keys_on '○ Onboarding' && tm send-keys -t s Enter
until_shows '▶ Meet the Headroom chat' && shot 06-onboarding-mid

# Today: counted from the log, ≈ on the estimate, — where nothing is measured
keys_on '○ Today' && tm send-keys -t s Enter
until_shows 'Today, across every chat' && until_shows 'since last pause' && shot 07-today

# the Headroom chat: the menu row, then started for real, then the ← list
keys_on '○ Headroom chat' && tm send-keys -t s Enter
until_shows 'Headroom chat is not running' && shot 08-chat-row
tm send-keys -t s C-g
until_shows 'Headroom chat is running' 60 && ticked 6 'the Headroom chat started' && shot 09-chat-running
# onboarding is finished: it leaves the menu
nap 1; tm capture-pane -p -t s | grep -qF 'Onboarding' && { echo "FAIL a finished onboarding is still in the menu"; fail=1; }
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
until_shows "YOU LEFT OFF" && until_shows "No handoff note was written" && shot 11-back-3h
# a normal plan, mid-way
log_at 240
until_shows 'open :10150 and press Save' && until_shows 'step 4 of 7' && shot 12-plan
tm kill-server

# ---- 0.4: waiting on you, park it, the return card ----
# The model is unreachable here (start ... dead): accepting a waiting item sends a real prompt, which
# then fails to connect, so no tokens are spent. No session is started in this part.
prep wait
installed
plan accepted 3 && log_at 240
jq -n '[{id: "e2e", title: "e2e + headless: 6 questions", why: "A decision page waits on your picks.", rec: "take all recommended", send: "headroom: e2e + headless, take all recommended (6 questions)"},
        {id: "pick", title: "Which of the five features stay?", why: "The prototype is published.", rec: "Waiting on you + Handoff note first"}]' >"$data/waiting.json"
jq -n --arg t "$(iso 600)" '[{text: "drift nudge, ruled not now", at: $t}, {text: "day weather line", at: $t}, {text: "pause days", at: $t}]' >"$data/parked.json"
start 110 50 '' dead
for _ in $(seq 60); do
  s=$(tm capture-pane -p -t s)
  case "$s" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"WAITING ON YOU"*) break ;; esac
  nap 0.25
done
# home: NOW, PLAN, then WAITING ON YOU (2 from the file + the blocked fixture chat), PARKED, TODAY
until_shows "WAITING ON YOU" && until_shows "e2e + headless: 6 questions" && until_shows '· drift nudge, ruled not now' && shot 14-home-waiting
# Enter on an item opens its card, nothing sent; Esc closes it, nothing sent
keys_on ' e2e \+ headless' && tm send-keys -t s Enter
until_shows 'take all recommended' && until_shows 'Accept the recommended' && shot 15-waiting-card
tm send-keys -t s Escape
until_shows "NOW ─" && until_shows "PLAN ─"
tm capture-pane -p -t s | grep -qF 'Accept the recommended' && { echo "FAIL Esc did not close the card"; fail=1; }
[ "$(jq length "$data/waiting.json")" = 2 ] || { echo "FAIL Esc changed waiting.json"; fail=1; }
# the second Enter accepts: the recommended answer goes out as the owner's prompt, the item leaves the file
keys_on ' e2e \+ headless' && tm send-keys -t s Enter
until_shows 'Accept the recommended' && tm send-keys -t s Enter
until_shows '✓ accepted: take all recommended' && until_shows 'e2e + headless, take all recommended' && until_shows "NOW ─" && shot 16-accepted
jq -e 'map(.id) == ["pick"]' "$data/waiting.json" >/dev/null || { echo "FAIL accept did not take the item out of waiting.json"; fail=1; }
# back to the prompt, stop the failing turn
tm send-keys -t s Escape; nap 0.5; tm send-keys -t s Escape; nap 1
# park it: ctrl+p takes the draft from the prompt box, sends nothing, keeps the step
before=$(shasum "$data/ladders/headroom.json")
tm send-keys -t s -l 'rename the Today strip?'; nap 0.5; tm send-keys -t s C-p
until_shows '✓ parked · your step is unchanged' && until_shows '· rename the Today strip?' && shot 17-parked
[ "$(jq -r '.[0].text' "$data/parked.json")" = 'rename the Today strip?' ] || { echo "FAIL ctrl+p did not park the draft"; fail=1; }
tm capture-pane -p -t s | grep -qF '❯ rename the Today strip?' && { echo "FAIL the draft stayed in the prompt box"; fail=1; }
[ "$(shasum "$data/ladders/headroom.json")" = "$before" ] || { echo "FAIL parking changed the plan"; fail=1; }
# /headroom park <thought> does the same from anywhere
tm send-keys -t s -l '/headroom park see sessions on the other Mac'; nap 0.5; tm send-keys -t s Enter
until_shows '· see sessions on the other Mac'
# the return card: away 5 h, the agent's handoff note (as the handoff tool writes it)
mkdir -p "$data/handoff"
jq -n --arg t "$(iso 18000)" '{leftOff: "0.3.0 onboarding was building, the feature prototype was just published.", next: "Open the prototype and pick which features stay.", at: $t}' >"$data/handoff/headroom.json"
log_at 18000
until_shows 'YOU LEFT OFF' && until_shows 'NEXT TIME' && until_shows 'Open the prototype and pick which' && until_shows 'the note is 5 h 0 min old' && shot 18-return-card
# Enter on the first row: back to NOW, the card gone
keys_on ' Continue from here' && tm send-keys -t s Enter
until_shows "NOW ─" && until_shows "Start"
tm kill-server

# ---- 0.4.1, the calm pass: the owner's own first plan, nothing done yet ----
# never on screen in a normal state: an alarm mark, "blocked", a count of nothing done, key jargon
calm() {
  local s
  s=$(tm capture-pane -p -t s)
  for bad in '⚠' '◆' 'is blocked' '0 of 6' '0/6' '^G' 'look step'; do
    case "$s" in *"$bad"*) echo "FAIL $1 shows: $bad"; fail=1 ;; esac
  done
}
old=$((($(date +%s) - 132 * 86400) * 1000))
prep calm
installed
jq -n '{title: "Headless v1 — work the map top-down", status: "accepted", steps: [
  ["Reread the Headless v1 map", "Open map #1257 and read its Notes at the top"], ["Open the actor seam ticket", "open ticket 1258"],
  ["Answer one 1259 question", "pick the first open question"], ["Close 1259 with its ruling", "write the ruling down"],
  ["Start the tool surface 1260", "read the ticket"], ["Send legal facts for 1263", "open the facts file"]
] | map({t: .[0], first: .[1], kind: "look", base: true, done: false})}' >"$data/ladders/headroom.json"
log_at 240
# nothing waits: two chats open, none blocked
chats '[{"pid": 1, "sessionId": "i1", "name": "this chat", "kind": "interactive", "status": "busy"}, {"pid": 2, "sessionId": "i2", "name": "another", "kind": "interactive", "status": "idle"}]'
start 150 46 '' dead
for _ in $(seq 60); do
  s=$(tm capture-pane -p -t s)
  case "$s" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"EVERYWHERE"*) break ;; esac
  nap 0.25
done
until_shows 'step 1 of 6' && until_shows 'Reread the Headless v1 map' && until_shows 'nothing is waiting on you' && until_shows '2 chats open' &&
  until_shows '  headroom · Reread the Headless v1 map' && shot 19-calm-nothing-waiting
calm 19
tm capture-pane -p -t s | grep -F '  headroom · Reread' | grep -q 'waiting' && { echo "FAIL the status line counts waiting with nothing waiting"; fail=1; }
tm kill-server
# one fresh item from the agent, beside three chats blocked for 132 days: the item counts, the old chats do not
jq -n '[{id: "merge", title: "Merge the card PR", why: "Green and reviewed. It waits for your word.", rec: "say merge", send: "merge"}]' >"$data/waiting.json"
chats "[{\"id\": \"a1\", \"sessionId\": \"s1\", \"name\": \"Live MDX Components\", \"kind\": \"background\", \"state\": \"blocked\", \"startedAt\": $old}, {\"id\": \"a2\", \"sessionId\": \"s2\", \"name\": \"TRL-6 | Work\", \"kind\": \"background\", \"state\": \"blocked\", \"startedAt\": $old}, {\"id\": \"a3\", \"sessionId\": \"s3\", \"name\": \"TRL-6 regarding npm run\", \"kind\": \"background\", \"state\": \"blocked\", \"startedAt\": $old}, {\"pid\": 1, \"sessionId\": \"i1\", \"name\": \"this chat\", \"kind\": \"interactive\", \"status\": \"busy\"}]"
start 150 46 '' dead
until_shows 'EVERYWHERE' 20
until_shows 'Merge the card PR' && until_shows '3 old chats, untouched for months' && until_shows '1 chat open' &&
  until_shows 'Reread the Headless v1 map · 1 waiting' && shot 20-calm-one-waiting
calm 20
tm capture-pane -p -t s | grep -qE 'Live MDX|TRL-6' && { echo "FAIL a stale chat is listed as waiting"; fail=1; }
# the same pane in a short, a medium and a tall terminal: the order and the headings hold, NOW and the bar stay
for size in "26 21-short" "40 22-medium" "64 23-tall"; do
  set -- $size
  tm resize-window -t s -x 150 -y "$1"; nap 3
  until_shows 'step 1 of 6' && until_shows 'Reread the Headless v1 map' && until_shows ' Start' && until_shows 'THIS PROJECT' && until_shows 'EVERYWHERE' &&
    until_shows 'WAITING ON YOU' && until_shows 'PARKED ─' && until_shows 'TODAY ─' && shot "$2"
done
tm capture-pane -p -t s | grep -qF 'since last pause' || { echo "FAIL the tall pane does not list Today's numbers"; fail=1; }
tm kill-server
# a narrow terminal: no pane is seated unasked, the quiet status line is there all the same
start 100 30 '' dead
for _ in $(seq 60); do
  s=$(tm capture-pane -p -t s)
  case "$s" in *"trust this folder"*) tm send-keys -t s Down Enter ;; *"headroom · "*) break ;; esac
  nap 0.25
done
until_shows 'headroom · Reread the Headless v1 map · 1 waiting · /headroom opens the pane' 20 && shot 24-status-line-narrow
calm 24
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
