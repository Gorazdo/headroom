# headroom

A Claude Code plugin that gives back working-memory headroom. It remembers where you stopped, offers a cheap first step back in, and reports in one fixed shape: verdict, progress, one small next action.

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

## Install

```bash
claude plugin marketplace add gorazdo/claude-marketplace   # once
claude plugin install headroom@gorazdo-plugins
```

The hooks run as soon as the plugin is enabled. Switch the style on with `/output-style` (or `/config` → Output style) and pick `headroom`. Claude Code may list plugin styles under the plugin's namespace, as `headroom:headroom`.

Options:

- **Always on:** an output style in a plugin can set `force-for-plugin: true` in its frontmatter to apply itself whenever the plugin is enabled, overriding your `outputStyle` setting. headroom leaves it off, so you choose.
- **User-level copy:** if your Claude Code does not honour `keep-coding-instructions` for plugin styles, copy the file instead: `cp output-styles/headroom.md ~/.claude/output-styles/`. Note the flag only matters on the full system prompt (see the output styles docs).
- **Off switch for the hooks:** `touch ~/.claude/headroom/off`.
- **Requires** `jq` on your PATH. Without it the hooks do nothing.

## Test

```bash
bash scripts/test.sh
```

It pipes fake hook JSON into the script against a temp log (`HEADROOM_LOG`) with a fixed clock (`HEADROOM_NOW`), one check per tier.

## Later

A status line (progress bar, next action, time with you) is the next step. Plugins cannot set a status line, so it will be a script you point `statusLine` at in your own settings.

## License

MIT
