import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Plan, Step, View, Where } from '../types'

// The side pane: one first step and one key, a progress bar, the plan, where you stopped.
// It reads the activity log the bash hooks write and the plan file the agent writes.
// Zero tokens: nothing here calls a model; prompts go out only on a press.

type $ = EngineInterface
const PANE = 'headroom'
const KEY = 'ctrl+x h' // ctrl+g is Claude Code's "open in editor"; ctrl+x h is unbound
const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const NOWHERE: Where = { dir: '', log: '', project: '' }
const view = atom(
  { plugin: 'headroom', key: 'view' } as const,
  { ...NOWHERE, real: NOWHERE, plan: null, gapMs: null, lastPrompt: null, cursor: 0, running: -1, isResumed: false, tour: null },
  { shape: 'view-1' },
)

const planPath = (v: Where) => `${v.dir}/ladders/${v.project.replace(/[^\w.-]/g, '_')}.json`
const fmtGap = (ms: number) =>
  ms < H ? `${Math.floor(ms / MIN)} min` : ms < D ? `${Math.floor(ms / H)} h ${Math.floor((ms % H) / MIN)} min` : `${Math.floor(ms / D)} d ${Math.floor((ms % D) / H)} h`
const bar = (done: number, total: number, width: number) => {
  const full = total ? Math.round((done / total) * width) : 0
  return '█'.repeat(full) + '░'.repeat(width - full)
}
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s)

function fixCursor(plan: Plan | null, at: number): number {
  const steps = plan?.steps ?? []
  for (let k = 0; k < steps.length; k++) {
    const i = (Math.max(0, at) + k) % steps.length
    if (!steps[i]?.done) return i
  }
  return -1
}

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

async function load($: $) {
  const v = await read($, view)
  if (!v.dir) return
  const now = await $.clock.now()
  let plan: Plan | null = null
  try {
    const parsed = JSON.parse(await $.fs.read(planPath(v)))
    if (parsed && Array.isArray(parsed.steps)) plan = { ...parsed, steps: parsed.steps.slice(0, 7) }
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
  const gapMs = last ? Math.max(0, now - Date.parse(last.ts)) : null
  const lastPrompt = rows.findLast(r => typeof r.prompt === 'string')?.prompt ?? null
  const next = await update($, view, old => ({
    ...old,
    plan,
    gapMs,
    lastPrompt,
    cursor: fixCursor(plan, old.cursor),
    isResumed: old.isResumed && gapMs !== null && gapMs >= 20 * MIN,
  }))
  $.ui.status(statusLine(next))
}

function statusLine(v: View): string {
  if (v.tour !== null) return `headroom tour ${v.tour + 1}/4 · ${KEY}`
  const steps = v.plan?.steps ?? []
  const done = steps.filter(s => s.done).length
  const cur = steps[v.cursor]
  if (!v.plan) return `headroom · no plan · ${KEY}`
  if (v.plan.status === 'draft') return `headroom · plan draft · ${KEY} accepts`
  if (steps.some(s => s.maybeDone && !s.done)) return `headroom · confirm ✓? · ${KEY}`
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
  const base = steps.filter(s => s.base)
  const isEnough = !!steps[i]?.base && base.every(s => s.done) // said once: on the tick that completes the minimum
  $.ui.toast(`✓ ${steps.filter(s => s.done).length}/${steps.length}${isEnough ? ' · enough for today' : ''}`)
}

async function mainAction($: $, consent = `Pressed ${KEY} in headroom`) {
  const v = await read($, view)
  const mode = modeOf(v)
  if (v.tour === 3) return endTour($, 'Tour done, now your real project.')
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
  if (v.tour !== null) await tourNext($, v.tour)
}

// ---- the tour: the same code on a simulated project, only the data dir swapped ----

const TOUR_SAYS = [
  `Tour 1/4 · A practice project. The agent drafted a plan: press h here (${KEY} from the prompt) to accept it. s skips.`,
  `Tour 2/4 · Step 1 is a "look" step: press h and the agent starts it right away. A "do" step lands as a draft instead.`,
  `Tour 3/4 · The agent thinks step 1 is done and proposes a tick. Press h to confirm it: the tick stays yours.`,
  `Tour 4/4 · This is how coming back after 3 hours looks: what is done first, then one look step. Press h to finish.`,
]

function tourLog(now: number, agoMs: number) {
  const row = (ts: number, event: string, extra: object) =>
    JSON.stringify({ ts: new Date(ts).toISOString().replace(/\.\d+Z$/, 'Z'), event, session_id: 'tour', cwd: '/practice', project: 'practice', ...extra })
  return (
    row(now - agoMs - 5 * MIN, 'UserPromptSubmit', { prompt: 'make the Save button work' }) + '\n' +
    row(now - agoMs, 'Stop', { stop: 'found the handler, not fixed yet' }) + '\n'
  )
}

const TOUR_PLAN: Plan = {
  title: 'practice: the Save button',
  status: 'draft',
  steps: [
    { t: 'Say hello', first: 'reply "hello from the headroom tour" in one line, nothing else', kind: 'look', base: true, done: false, maybeDone: false },
    { t: 'Find the save handler', first: 'search writer.ts for onSave', kind: 'do', base: true, done: false, maybeDone: false },
    { t: 'Add a dark theme', first: 'list the colour tokens', kind: 'do', base: false, done: false, maybeDone: false },
  ],
}

async function startTour($: $) {
  const v = await read($, view)
  const home = (await $.env.get('HOME')) ?? ''
  const sandbox: Where = { dir: `${home}/.claude/headroom-tour`, log: `${home}/.claude/headroom-tour/activity.jsonl`, project: 'practice' }
  const now = await $.clock.now()
  await $.fs.write(sandbox.log, tourLog(now, 10 * MIN))
  await $.fs.write(planPath(sandbox), JSON.stringify(TOUR_PLAN, null, 2) + '\n')
  await update($, view, old => ({ ...old, ...sandbox, real: v.real.dir ? v.real : old.real, cursor: 0, running: -1, isResumed: false, tour: 0 }))
  await load($)
  void $.ui.open({ id: PANE, title: 'headroom · tour', focus: true })
  $.ui.toast(TOUR_SAYS[0] ?? '', { timeoutMs: 15_000 })
}

async function tourNext($: $, was: number) {
  const v = await read($, view)
  const now = await $.clock.now()
  if (was === 1 && v.plan) {
    // what the agent does when it thinks a step is done: it writes maybeDone, nothing more
    await writePlan($, v, { ...v.plan, steps: v.plan.steps.map((s, k) => (k === 0 ? { ...s, maybeDone: true } : s)) })
  }
  if (was === 2) {
    await $.fs.write(v.log, tourLog(now, 3 * H + 10 * MIN))
  }
  await update($, view, old => ({ ...old, tour: was + 1 }))
  await load($)
  $.ui.toast(TOUR_SAYS[was + 1] ?? '', { timeoutMs: 15_000 })
}

async function endTour($: $, say: string) {
  await $.store.set('toured', true)
  await update($, view, old => ({ ...old, ...old.real, plan: null, cursor: 0, running: -1, isResumed: false, tour: null }))
  await load($)
  void $.ui.open({ id: PANE, title: 'headroom' })
  $.ui.toast(say)
}

// ---- wiring ----

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'headroom', description: 'Open the headroom pane · /headroom tour replays the tour', argumentHint: '[tour|skip]' })
    if (!e.isInteractive) return result
    const home = (await $.env.get('HOME')) ?? ''
    const dir = (await $.env.get('HEADROOM_DIR')) ?? `${home}/.claude/headroom`
    const real: Where = { dir, log: (await $.env.get('HEADROOM_LOG')) ?? `${dir}/activity.jsonl`, project: e.cwd.split('/').filter(Boolean).at(-1) ?? 'home' }
    await update($, view, old => ({ ...old, ...(old.tour === null ? real : {}), real }))
    // ponytail: 2 s poll, the API has no file watch
    $.clock.every(2000, () => void load($))
    if (!(await $.store.get('toured'))) await startTour($)
    else {
      await load($)
      void $.ui.open({ id: PANE, title: 'headroom' })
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
    await $.ui.open({ id: PANE, title: 'headroom' })
    return { text: `headroom: pane open · main key ${KEY}` }
  })

  // the main key from the prompt; answered at once (a key hook has 50 ms), the work runs after
  on('ui.key', { component: 'Prompt', key: KEY }, $ => {
    void mainAction($).catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    const width = Math.max(20, (e.props.bodyColumns ?? 40) - 2)
    const mode = modeOf(v)
    const steps = v.plan?.steps ?? []
    const done = steps.filter(s => s.done).length
    const press = (label: string) => `Pressed ${label} in headroom`
    const main = (label: string) => (
      <Button key="main" hotkey="h" label={`${label}  ⌃X H`} onPress={() => mainAction($, press(label))} />
    )
    const stopped = v.lastPrompt ? <Text dimColor>stopped at “{clip(v.lastPrompt, width - 13)}”</Text> : null
    const progress = steps.length ? (
      <Text>
        {bar(done, steps.length, Math.max(8, width - 6))} {done}/{steps.length}
      </Text>
    ) : null
    const tourRow = v.tour !== null ? <Button key="skip" hotkey="s" label="Skip tour" onPress={() => endTour($, 'Tour skipped. /headroom tour runs it again.')} /> : null
    const head = <Text bold>{v.tour !== null ? `headroom · tour ${v.tour + 1}/4` : `headroom · ${v.project}`}</Text>

    if (mode === 'empty' || mode === 'alldone')
      return (
        <Box flexDirection="column">
          {head}
          <Text>{mode === 'empty' ? 'No plan yet.' : `All ${steps.length} steps done ✓`}</Text>
          {main(mode === 'empty' ? 'Break it into steps' : 'Plan the next piece')}
          {stopped}
          {tourRow}
        </Box>
      )

    if (mode === 'draft')
      return (
        <Box flexDirection="column">
          {head}
          <Text>The agent proposes {steps.length} steps</Text>
          {steps.map((s, i) => (
            <Text>
              {i + 1} {clip(s.t, width - 4)} {s.base ? '●' : '○'}
            </Text>
          ))}
          {main('Accept')}
          <Button key="fix" label="Fix in chat" onPress={() => $.prompt.fill({ text: 'Fix the plan: ' })} />
          <Button key="drop" label="Not needed" onPress={async () => { await $.fs.remove(planPath(v)).catch(() => {}); await load($) }} />
          {tourRow}
        </Box>
      )

    if (mode === 'confirm') {
      const i = steps.findIndex(s => s.maybeDone && !s.done)
      return (
        <Box flexDirection="column">
          {head}
          <Text>Step {i + 1} looks done · confirm ✓?</Text>
          <Text bold>{clip(steps[i]?.t ?? '', width)}</Text>
          {main('Yes, done ✓')}
          <Button key="notyet" label="Not yet" onPress={() => v.plan && writePlan($, v, { ...v.plan, steps: steps.map((s, k) => (k === i ? { ...s, maybeDone: false } : s)) })} />
          {progress}
          {tourRow}
        </Box>
      )
    }

    if (mode === 'long')
      return (
        <Box flexDirection="column">
          {head}
          <Text>Long time no see</Text>
          <Text dimColor>done {done} of {steps.length}. The plan may be stale.</Text>
          {main('Check the plan is still alive')}
          <Button key="resume" label="Continue as is" onPress={() => update($, view, old => ({ ...old, isResumed: true }))} />
          <Button key="pause" label="Not today" onPress={() => v.plan && writePlan($, v, { ...v.plan, status: 'paused' })} />
          {tourRow}
        </Box>
      )

    if (mode === 'paused')
      return (
        <Box flexDirection="column">
          {head}
          <Text dimColor>Paused. Nothing is waiting on you.</Text>
          {main('Continue')}
          {tourRow}
        </Box>
      )

    const cur = steps[v.cursor]
    if (mode === 'back')
      return (
        <Box flexDirection="column">
          {head}
          <Text>Welcome back · {fmtGap(v.gapMs ?? 0)}</Text>
          <Text dimColor>{clip(`done ${done} of ${steps.length}${done ? `: ${doneList(v).join(', ')}` : ''}`, width)}</Text>
          {main('Show what already works')}
          <Button key="straight" label={`Straight to step ${v.cursor + 1}`} onPress={() => update($, view, old => ({ ...old, isResumed: true }))} />
          {cur ? <Text dimColor>next: {clip(cur.t, width - 6)}</Text> : null}
          {stopped}
          {tourRow}
        </Box>
      )

    // mode 'step': under 20 min nothing extra; 20 min to 3 h, where you stopped moves to the top
    const isAway = v.gapMs !== null && v.gapMs >= 20 * MIN
    const base = steps.filter(s => s.base)
    const isEnough = base.length > 0 && base.every(s => s.done)
    return (
      <Box flexDirection="column">
        {head}
        {isAway ? <Text dimColor>away {fmtGap(v.gapMs ?? 0)}</Text> : null}
        {isAway ? stopped : null}
        {isEnough ? <Text bold>Enough for today ✓ {cur ? '· if you have energy:' : ''}</Text> : null}
        <Text bold>▶ {clip(cur?.first ?? '', width - 2)}</Text>
        {main(v.running === v.cursor ? 'Running · again' : cur?.kind === 'look' ? 'Start' : 'Start (draft)')}
        <Button key="other" label="Another step" onPress={() => update($, view, old => ({ ...old, cursor: fixCursor(old.plan, old.cursor + 1) }))} />
        <Button key="tick" label="✓ Done" onPress={() => tick($, v.cursor)} />
        {progress}
        {base.length && !isEnough ? <Text dimColor>to “enough”: {base.filter(s => !s.done).length} more</Text> : null}
        {steps.map((s, i) => (
          <Text dimColor={!!s.done}>
            {s.done ? '✓' : i === v.cursor ? '▶' : '·'} {clip(s.t, width - 4)} {s.base ? '●' : '○'}
            {i === v.running ? ' running' : ''}
          </Text>
        ))}
        {isAway ? null : stopped}
        {tourRow}
      </Box>
    )
  })
}
