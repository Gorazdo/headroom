import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Plan, Step, View } from '../types'

// The side pane: one first step and one key, a progress bar, the plan, where you stopped.
// It reads the activity log the bash hooks write and the plan file the agent writes.
// Zero tokens: nothing here calls a model; prompts go out only on a press, never in the tour.

type $ = EngineInterface
const PANE = 'headroom'
// ctrl+g from the prompt. It is Claude Code's "open in editor"; headroom takes it, as the
// approved mockups do. A chord such as ctrl+x h never reaches a plugin's ui.key hook.
const KEY = 'ctrl+g'
const KEYCAP = '^G'
// Theme keys, so the pane follows the person's theme (dark, light, daltonized) by itself.
// planMode is the theme's teal: headroom's own accent, apart from Claude's orange chrome.
const ACCENT = 'planMode'
const MUTED = 'inactive'
const COLUMNS = 42 // the dock width the pane asks for
const LIST_ROWS = 7 // the plan list always takes 7 rows, so nothing below it jumps
const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const view = atom(
  { plugin: 'headroom', key: 'view' } as const,
  { dir: '', log: '', project: '', plan: null, gapMs: null, lastPrompt: null, cursor: 0, running: -1, isResumed: false, tour: null } as View,
  { shape: 'view-2' },
)

// which action row holds the pane's ring, as ui.focus last reported it
const focused = atom({ plugin: 'headroom', key: 'focused' } as const, null as string | null)
// the action rows in drawing order, for up/down; the render writes it
let rowKeys: string[] = []

// move the ring and record where it went (a ring the plugin moves is not always echoed to ui.focus)
const ringTo = ($: EngineInterface, key: string) =>
  $.ui.focus({ requestId: PANE, key }).then(
    () => update($, focused, () => key),
    () => {},
  )

const planPath = (v: View) => `${v.dir}/ladders/${v.project.replace(/[^\w.-]/g, '_')}.json`
const touredPath = (v: View) => `${v.dir}/toured`
const fmtGap = (ms: number) =>
  ms < H ? `${Math.floor(ms / MIN)} min` : ms < D ? `${Math.floor(ms / H)} h ${Math.floor((ms % H) / MIN)} min` : `${Math.floor(ms / D)} d ${Math.floor((ms % D) / H)} h`
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s)
const pad = (s: string, n: number) => clip(s, n).padEnd(n)
// words into exactly `rows` lines of `width`, the last one cut: a slot of fixed height
function wrap(text: string, width: number, rows: number): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > width) (out.push(line), (line = word))
    else line = line ? `${line} ${word}` : word
  }
  out.push(line)
  const kept = out.slice(0, rows)
  if (out.length > rows) kept[rows - 1] = clip(`${kept[rows - 1]} ${out.slice(rows).join(' ')}`, width)
  while (kept.length < rows) kept.push('')
  return kept
}

function fixCursor(plan: Plan | null, at: number): number {
  const steps = plan?.steps ?? []
  for (let k = 0; k < steps.length; k++) {
    const i = (Math.max(0, at) + k) % steps.length
    if (!steps[i]?.done) return i
  }
  return -1
}
const isEnough = (steps: Step[]) => steps.some(s => s.base) && steps.filter(s => s.base).every(s => s.done)

// One mode per pane state; the main key always does that mode's one thing.
type Mode = 'empty' | 'draft' | 'paused' | 'confirm' | 'long' | 'back' | 'step' | 'alldone'
function modeOf(v: View): Mode {
  const plan = v.plan
  if (!plan) return 'empty'
  if (plan.status === 'draft') return 'draft'
  if (plan.status === 'paused') return 'paused'
  if (plan.steps.some(s => s.maybeDone && !s.done)) return 'confirm'
  if (v.gapMs !== null && !v.isResumed && v.gapMs >= 2 * D) return 'long'
  if (v.gapMs !== null && !v.isResumed && v.gapMs >= 3 * H) return 'back'
  return v.cursor < 0 ? 'alldone' : 'step'
}

// ---- the tour: four fixed views in memory. Nothing is written, nothing is sent ----

const TOUR_PLAN: Plan = {
  title: 'practice: the Save button',
  status: 'draft',
  steps: [
    { t: 'Open the writer, press Save', first: 'open :3000/writer and press Save', kind: 'look', base: true },
    { t: 'Find where the save is lost', first: 'search writer.ts for onSave', kind: 'do', base: true },
    { t: 'Fix it and check by hand', first: 'add the missing await', kind: 'do', base: true },
    { t: 'Add a dark theme', first: 'list the colour tokens', kind: 'do' },
  ],
}
const TOUR_SAYS = [
  `The agent drafted a plan for a practice project. ${KEYCAP} accepts it. Nothing in the tour is real.`,
  `One step at a time. ${KEYCAP} starts it: a look step goes to the agent, a do step lands in your prompt.`,
  `The agent thinks step 1 is done, so it proposes a tick. Only you tick: ${KEYCAP} confirms.`,
  `Back after 3 hours: what is done, then one look step. ${KEYCAP} ends the tour.`,
]
function tourView(v: View, n: number): View {
  const accepted: Plan = { ...TOUR_PLAN, status: 'accepted' }
  const steps = accepted.steps
  const base = { ...v, project: 'practice', lastPrompt: 'make the Save button work', running: -1, isResumed: false, cursor: 0, gapMs: 4 * MIN }
  if (n === 0) return { ...base, plan: TOUR_PLAN }
  if (n === 1) return { ...base, plan: accepted }
  if (n === 2) return { ...base, plan: { ...accepted, steps: steps.map((s, k) => (k === 0 ? { ...s, maybeDone: true } : s)) } }
  return { ...base, cursor: 1, gapMs: 3 * H + 10 * MIN, plan: { ...accepted, steps: steps.map((s, k) => (k === 0 ? { ...s, done: true } : s)) } }
}
// what the pane shows: the tour's fixture while it runs, else the real project
const shown = (v: View) => (v.tour === null ? v : tourView(v, v.tour))

async function startTour($: $) {
  await update($, view, old => ({ ...old, tour: 0 }))
  $.ui.status(statusLine(await read($, view)))
  void $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS })
}

async function endTour($: $, say: string) {
  const v = await update($, view, old => ({ ...old, tour: null }))
  await $.fs.write(touredPath(v), `${new Date(await $.clock.now()).toISOString()}\n`).catch(() => {})
  await load($)
  $.ui.status(statusLine(await read($, view)))
  $.ui.toast(say)
}

// ---- real use ----

async function load($: $) {
  const v = await read($, view)
  if (!v.dir) return
  const now = await $.clock.now()
  let plan: Plan | null = null
  try {
    const parsed = JSON.parse(await $.fs.read(planPath(v)))
    if (parsed && Array.isArray(parsed.steps)) plan = { ...parsed, steps: parsed.steps.slice(0, LIST_ROWS) }
  } catch {}
  // ponytail: reads the last 256 KB of the log, a few weeks of work; enough for one project's last event
  const size = await $.fs.stat(v.log).then(s => s.size).catch(() => 0)
  const text = size ? await $.fs.read(v.log, { offset: Math.max(0, size - 262_144) }).catch(() => '') : ''
  const rows = text.split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line)
      // SessionStart is not activity: it would reset the gap the moment you come back
      return row && row.project === v.project && row.event !== 'SessionStart' ? [row] : []
    } catch {
      return []
    }
  })
  const last = rows.at(-1)
  // whole minutes: the poll redraws only when something on screen would change
  const gapMs = last ? Math.floor(Math.max(0, now - Date.parse(last.ts)) / MIN) * MIN : null
  const lastPrompt: string | null = rows.findLast(r => typeof r.prompt === 'string')?.prompt ?? null
  const cursor = fixCursor(plan, v.cursor)
  const isResumed = v.isResumed && gapMs !== null && gapMs >= 20 * MIN
  if (JSON.stringify([plan, gapMs, lastPrompt, cursor, isResumed]) === JSON.stringify([v.plan, v.gapMs, v.lastPrompt, v.cursor, v.isResumed])) return
  const next = await update($, view, old => ({ ...old, plan, gapMs, lastPrompt, cursor, isResumed }))
  $.ui.status(statusLine(next))
}

function statusLine(v: View): string {
  if (v.tour !== null) return `tour ${v.tour + 1}/4 · ${KEY}`
  const steps = v.plan?.steps ?? []
  const done = steps.filter(s => s.done).length
  const cur = steps[v.cursor]
  if (!v.plan) return `no plan · ${KEY}`
  if (v.plan.status === 'draft') return `draft plan · ${KEY} accepts`
  if (steps.some(s => s.maybeDone && !s.done)) return `confirm ✓? · ${KEY}`
  return cur ? `▶ ${v.cursor + 1}/${steps.length} ${cur.t}` : `✓ ${done}/${steps.length}`
}

async function writePlan($: $, v: View, plan: Plan) {
  await $.fs.write(planPath(v), JSON.stringify(plan, null, 2) + '\n')
  await load($)
}

const send = ($: $, text: string, consent: string) => $.prompt.submit({ text, consent, asUser: true })

function breakdownPrompt(v: View) {
  return (
    `headroom: break the work in ${v.project} into 3–7 steps and write them as a draft plan to ${planPath(v)}, as JSON: ` +
    `{"title": "...", "status": "draft", "steps": [{"t": "up to 30 chars, starts with a verb", "first": "one action under 2 minutes", ` +
    `"kind": "look" or "do", "base": true for the day's minimum, "done": false, "maybeDone": false}]}. ` +
    `A "look" step changes nothing: no edits, no push, no merge. ` +
    (v.lastPrompt ? `Base it on where I stopped: "${v.lastPrompt}". ` : '') +
    `Reply in one line once the file is written.`
  )
}

function startPrompt(v: View, i: number, step: Step) {
  return (
    `headroom: starting step ${i + 1}/${v.plan?.steps.length} "${step.t}". Don't recap. ` +
    `Do the first action yourself: ${step.first}. Show the result in at most 5 lines, then give me one next click. ` +
    `When the step looks done, set "maybeDone": true on it in ${planPath(v)}; never set "done".`
  )
}

const doneList = (v: View) => (v.plan?.steps ?? []).filter(s => s.done).map(s => s.t)

async function tick($: $, i: number) {
  const v = await read($, view)
  if (!v.plan?.steps[i]) return
  const steps = v.plan.steps.map((s, k) => (k === i ? { ...s, done: true, maybeDone: false } : s))
  await update($, view, old => ({ ...old, running: -1, cursor: i }))
  await writePlan($, v, { ...v.plan, steps })
  // "enough" is said once: on the tick that completes the minimum
  const said = !!steps[i]?.base && isEnough(steps)
  $.ui.toast(`✓ ${steps.filter(s => s.done).length}/${steps.length}${said ? ' · enough for today' : ''}`)
}

async function mainAction($: $, consent = `Pressed ${KEY} in headroom`) {
  const v = await read($, view)
  if (v.tour !== null) {
    if (v.tour >= 3) return endTour($, 'Tour done. This is your real project now.')
    const next = await update($, view, old => ({ ...old, tour: (old.tour ?? 0) + 1 }))
    $.ui.status(statusLine(next))
    return
  }
  const mode = modeOf(v)
  const plan = v.plan
  if (mode === 'empty' || mode === 'alldone' || !plan) await send($, breakdownPrompt(v), consent)
  else if (mode === 'draft') {
    await writePlan($, v, { ...plan, status: 'accepted' })
    $.ui.toast(`Plan accepted · 0/${plan.steps.length}`)
  } else if (mode === 'paused') await writePlan($, v, { ...plan, status: 'accepted' })
  else if (mode === 'confirm') await tick($, plan.steps.findIndex(s => s.maybeDone && !s.done))
  else if (mode === 'long')
    await send($, `headroom: back after ${fmtGap(v.gapMs ?? 0)}. Check whether the plan in ${planPath(v)} is still alive: compare each open step with the repo, changing nothing. At most 5 lines; propose plan edits only as one question.`, consent)
  else if (mode === 'back')
    await send($, `headroom: back after ${fmtGap(v.gapMs ?? 0)}. Don't recap. Show me what already works in ${v.project} (done: ${doneList(v).join(', ') || 'nothing yet'}), changing nothing, in at most 5 lines. End with one next click for me.`, consent)
  else {
    const step = plan.steps[v.cursor]
    if (!step) return
    const text = startPrompt(v, v.cursor, step)
    // a look step starts at once; a do step lands as a draft and you press Enter yourself
    if (step.kind === 'look') await send($, text, consent)
    else await $.prompt.fill({ text })
    await update($, view, old => ({ ...old, running: v.cursor }))
  }
}

// ---- wiring ----

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'headroom', description: 'Open the headroom pane · /headroom tour replays the tour', argumentHint: '[tour|skip]' })
    if (!e.isInteractive) return result
    const home = (await $.env.get('HOME')) ?? ''
    const dir = (await $.env.get('HEADROOM_DIR')) ?? `${home}/.claude/headroom`
    const log = (await $.env.get('HEADROOM_LOG')) ?? `${dir}/activity.jsonl`
    const project = e.cwd.split('/').filter(Boolean).at(-1) ?? 'home'
    // a reload runs this again with $.state kept: a tour under way stays where it is
    const v = await update($, view, old => ({ ...old, dir, log, project }))
    // ponytail: 2 s poll, the API has no file watch
    $.clock.every(2000, () => void load($))
    await load($)
    // the first-run flag is a file in the data dir, so HEADROOM_DIR gives a clean first run
    const isToured = await $.fs.stat(touredPath(v)).then(
      () => true,
      () => false,
    )
    if (v.tour === null && !isToured) await startTour($)
    else {
      $.ui.status(statusLine(await read($, view)))
      void $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS })
    }
    return result
  })

  on('command.run', { command: 'headroom' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'tour') {
      await startTour($)
      return { text: 'headroom: tour started' }
    }
    if (arg === 'skip') {
      await endTour($, 'Tour skipped. /headroom tour runs it again.')
      return { text: 'headroom: tour skipped' }
    }
    // asked for: the pane takes the keys, the ring on the first row, so Enter does it at once
    await $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS, focus: true })
    return { text: `headroom: pane open · ↑↓ move, Enter acts, Esc back to the prompt · ${KEY} from the prompt` }
  })

  // the main key, from the prompt and from inside the pane; answered at once (a key hook has 50 ms), the work runs after
  on('ui.key', { component: 'Prompt', key: 'g', ctrl: true }, $ => {
    void mainAction($).catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    return {}
  })
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'g', ctrl: true }, $ => {
    void mainAction($).catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    return {}
  })

  // the ring: remember which row holds it, so the row draws its own accent and › marker
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    await update($, focused, () => e.element ?? null)
    return result
  })

  // up/down walk the action rows (and only them): one column, one axis
  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if ((e.key !== 'up' && e.key !== 'down') || e.ctrl || e.meta || e.shift || !rowKeys.length) return next(e)
    const at = rowKeys.indexOf((await read($, focused)) ?? '')
    const to = rowKeys[Math.min(rowKeys.length - 1, Math.max(0, at < 0 ? 0 : at + (e.key === 'down' ? 1 : -1)))]
    if (to) void ringTo($, to)
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const real = await read($, view)
    const v = shown(real)
    const inTour = real.tour !== null
    const W = Math.max(24, (e.props.bodyColumns ?? COLUMNS) - 1)
    const mode = modeOf(v)
    const steps = v.plan?.steps ?? []
    const done = steps.filter(s => s.done).length
    const enough = isEnough(steps)
    const cur = steps[v.cursor]
    const asked = steps.findIndex(s => s.maybeDone && !s.done)
    const press = (label: string) => `Pressed ${label} in headroom`
    const blank = () => <Text> </Text>
    const noop = () => $.ui.toast(`In the tour only ${KEYCAP} moves on.`)

    // actions: one per row, primary first. Up/down walk them, Enter presses, ^G fires the first.
    // The row holding the ring gets a › marker and accent text, which the terminal's focus inverts
    // into an accent ground (a background of our own would be inverted to black). Secondaries are muted.
    const ring = e.props.isFocused ? await read($, focused) : null
    // once a row has acted the ring goes back to the first row, so a second Enter never repeats a tick
    // (after the press settles: the engine puts the ring back on the pressed row as the press ends)
    const act = async (onPress: () => unknown) => {
      await onPress()
      $.clock.after(50, () => void ringTo($, 'main'))
    }
    const drawn: string[] = []
    const row = (key: string, label: string, onPress: () => unknown, opts: { primary?: boolean; hint?: string } = {}) => {
      drawn.push(key)
      const isOn = ring === key
      const hint = opts.hint ?? ''
      const text = `${isOn ? '›' : ' '} ${pad(label, W - 4 - hint.length)} ${hint} `
      return (
        <Button key={key} plain label={label} autoFocus={opts.primary ? true : undefined} onPress={opts.primary ? onPress : () => act(onPress)}>
          <Text color={isOn || opts.primary ? ACCENT : MUTED} bold={isOn || opts.primary}>
            {text}
          </Text>
        </Button>
      )
    }
    const main = (label: string) => row('main', label, () => mainAction($, press(label)), { primary: true, hint: KEYCAP })
    const other = (key: string, label: string, onPress: () => unknown) => row(key, label, inTour ? noop : onPress)

    let title = ''
    let titleColor: string = ACCENT
    let detail = ''
    let hint = ''
    let buttons: ReturnType<typeof row>[] = []
    if (mode === 'empty') {
      title = 'No plan yet.'
      detail = 'The agent breaks the work into 3–7 steps.'
      buttons = [main('Break into steps')]
    } else if (mode === 'alldone') {
      title = `All ${steps.length} steps done ✓`
      titleColor = 'success'
      buttons = [main('Plan the next piece')]
    } else if (mode === 'draft') {
      title = `The agent proposes ${steps.length} steps`
      detail = 'Accept, or say what to change.'
      const drop = async () => {
        await $.fs.remove(planPath(v)).catch(() => {})
        await load($)
      }
      buttons = [main('Accept'), other('fix', 'Change it in chat', () => $.prompt.fill({ text: 'Fix the plan: ' })), other('drop', 'Drop the plan', drop)]
    } else if (mode === 'confirm') {
      title = `Step ${asked + 1} looks done`
      detail = steps[asked]?.t ?? ''
      hint = 'The agent proposes, you tick.'
      const notYet = () => v.plan && writePlan($, v, { ...v.plan, steps: steps.map((s, k) => (k === asked ? { ...s, maybeDone: false } : s)) })
      buttons = [main('Yes, done ✓'), other('notyet', 'Not yet', notYet)]
    } else if (mode === 'long') {
      title = 'Long time no see'
      detail = `Done ${done} of ${steps.length}. The plan may be stale.`
      buttons = [
        main('Check the plan'),
        other('resume', 'Continue as is', () => update($, view, old => ({ ...old, isResumed: true }))),
        other('pause', 'Not today', () => v.plan && writePlan($, v, { ...v.plan, status: 'paused' })),
      ]
    } else if (mode === 'paused') {
      title = 'Paused.'
      titleColor = MUTED
      detail = 'Nothing is waiting on you.'
      buttons = [main('Continue')]
    } else if (mode === 'back') {
      title = `Welcome back · ${fmtGap(v.gapMs ?? 0)}`
      detail = done ? `Done: ${doneList(v).join(', ')}` : 'Nothing done yet. That is fine.'
      hint = 'A look step: it changes nothing.'
      buttons = [main('Show what works'), other('straight', `Straight to step ${v.cursor + 1}`, () => update($, view, old => ({ ...old, isResumed: true })))]
    } else if (enough) {
      title = 'Enough for today ✓'
      titleColor = 'success'
      detail = `If you have energy: ${cur?.t ?? ''}`
      buttons = [main('Start'), other('stop', 'That’s it for today', () => v.plan && writePlan($, v, { ...v.plan, status: 'paused' }))]
    } else {
      title = `▶ ${cur?.first ?? ''}`
      detail = cur?.t ?? ''
      const isAway = v.gapMs !== null && v.gapMs >= 20 * MIN
      hint = isAway ? `Away ${fmtGap(v.gapMs ?? 0)}. Where you stopped is below.` : v.running === v.cursor ? 'Sent. Press again to resend.' : cur?.kind === 'look' ? 'A look step: it changes nothing.' : 'A do step: it lands in your prompt.'
      buttons = [
        main(v.running === v.cursor ? 'Again' : 'Start'),
        other('other', 'Skip to the next step', () => update($, view, old => ({ ...old, cursor: fixCursor(old.plan, old.cursor + 1) }))),
        other('tick', 'Mark it done ✓', () => tick($, v.cursor)),
      ]
    }

    // ---- progress, the plan, where you stopped: each drawn only when it has something to say ----
    const barW = Math.max(8, W - 8)
    const full = steps.length ? Math.round((done / steps.length) * barW) : 0
    const left = steps.filter(s => s.base && !s.done).length
    const hasBar = steps.length > 0 && mode !== 'draft'
    const caption = !hasBar ? '' : enough ? 'the day’s minimum is done' : left ? `to “enough”: ${left} more` : ''
    if (inTour) buttons.push(row('skip', 'Skip the tour', () => endTour($, 'Tour skipped. /headroom tour runs it again.')))

    // marks ✓ ▶ · (draft: numbers), ● must today / ○ if energy
    const list = steps.map((s, i) => {
      const isCur = mode !== 'draft' && i === v.cursor
      const mark = mode === 'draft' ? `${i + 1}` : s.done ? '✓' : isCur ? '▶' : '·'
      return (
        <Text color={isCur ? ACCENT : undefined} dimColor={!!s.done}>
          {pad(`${mark} ${s.t}${i === v.running ? ' · sent' : ''}`, W - 3)}
          <Text color={s.base ? (isCur ? ACCENT : undefined) : MUTED}>{`  ${s.base ? '●' : '○'}`}</Text>
        </Text>
      )
    })
    rowKeys = drawn
    // the row holding the ring went away (its press changed the mode): put the ring on the first row
    if (e.props.isFocused && drawn.length && !drawn.includes(ring ?? '')) void ringTo($, drawn[0] ?? 'main')
    // how to drive it by keys, under the rows it drives; one row either way
    const keys = e.props.isFocused ? '↑↓ move · Enter acts · Esc: to the prompt' : `ctrl+x tab: into the pane · ${KEYCAP}: row 1`

    return (
      <Box flexDirection="column">
        <Text>
          <Text color={ACCENT} bold>
            headroom
          </Text>
          <Text dimColor>{` · ${clip(v.project, W - 22)}`}</Text>
          {inTour ? <Text color={ACCENT}>{`  · tour ${(real.tour ?? 0) + 1}/4`}</Text> : null}
        </Text>
        <Text color={MUTED}>{'─'.repeat(W)}</Text>
        {inTour
          ? wrap(TOUR_SAYS[real.tour ?? 0] ?? '', W - 2, 3).map(t => (
              <Text>
                <Text color={ACCENT}>▍</Text> {t || ' '}
              </Text>
            ))
          : null}
        {inTour ? blank() : null}
        <Text color={titleColor} bold>
          {clip(title, W) || ' '}
        </Text>
        {detail ? <Text>{clip(detail, W)}</Text> : null}
        {hint ? <Text dimColor>{clip(hint, W)}</Text> : null}
        {blank()}
        {buttons}
        <Text dimColor>{clip(keys, W)}</Text>
        {blank()}
        {hasBar ? (
          <Text>
            <Text color={enough ? 'success' : ACCENT}>{'█'.repeat(full)}</Text>
            <Text color={MUTED}>{'░'.repeat(barW - full)}</Text>
            {`${done}/${steps.length}`.padStart(8)}
          </Text>
        ) : null}
        {caption ? <Text dimColor>{caption}</Text> : null}
        {hasBar ? blank() : null}
        {list}
        {steps.length ? <Text dimColor>● must today   ○ if energy</Text> : null}
        {steps.length ? blank() : null}
        {v.lastPrompt ? <Text dimColor>stopped at</Text> : null}
        {v.lastPrompt ? <Text>{`“${clip(v.lastPrompt, W - 2)}”`}</Text> : null}
      </Box>
    )
  })
}
