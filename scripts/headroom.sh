#!/usr/bin/env bash
# headroom: one hook for UserPromptSubmit and Stop. Appends one JSON line per event to the activity
# log, which the pane's TODAY counts. Says nothing to Claude. Bash + jq only, never blocks: exits 0.
#   HEADROOM_LOG  log path (default $HEADROOM_DIR/activity.jsonl, HEADROOM_DIR default ~/.claude/headroom)
#   HEADROOM_NOW  epoch seconds, for tests
# Off switch: create a file named "off" next to the log.

LOG="${HEADROOM_LOG:-${HEADROOM_DIR:-$HOME/.claude/headroom}/activity.jsonl}"
NOW="${HEADROOM_NOW:-$(date +%s)}"
command -v jq >/dev/null 2>&1 || exit 0
[ -e "${LOG%/*}/off" ] && exit 0
mkdir -p "${LOG%/*}" 2>/dev/null || exit 0
line=$(jq -c --argjson now "$NOW" '
  { ts: ($now | todate), event: .hook_event_name, session_id, cwd, project: ((.cwd // "") | split("/") | last) }
  | with_entries(select(.value != null))' 2>/dev/null) || exit 0
[ -n "$line" ] && printf '%s\n' "$line" >>"$LOG" 2>/dev/null
exit 0
