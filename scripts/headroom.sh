#!/usr/bin/env bash
# headroom: one hook for SessionStart, UserPromptSubmit and Stop.
# Appends one JSON line per event to the activity log. On SessionStart and
# UserPromptSubmit it also measures the gap since the last event (here and
# anywhere) and adds a short note for Claude only when a return tier hits.
# Bash + jq only. Silent, fast, never blocks: every path exits 0.
#   HEADROOM_LOG  log path (default $HEADROOM_DIR/activity.jsonl, HEADROOM_DIR default ~/.claude/headroom)
#   HEADROOM_NOW  epoch seconds, for tests
# Off switch: create a file named "off" next to the log.

LOG="${HEADROOM_LOG:-${HEADROOM_DIR:-$HOME/.claude/headroom}/activity.jsonl}"
NOW="${HEADROOM_NOW:-$(date +%s)}"
command -v jq >/dev/null 2>&1 || exit 0
[ -e "${LOG%/*}/off" ] && exit 0
mkdir -p "${LOG%/*}" 2>/dev/null || exit 0
input=$(cat)

# one log line: ts, event, session_id, cwd, project, first 120 chars of the
# prompt (UserPromptSubmit) or of Claude's last message (Stop = where it stopped)
line=$(jq -c --argjson now "$NOW" '
  def clip: if type == "string" then gsub("\\s+"; " ") | .[0:120] else null end;
  { ts: ($now | todate), event: .hook_event_name, session_id, cwd,
    project: ((.cwd // "") | split("/") | last),
    prompt: (.prompt | clip), stop: (.last_assistant_message | clip) }
  | with_entries(select(.value != null))' <<<"$input" 2>/dev/null) || exit 0
[ -n "$line" ] || exit 0

out=""
case "$line" in
*'"event":"SessionStart"'* | *'"event":"UserPromptSubmit"'*)
  # ponytail: reads the last 2000 lines only; enough for a week of work, rotate the log if it ever matters
  [ -s "$LOG" ] && out=$(tail -n 2000 "$LOG" | jq -nRc --argjson cur "$line" --argjson now "$NOW" '
    def age: $now - (.ts | fromdate);
    def fmt: if . < 3600 then "\(. / 60 | floor)m" elif . < 172800 then "\(. / 3600 | floor)h" else "\(. / 86400 | floor)d" end;
    def quoted($label): if . then "\n  \($label): \"\(.)\"" else "" end;
    def laststop: map(select(.stop)) | last | .stop | quoted("stopped at");
    [inputs | fromjson? | objects | select(.ts)] as $log
    | select($log | length > 0)
    | $log[-1] as $prev
    | ($prev | age) as $any
    | ($log | map(select(.cwd == $cur.cwd))) as $here
    | (if ($here | length) > 0 then ($here[-1] | age) else null end) as $gap
    | [ if $any < 172800 and $prev.cwd != $cur.cwd and ($prev.project // "") != "" then
          "headroom: you were just in \($prev.project) (\($any | fmt) ago). Say in one line that it is parked, safe."
        else empty end,
        if $any >= 172800 then
          "headroom: back after \($any | fmt) away. Gentle re-entry: no backlog, no day counts, nothing overdue. Show these 3 last threads, recommend one, let them pick:"
          + ( reduce ($log | reverse | .[] | select(.prompt)) as $e ([];
                if length < 3 and (any(.[]; .session_id == $e.session_id) | not) then . + [$e] else . end)
              | map("\n- \(.project), \(age | fmt) ago: \"\(.prompt)\"") | join("") )
        elif $gap == null then empty
        elif $gap >= 10800 then
          "headroom: back in \($cur.project) after \($gap | fmt). Open with a short resume card: where they stopped, then ONE first action under 2 minutes, recommendation picked. Last prompts here:"
          + ($here | map(select(.prompt)) | .[-3:] | map("\n- \(age | fmt) ago: \"\(.prompt)\"") | join(""))
          + ($here | laststop)
        elif $gap >= 1200 then
          "headroom: back after \($gap | fmt). Offer a one-line where-you-stopped plus one tiny first action."
          + ($here | map(select(.prompt)) | last | .prompt | quoted("last prompt"))
          + ($here | laststop)
        else empty end ]
    | select(length > 0)
    | {hookSpecificOutput: {hookEventName: $cur.event, additionalContext: join("\n")}}' 2>/dev/null)
  ;;
esac

printf '%s\n' "$line" >>"$LOG" 2>/dev/null
[ -n "$out" ] && printf '%s\n' "$out"
exit 0
