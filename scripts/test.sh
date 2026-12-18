#!/usr/bin/env bash
# Pipes fake hook JSON into headroom.sh against a temp log with old timestamps.
# One check per tier; prints PASS/FAIL lines, exits 1 on any failure.
set -u
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HEADROOM_LOG="$tmp/activity.jsonl" HEADROOM_NOW=2000000000
fail=0

# seed: a log whose newest event is $1 seconds old, in project $2 (older ones in "other")
seed() {
  : >"$HEADROOM_LOG"
  for row in "$(($1 + 9000)) s1 /w/other fix the flaky test" "$(($1 + 8000)) s2 /w/app write the card e2e" "$1 s3 $2 run the bench"; do
    set -- $row
    jq -nc --argjson t $((HEADROOM_NOW - $1)) --arg s "$2" --arg c "$3" --arg p "${*:4}" \
      '{ts: ($t | todate), event: "UserPromptSubmit", session_id: $s, cwd: $c, project: ($c | split("/") | last), prompt: $p}' >>"$HEADROOM_LOG"
    jq -nc --argjson t $((HEADROOM_NOW - $1 + 60)) --arg s "$2" --arg c "$3" \
      '{ts: ($t | todate), event: "Stop", session_id: $s, cwd: $c, project: ($c | split("/") | last), stop: "e2e written, not run"}' >>"$HEADROOM_LOG"
  done
}

# check <name> <age-of-newest-event> <its-cwd> <expected substring or "">
check() {
  seed "$2" "$3"
  out=$(printf '{"hook_event_name":"UserPromptSubmit","session_id":"s9","cwd":"/w/app","prompt":"hi"}' | bash "$here/headroom.sh")
  code=$?
  ok=1
  [ $code -eq 0 ] || ok=0
  if [ -z "$4" ]; then [ -z "$out" ] || ok=0
  else
    jq -e . >/dev/null <<<"$out" || ok=0
    jq -r '.hookSpecificOutput.additionalContext' <<<"$out" 2>/dev/null | grep -q "$4" || ok=0
  fi
  [ $ok -eq 1 ] && echo "PASS $1: $(jq -r '.hookSpecificOutput.additionalContext // "(silent)"' <<<"${out:-null}" | head -1)" || { echo "FAIL $1: $out"; fail=1; }
}

# ages are of the prompt; its Stop is 60 s later, so the gap is 60 s shorter
check "under 20m  -> silent" 600 /w/app ""
check "20m-3h     -> one line" 3060 /w/app "back after 50m"
check "3h-2d      -> resume card" 18060 /w/app "resume card"
check "over 2d    -> re-entry" 260000 /w/app "3 last threads"
check "switch     -> parked hint" 300 /w/other "you were just in other"

tail -1 "$HEADROOM_LOG" | jq -e '.ts and .event == "UserPromptSubmit" and .session_id == "s9" and .project == "app" and .prompt == "hi"' >/dev/null &&
  echo "PASS log line: $(tail -1 "$HEADROOM_LOG")" || { echo "FAIL log line"; fail=1; }
printf 'not json' | bash "$here/headroom.sh" && echo "PASS bad input -> exit 0, silent" || { echo "FAIL bad input"; fail=1; }
# the pane: onboarding ticked by real events, honest stats, the gap wordings (claude plugin test)
if command -v claude >/dev/null 2>&1; then
  claude plugin test "$here/.." | grep -E "^\((pass|fail)\)|^  (Expected|Received)" | sed "s/^(pass)/PASS/; s/^(fail)/FAIL/"
  [ "${PIPESTATUS[0]}" -eq 0 ] || fail=1
else
  echo "SKIP pane tests: claude not on PATH"
fi
exit $fail
