# headroom

A Claude Code plugin that gives back working-memory headroom: a calm, read-only side pane that shows where the work stands, and an output style that reports in one fixed shape (verdict, progress, one small next action).

v1 is a restart. The pane has no keys, no buttons and no menus, and nothing in it sends a prompt or starts a session.

## The pane

One row with this chat's name in its colour (`/color`, read from the transcript; teal when unset), then five outlined blocks, always in this order:

| block | scope | from |
| --- | --- | --- |
| NOW | this chat | whose turn it is, and what the agent noted with the `now` tool |
| STEPS | this chat | the step list from the same tool: a ▰▱ bar (done dim, in work bright), then `✓` done, `●` in work, `○` planned |
| MILESTONE | this project | the map issue set once per folder; its sub-issues via `gh`, every 5 min, cached; a ▰▱ bar of closed tickets |
| CHATS | everywhere | `claude agents --json`; chats blocked for a week or more are dim and never counted as waiting |
| TODAY | everywhere | the activity log: since the last pause (15 min without prompts), prompts today, Claude turns finished, chats touched |

Each block takes a fixed share of the height (30 · 20 · 15 · 20 · 15 %) whatever it holds: too much is cut with "+N more", too little stays as air. Below 21 rows each block is one line. A window too narrow for the pane (Claude Code seats one unasked from 144 columns) shows one quiet status line instead; `/headroom` opens the pane.

## What it ships

- `hooks/register.tsx`: the pane, the status line, `/headroom`, and the `now` tool (`mcp__headroom__now`: `now`, `next`, `steps`, `milestone`; omitted fields keep their value). Notes go to `~/.claude/headroom/now/<session id>.json`, milestones to `milestones.json`, the `gh` cache to `cache/`.
- `scripts/headroom.sh` (bash + jq): on each prompt and each Stop, one line in `~/.claude/headroom/activity.jsonl`. It says nothing to Claude and always exits 0. A file named `off` next to the log turns it off.
- `output-styles/headroom.md`: the reporting contract, and when to call `now`.

## Install

```sh
claude plugin marketplace add gorazdo/claude-marketplace   # once
claude plugin install headroom@gorazdo-plugins
```

Update: `claude plugin marketplace update gorazdo-plugins && claude plugin update headroom@gorazdo-plugins`, then restart Claude Code. `HEADROOM_DIR` moves the data dir.

## Test

```sh
bash scripts/test.sh    # the hook, then claude plugin test . (tests/pane.test.tsx)
bash scripts/shots.sh   # real claude in tmux → shots/*.png: empty, ~20/40/60 rows, under the minimum, live /color + now tool, narrow status line
```

`shots.sh` uses a data dir in `shots/` and fixture chats; one part makes a single real `now` call on haiku. Needs tmux, gh, jq and `pnpm install`.

## License

MIT
