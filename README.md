# headroom

A Claude Code plugin that gives back working-memory headroom. It remembers where you stopped, offers a cheap first step back in, and reports in one fixed shape: verdict, progress, one small next action. It has a side pane: one first step, one key, a progress bar and the plan, written by the agent and ticked by you. Since 0.3 the onboarding is headroom's own plan, ticked by real events, and a Headroom chat in the ← list knows where the other chats stand. Since 0.4 the pane lists what waits on you, each with a recommended answer you accept with two Enters, opens on the agent's handoff note when you come back, and parks a stray thought with one key.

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

## The side pane (0.4)

**How it works, in four parts:** hooks → log → pane → Headroom chat.
1. **Hooks** write one line per prompt, stop and session start to `~/.claude/headroom/activity.jsonl`. No model call.
2. **The log** sits beside the plans, `ladders/<project>.json`, one per project. headroom's own onboarding is one more plan there, `ladders/_onboarding.json`.
3. **The pane** reads both every 2 seconds and draws a fixed frame, 42 columns by 38 rows. It never calls a model; a prompt leaves only when you press.
4. **The Headroom chat** is a background session with the plugin's `headroom:lead` agent. It reads the same files and `claude agents --json`, only when you write to it.

```
╭────────────────────────────────────────╮
│ headroom              the Save button  │
│ ████████████████░░░░░░░░░░░░░  3 of 7  │
│                                        │
│ NOW ─────────────────────────────────  │
│ ▶ open :10150 and press Save           │
│ Check saving                           │
│ A look step: it changes nothing.       │
│  Start                             ^G  │
│  Mark it done ✓                        │
│  Park a thought                    ^P  │
│                                        │
│ WAITING ON YOU · 3 ──────────────────  │
│ › ◆ e2e + headless: 6 questions        │
│   ◆ Which of the five features stay?   │
│   ◆ e2e fixer is blocked               │
│   ↳ take all recommended               │
│                                        │
│ PLAN ──────────────────── 3 of 7 done  │
│ ✓ Map the tickets                look  │
│ ✓ Sketch the storage             look  │
│ ✓ Hook on session start            do  │
│ ● Check saving                   look  │
│ ○ Test the empty store             do  │
│ ○ Dark theme                       do  │
│ ○ Shots 320/768/1024             look  │
│ PARKED · 3 ──────────────────────────  │
│  · drift nudge, ruled not now          │
│  · day weather line                    │
│  · pause days                          │
│ ✓ parked · 3 kept · step unchanged     │
│ ─────────────────────────────────────  │
│  ● My plan 3/7                         │
│  ○ Today                               │
│  ○ Headroom chat                       │
│  ○ Onboarding 7/7 ✓                    │
│ ↑↓ move · ↵ act · esc prompt   ^P park │
╰────────────────────────────────────────╯
```

The frame never moves: a round border in the theme's accent, a header, the bar, then titled sections in fixed slots: NOW (a 3-line message and 3 action rows), WAITING ON YOU (3 rows and the recommendation of the row under the ring), the list (PLAN, ONBOARDING, COUNTED on Today, CHATS NOW on the chat screen), PARKED (3 rows), one feedback line, a 4-row menu and the keys line. A card (a waiting item, the return card) takes the body's slots and nothing else moves. Marks: ✓ done, ● current, ○ to do, ◆ waiting on you. What a press did shows in the one feedback line, not in a toast.

**Keys.** One column of rows, the waiting items among them. `/headroom` gives the pane the keys with the ring (`›`, accent ground) on the first row; ↑ ↓ move it row by row, through the actions and then the menu; Enter does the row; `ctrl+g` does the first row from the prompt or the pane; `Esc` hands the keys back; `ctrl+x tab` goes back in. The dim last line says which applies now.

**Onboarding is a real plan.** No practice project. On first start the pane writes `ladders/_onboarding.json` with steps 1–2 ticked (found on the marketplace, installed: the marketplace and the install time come from `~/.claude/plugins/installed_plugins.json`), and step 3, "Get to know headroom", is current: four short screens, hooks → log → pane → chat. The rest tick on real events, never on a button:

| step | ticks when |
| --- | --- |
| Make your first plan | a plan file appears in `ladders/` |
| Finish one step | a step of any plan is ticked |
| Come back after a break | a prompt comes after 15 min with no prompts |
| Meet the Headroom chat | `claude agents --json` lists the Headroom chat |

"Skip onboarding" ticks them all. It stays one row in the menu.

**Waiting on you.** Things blocked on you, each with a recommended answer. Two sources: `waiting.json` in the data dir, which the agent writes (the output style says when: a decision page it published, a PR waiting for the word "merge", an install step, a question it cannot go on without; and when to take an item out), and the background chats `claude agents --json` reports as `blocked`, read every 30 s. The idle Headroom chat is never counted. Enter on an item opens its card: what it is and the recommended answer. A second Enter accepts: the item's `send` text goes out as your prompt (`$.prompt.submit`) and the item leaves the file; for a blocked chat the prompt asks the agent to read that chat (`claude logs <id>`) and say in one line what it needs. Esc or "Not now" closes the card and sends nothing.

```json
[ { "id": "merge-card-pr", "title": "Merge the card creation PR", "why": "Green and reviewed; waits for the word merge.", "rec": "say merge", "send": "merge" } ]
```

**The handoff note and the return card.** Before it stops, the agent calls the plugin's `handoff` tool (`leftOff`, `next`), which writes `handoff/<project>.json`. Back after 3 h or more, the pane opens on a card: YOU LEFT OFF (the note, and how old it is), NEXT TIME, then "Everything waiting on you" and "See the plan". Without a note it says "No handoff note was written." and shows the plan's last step and its next first action instead, never invented text.

**Park it.** `ctrl+p` (from the prompt or the pane) takes what is typed in the prompt box and adds it to `parked.json`, newest first, then empties the box. No prompt is sent and no model is called; the feedback line says `✓ parked · n kept · step unchanged`. With an empty box it fills `/headroom park ` for you. `/headroom park <thought>` does the same from anywhere, even mid-turn. The plan's "Park a thought" row does what ctrl+p does. (The ruling asked for `ctrl+x p`: no `ctrl+x <letter>` chord reaches a plugin's key hook in Claude Code 2.1.352, and `ctrl+p` is bound to nothing at the prompt there.)

**My plan.** The agent writes the plan, you tick it. No plan: the first row sends a ready prompt for 3–7 steps as a draft; you accept with one key. A `look` step starts at once, a `do` step lands in the prompt as a draft. The agent proposes a tick with `maybeDone`; the pane asks "confirm ✓?". "Mark it done ✓" writes `doneAt`; "Park a thought" parks the prompt draft (above); a step an older version parked stays skipped (‖). Coming back: 20 min to 3 h shows where you stopped, 3 h or more the return card.

**Today.** Only what is measured, counted from the log on this Mac. `≈` marks the one estimate (active time: the gaps under 5 min between today's events); `—` marks what has no data yet.

| row | from |
| --- | --- |
| prompts today, chats · projects today | the log |
| active | ≈, the log |
| since last pause | the time since the last 15-min gap between prompts, or "on a pause" |
| chats waiting on you | `claude agents --json`, background chats that are `blocked` |
| steps this week · parked | `doneAt` in the plans (`—` until a step was ticked from the pane); the parked thoughts in `parked.json` |
| this week | prompts a day, the last 7 days |

**The Headroom chat.** The menu row starts it: `claude --bg -n Headroom --agent headroom:lead` in the data dir (plus `--plugin-dir` when the plugin is not installed). It appears in the ← list (Claude Code's agent view, the same list `claude agents` draws) as an idle session. It never messages anyone and never polls: it reads `activity.jsonl`, the plans and `claude agents --json` only when you write to it, and changes nothing. Its role is `agents/lead.md`. The row then offers to copy `claude attach Headroom` and to stop it. The launcher prints "no agent named headroom:lead"; the session does run as `@headroom:lead`.

**Status line and toasts.** Narrow windows do not seat the pane unasked, so headroom pins one line under the prompt (`headroom: onboarding 2/7 · ctrl+g`, then `▶ 4/7 Check saving`). The status line also counts `◆ n waiting on you` and parked thoughts. What a press did, and an onboarding tick, show in the pane's feedback line.

The pane uses theme keys only (`planMode` teal as its accent, `inactive`, `success`, `warning`), so it follows your theme.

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
- **Data dir:** `HEADROOM_DIR` moves the pane's dir (default `~/.claude/headroom`), `HEADROOM_LOG` the activity log, for the pane and the hooks alike. `HEADROOM_INSTALLED` points the pane at another install record (tests).
- **Requires** `jq` on your PATH. Without it the hooks do nothing.

## Test

```bash
bash scripts/test.sh
```

It pipes fake hook JSON into the script against a temp log (`HEADROOM_LOG`) with a fixed clock (`HEADROOM_NOW`), one check per tier. Then it runs `claude plugin test .` (`tests/pane.test.tsx`): the first frame is the onboarding plan with steps 1–2 ticked, the install record names the marketplace, each real event ticks its step, the Headroom chat starts as a background session with the lead agent, Today shows `—` before there is data and `≈` on the estimate, the four gap wordings, the waiting section (file items and a blocked chat, never the idle Headroom chat; Enter opens the card, the second Enter sends the recommended answer and takes the item out), park it (the draft parked and the box emptied, `/headroom park`, no prompt, the plan unchanged), and the return card (the handoff tool's note, and the honest fallback without one). Esc and `ctrl+p` are keys a test cannot raise; the visual loop presses them.

### The visual loop

```bash
bash scripts/shots.sh
```

Drives a real `claude --plugin-dir .` in tmux with real keys (a private socket, `HEADROOM_DIR` in `shots/`, the install record a fixture, no model call) and writes PNGs to `shots/` (`*-pane.png` is the pane alone): the first frame, "how it works" by Enter, onboarding ticked by real events (a plan file written, a step ticked by ↓ ↓ Enter, a prompt after a 15-min pause, the Headroom chat started), Today, the Headroom chat row, the ← list with the Headroom session (`claude agents` in a window of its own: ← in the test session would move it to the background, where it loses `HEADROOM_DIR`), back after 3 h (the return card without a note), a normal plan, then 0.4 with the model unreachable (`ANTHROPIC_BASE_URL` pointed at a closed port, so an accepted answer costs nothing): the waiting section, a card opened by Enter and closed by Esc, one accepted by a second Enter, a draft parked by `ctrl+p` and by `/headroom park`, the return card with a handoff note; and the first frame in the light theme. The pane's `claude agents --json` goes through a wrapper in `shots/.bin` that keeps only this run's sessions plus one fixture chat blocked on you, so none of your real sessions shows in a shot. It fails if the first frame lacks the onboarding plan or its marketplace wording, if an event does not tick its step, if the ← list lacks the Headroom chat, or if ↓ / Enter / Esc do not walk the pane. The Headroom chat it starts is stopped and removed by its id. Needs tmux, jq and `pnpm install` (playwright-core, Chromium from the Playwright cache).

## Later (v2)

The 70-column two-column layout, "still open" for other projects, a return band above the prompt, the "beside you" line, a day-weather switch, mirroring TodoWrite.

## License

MIT
