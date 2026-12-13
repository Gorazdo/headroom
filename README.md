# headroom

A Claude Code plugin that gives back working-memory headroom. It remembers where you stopped, offers a cheap first step back in, and reports in one fixed shape: verdict, progress, one small next action. Since 0.2 it has a side pane: one first step, one key, a progress bar and the plan, written by the agent and ticked by you.

## What it ships

- **Output style `headroom`** (`output-styles/headroom.md`): the steering canon ("external scaffolding over internal willpower", "suggest, don't decide"), the reporting contract (verdict line, at most 3 points, one `Next:` action, one question at a time with a recommendation), task breakdown rules (3–7 steps, 50% buffer, "done enough", note the stopping point), and when an artifact is worth its tokens. It sets `keep-coding-instructions: true`, so Claude Code's coding instructions stay.
- **Activity log hooks** (`hooks/hooks.json` → `scripts/headroom.sh`, bash + jq): on SessionStart, UserPromptSubmit and Stop it appends one JSON line to `~/.claude/headroom/activity.jsonl` (`ts`, `event`, `session_id`, `cwd`, `project`, the first 120 chars of the prompt or, on Stop, of Claude's last message). It never blocks and always exits 0.
- **Return tiers** in the same script. It measures the time since your last event in this project and anywhere, at zero token cost, and adds a short note for Claude only when a tier hits:

| away | what Claude is asked to do |
| --- | --- |
| under 20 min | nothing |
| 20 min – 3 h | one line on where you stopped + one tiny first action |
| 3 h – 2 days | a short resume card: last prompts here, where it stopped, one first action |
| over 2 days | a gentle re-entry: your 3 last threads across projects, pick one |
| just came from another project | one line: the other project is parked, safe |

## The side pane (0.2)

**Keys, in five lines.**
1. The pane is one column of rows; its actions stand one per row, the main one first, its key on the right.
2. `/headroom` opens it with the keys and the ring (`›`, accent ground) on the first row; opened by itself it leaves the keys at your prompt.
3. Inside: ↑ ↓ move the ring row by row, Enter does the row, `ctrl+g` does the first row from anywhere.
4. `Esc` hands the keys back to the prompt; `ctrl+x tab` takes you back into the pane.
5. The dim line under the actions always says which of these applies right now.

A pane beside the chat that costs zero tokens: it reads the activity log and the plan file every 2 seconds and never calls a model.

```
headroom · neurofolio
─────────────────────────────────────────
▶ open :10150 and press Save
Check saving
A look step: it changes nothing.

› Start                               ^G
  Skip to the next step
  Mark it done ✓
↑↓ move · Enter acts · Esc: to the prompt

██████████████░░░░░░░░░░░░░░░░░░░    3/7
to “enough”: 2 more

✓ Map the tickets                       ●
▶ Check saving                          ●
· Snapshots 320/768/1024                ○
● must today   ○ if energy

stopped at
“fix the save in writer”
```

The pane uses Claude Code theme keys only (`planMode` teal as its accent, `inactive`, `success`, `inverseText`), so it follows your theme, dark or light. The API has no way to read the chat accent colour itself. A part is drawn only when it has something to say (no empty bar, no blank plan rows), so nothing leaves a gap.

- **One key: `ctrl+g`** from the prompt or inside the pane (or Enter on the first row) does the main thing of whatever the pane shows: break the work into steps, accept the draft plan, confirm a proposed tick, or start the current step. A `look` step starts at once; a `do` step lands in the prompt as a draft and you press Enter. headroom takes `ctrl+g` from Claude Code’s "open in editor". (0.2.0 used `ctrl+x h`, but a chord never reaches a plugin’s key hook, so it did nothing.)
- **The plan is the agent's to write, yours to tick.** No plan: the key sends a ready prompt asking for 3–7 steps. The agent writes a draft to `<data dir>/ladders/<project>.json`; you accept with the key. When the agent thinks a step is done it sets `maybeDone`, and the pane asks "confirm ✓?": one key. Your own "Mark it done ✓" row stays. Schema: `types/index.d.ts` and the output style.
- **Coming back.** The gap is the time since this project's last prompt or reply in the activity log. Under 20 min nothing changes; 20 min to 3 h puts where you stopped on top; 3 h to 2 days opens with what is done and a "show what already works" look step; over 2 days offers three choices: check the plan, continue as is, not today.
- **Toasts** only answer what you did: `✓ 4/7`, "plan accepted". Nothing fires on a timer.
- **`/headroom`** opens the pane (it opens by itself in windows of 144 columns or more). `/headroom tour` replays the tour, `/headroom skip` ends it.
- **Status line.** Narrow windows do not seat the pane unasked, so headroom pins one plain line under the prompt, `headroom: ▶ 4/7 Check saving`. Nothing to set up: it is the plugin's own status entry, beside your `statusLine` if you have one.

### The tour

On first run (or `/headroom tour`) the pane runs a four-step tour on a practice project held in memory: the draft plan, a look step, a proposed tick, coming back after 3 h. `ctrl+g` moves on; nothing is sent to the model and nothing is written, except the first-run flag `<data dir>/toured` when it ends. `/headroom skip` (or the "Skip the tour" row) ends it. 0.2.0 sent the tour’s step to the agent as a real prompt, which named the session after it and seeded your real plan; that is gone.

## Install

```bash
claude plugin marketplace add gorazdo/claude-marketplace   # once
claude plugin install headroom@gorazdo-plugins
```

Update an installed copy: `claude plugin marketplace update gorazdo-plugins && claude plugin update headroom@gorazdo-plugins`, then restart Claude Code.

The hooks run as soon as the plugin is enabled. Switch the style on with `/output-style` (or `/config` → Output style) and pick `headroom`. Claude Code may list plugin styles under the plugin's namespace, as `headroom:headroom`.

Options:

- **Always on:** an output style in a plugin can set `force-for-plugin: true` in its frontmatter to apply itself whenever the plugin is enabled, overriding your `outputStyle` setting. headroom leaves it off, so you choose.
- **User-level copy:** if your Claude Code does not honour `keep-coding-instructions` for plugin styles, copy the file instead: `cp output-styles/headroom.md ~/.claude/output-styles/`. Note the flag only matters on the full system prompt (see the output styles docs).
- **Off switch for the hooks:** `touch ~/.claude/headroom/off`.
- **Data dir:** `HEADROOM_DIR` moves the pane's dir (default `~/.claude/headroom`), `HEADROOM_LOG` the activity log, for the pane and the hooks alike.
- **Requires** `jq` on your PATH. Without it the hooks do nothing.

## Test

```bash
bash scripts/test.sh
```

It pipes fake hook JSON into the script against a temp log (`HEADROOM_LOG`) with a fixed clock (`HEADROOM_NOW`), one check per tier. Then it runs `claude plugin test .`: the tour driven end to end on its simulated project (`tests/tour.test.tsx`), the skip key, and the four gap wordings. A broken tour turns it red.

### The visual loop

```bash
bash scripts/shots.sh
```

Drives a real `claude --plugin-dir .` in tmux (a private socket, `HEADROOM_DIR` in `shots/`, no model call), walks the tour with `ctrl+g` and every pane state (no plan, draft, step, confirm, enough, back after 3 h, long away), in a 110-column window, a 200-column one and the light theme, and writes PNGs to `shots/` (`*-pane.png` is the pane alone). Then it drives the pane by keys alone: `/headroom`, ↓, ↓, Enter, Esc, a frame after each (`*-07a` … `*-07e`). It fails if the first run does not show the tour, if the tour writes a plan, if a state never appears, if ↓ does not move the ring row by row, if Enter on "Mark it done ✓" does not tick the step, or if Esc does not hand the keys back. Needs tmux and `pnpm install` (playwright-core, Chromium from the Playwright cache).

## Later (v2)

The 70-column two-column layout, "still open" for other projects, a return band above the prompt, the "beside you" line, a day-weather switch, mirroring TodoWrite.

## License

MIT
