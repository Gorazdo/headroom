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

A pane beside the chat, one column, that costs zero tokens: it reads the activity log and the plan file every 2 seconds and never calls a model.

```
headroom · neurofolio
▶ Open :10150 and press Save
[Start (draft)  ⌃X H] [Another step] [✓ Done]
████████████░░░░░░░░░░░░░░░░ 3/7
to “enough”: 2 more
✓ Map the tickets            ●
▶ Check saving               ●
· Snapshots 320/768/1024     ○
stopped at “fix the save in writer”
```

- **One key: `ctrl+x h`** (from the prompt; `h` while the pane has focus) does the main thing of whatever the pane shows: break the work into steps, accept the draft plan, confirm a proposed tick, or start the current step. A `look` step starts at once; a `do` step lands in the prompt as a draft and you press Enter. (`ctrl+g` was the first pick, but Claude Code binds it to "open in editor".)
- **The plan is the agent's to write, yours to tick.** No plan: the key sends a ready prompt asking for 3–7 steps. The agent writes a draft to `~/.claude/headroom/ladders/<project>.json`; you accept with the key. When the agent thinks a step is done it sets `maybeDone`, and the pane asks "confirm ✓?": one key. Your own ✓ button stays. Schema: `types/index.d.ts` and the output style.
- **Coming back.** The gap is the time since this project's last prompt or reply in the activity log. Under 20 min nothing changes; 20 min to 3 h puts where you stopped on top; 3 h to 2 days opens with what is done and a "show what already works" look step; over 2 days offers three choices: check the plan, continue as is, not today.
- **Toasts** only answer what you did: `✓ 4/7`, "plan accepted". Nothing fires on a timer.
- **`/headroom`** opens the pane (it opens by itself in windows of 144 columns or more). `/headroom tour` replays the tour, `/headroom skip` ends it.
- **Status line.** Narrow windows do not seat the pane unasked, so headroom pins one plain line under the prompt, `▶ 4/7 Check saving`. Nothing to set up: it is the plugin's own status entry, beside your `statusLine` if you have one.

### The tour

On first run (or `/headroom tour`) the pane runs a four-step tour on a practice project: a fake activity log and plan in `~/.claude/headroom-tour/`, never your real `~/.claude/headroom/`. You accept the plan, press the key on a look step (the agent replies one line), confirm a tick the tour proposes, and see the "back after 3 h" state. One toast per step; under two minutes; `s` in the pane or `/headroom skip` skips it. It is the same code as real use with only the data dir swapped, and the same fixture is the plugin test.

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

## Later (v2)

The 70-column two-column layout, "still open" for other projects, a return band above the prompt, the "beside you" line, a day-weather switch, mirroring TodoWrite.

## License

MIT
