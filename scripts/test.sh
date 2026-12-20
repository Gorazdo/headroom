#!/usr/bin/env bash
# The hook writes one log line per event and nothing else; then the pane's tests (claude plugin test).
# Prints PASS/FAIL lines, exits 1 on any failure.
set -u
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HEADROOM_LOG="$tmp/activity.jsonl" HEADROOM_NOW=2000000000
fail=0

out=$(printf '{"hook_event_name":"UserPromptSubmit","session_id":"s9","cwd":"/w/app","prompt":"hi"}' | bash "$here/headroom.sh")
[ -z "$out" ] && echo "PASS the hook says nothing to Claude" || { echo "FAIL the hook printed: $out"; fail=1; }
tail -1 "$HEADROOM_LOG" | jq -e '.ts and .event == "UserPromptSubmit" and .session_id == "s9" and .project == "app" and (has("prompt") | not)' >/dev/null &&
  echo "PASS log line: $(tail -1 "$HEADROOM_LOG")" || { echo "FAIL log line"; fail=1; }
printf '{"hook_event_name":"Stop","session_id":"s9","cwd":"/w/app"}' | bash "$here/headroom.sh"
[ "$(wc -l <"$HEADROOM_LOG" | tr -d ' ')" = 2 ] && echo "PASS Stop logged" || { echo "FAIL Stop not logged"; fail=1; }
printf 'not json' | bash "$here/headroom.sh" && echo "PASS bad input -> exit 0, silent" || { echo "FAIL bad input"; fail=1; }
touch "$tmp/off"
printf '{"hook_event_name":"Stop","session_id":"s9","cwd":"/w/app"}' | bash "$here/headroom.sh"
[ "$(wc -l <"$HEADROOM_LOG" | tr -d ' ')" = 2 ] && echo "PASS off switch" || { echo "FAIL off switch"; fail=1; }
if command -v claude >/dev/null 2>&1; then
  claude plugin test "$here/.." | grep -E "^\((pass|fail)\)|^  (Expected|Received)" | sed "s/^(pass)/PASS/; s/^(fail)/FAIL/"
  [ "${PIPESTATUS[0]}" -eq 0 ] || fail=1
else
  echo "SKIP pane tests: claude not on PATH"
fi
exit $fail
