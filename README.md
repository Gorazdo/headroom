# headroom

A Claude Code plugin that gives back working-memory headroom: a calm, read-only side pane that shows where the work stands, and an output style that reports in one fixed shape (verdict, progress, one small next action).

v1 is a restart. The pane has no keys, no buttons and no menus, and nothing in it sends a prompt or starts a session.

## The pane

One row with this chat's name in its colour (`/color`, read from the transcript; teal when unset), then four outlined blocks, broad to narrow, so NOW sits nearest the prompt:

| block | scope | from |
| --- | --- | --- |
| CHATS | everywhere | `claude agents --json`, grouped: this milestone, no milestone, other folders; each chat its name (and ticket when a cell is free) and its own ▰▱ bar on one shared column, or "no steps". Each row wears that chat's own /color (the last agent-color row of its transcript, read from the tail and then only what was added; plain when it has none); state is the mark and its tone: this chat ▸ bold, the chat waiting on you ◉ bold, working ●, idle ○ and blocked a week or more · in its colour dimmed (never counted as waiting); header: how many wait and tickets closed today |
| MILESTONE | this project | the chat's milestone (else its folder's); header: the map's #N, name, ▰▱ bar, closed/total ("tickets" when it fits), and for a `wayfinder:map` "next: #N" (the first open sub-issue nothing blocks and nobody claimed); sub-issues via `gh` every 5 min, cached, each row "#N title kind"; this chat's ticket marked ▸ |
| STEPS | this chat | header: a ▰▱ bar, done/total, "next: <first planned step>", and the ticket the steps belong to ("for #1262 …", a link, or "not tied to a ticket"); then `✓` done, `●` in work, `○` planned |
| NOW | this chat | whose turn it is, and what the agent noted with the `now` tool |

Each block takes a fixed share of the height (35 · 20 · 20 · 25 %) whatever it holds: too much is cut with "+N more" (a block with room for one row shows the row that matters: this chat's ticket, the next one, the current step), too little stays as air. Bars are ▰▱ always: one cell per step up to 10, scaled beyond. Links are OSC 8 on a single ↗ cell after an issue's "#N" (the terminal underlines every linked cell, so the number and title stay plain); no URL is drawn. Below 15 rows each block is one line. A window too narrow for the pane (Claude Code seats one unasked from 144 columns) shows one quiet status line instead; `/headroom` opens the pane.

## What it ships

- `hooks/register.tsx`: the pane, the status line, `/headroom`, and the `now` tool (`mcp__headroom__now`: `now`, `next`, `steps`, `milestone`, `ticket`; omitted fields keep their value). Notes go to `~/.claude/headroom/now/<session id>.json`, milestones to `milestones.json`, the `gh` cache to `cache/`.
- `scripts/headroom.sh` (bash + jq): on each prompt and each Stop, one line in `~/.claude/headroom/activity.jsonl` (read for "Claude finished N min ago" and to tell old chats). It says nothing to Claude and always exits 0. A file named `off` next to the log turns it off.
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
bash scripts/shots.sh   # real claude in tmux → shots/*.png: empty, ~22/40/60 rows with tickets, under the minimum, live /color + now tool, narrow status line
```

`shots.sh` uses a data dir in `shots/` and fixture chats; one part makes a single real `now` call on haiku. Needs tmux, gh, jq and `pnpm install`.

## License

MIT
