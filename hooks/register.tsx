import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Chat, Handoff, Onboarding, Parked, Plan, Screen, Stats, Step, View, Waiting } from '../types'

// The side pane: two frames, one under the other, their sections always in the same order.
//   THIS PROJECT  (teal frame)  the plan's name, the bar, NOW, PLAN: files kept per project folder
//   EVERYWHERE    (quiet frame) WAITING ON YOU, PARKED, TODAY, the menu: one data dir for every chat,
//                               so this frame reads the same in every session
// The calm rule (0.4.1): NOW and the bar are loud, the rest is quiet. One accent colour, on the current
// thing only; no warning colour for a normal state; no count shown twice on one screen.
// Height: the pane reads its room (e.props.scroll.bodyRows) and layout() gives each section a fixed
// number of rows for that room, so within one terminal size nothing moves. A short room folds the
// sections from the bottom up to their titled rule with a one-line count; NOW and the bar fold last.
// It reads the activity log the bash hooks write and the files the agent writes, every 2 s.
// Zero tokens: nothing here calls a model; a prompt goes out only on a press.

type $ = EngineInterface
const PANE = 'headroom'
// ctrl+g from the prompt. It is Claude Code's "open in editor"; headroom takes it.
// A chord such as ctrl+x h never reaches a plugin's ui.key hook.
const KEY = 'ctrl+g'
const KEYCAP = 'ctrl+g'
// Theme keys, so the pane follows the person's theme. planMode is the theme's teal: headroom's accent.
const ACCENT = 'planMode'
const MUTED = 'inactive'
const COLUMNS = 42
const LIST_ROWS = 7
const INLINE_ROWS = 24 // above the prompt in a narrow window: the short form
const LINE = COLUMNS - 5 // the text width inside the frame: border and padding
const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const PAUSE = 15 * MIN // a break: 15 min with no prompts
const CHAT_NAME = 'Headroom'

const EMPTY: View = {
  dir: '', log: '', installed: '', project: '', plan: null, onb: null, hasAnyPlan: false, stats: null, chats: null,
  gapMs: null, lastPrompt: null, cursor: 0, running: -1, isResumed: false, screen: null, explain: 0,
  waiting: [], parked: [], handoff: null, card: null, fb: '',
}
const view = atom({ plugin: 'headroom', key: 'view' } as const, EMPTY, { shape: 'view-5' })
// which row holds the pane's ring, as ui.focus last reported it
const focused = atom({ plugin: 'headroom', key: 'focused' } as const, null as string | null)
// the focusable rows in drawing order, for up/down; the render writes it
let rowKeys: string[] = []

const ringTo = ($: $, key: string) =>
  $.ui.focus({ requestId: PANE, key }).then(
    () => update($, focused, () => key),
    () => {},
  )

const planPath = (v: View) => `${v.dir}/ladders/${v.project.replace(/[^\w.-]/g, '_')}.json`
const onbPath = (v: View) => `${v.dir}/ladders/_onboarding.json`
const waitingPath = (v: View) => `${v.dir}/waiting.json`
const parkedPath = (v: View) => `${v.dir}/parked.json`
const handoffPath = (v: View) => `${v.dir}/handoff/${v.project.replace(/[^\w.-]/g, '_')}.json`
// the one reserved line: what the last press did. It blanks itself: a line that stays reads as a state.
let said = 0
const say = async ($: $, fb: string) => {
  const n = ++said
  await update($, view, old => ({ ...old, fb }))
  $.clock.after(8000, () => void (n === said && update($, view, old => ({ ...old, fb: '' }))))
}
// words to lines of at most n cells, a word longer than n cut
function wrap(s: string, n: number): string[] {
  const out: string[] = []
  let line = ''
  for (const w of s.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + w.length > n) {
      out.push(line)
      line = clip(w, n)
    } else line = line ? `${line} ${w}` : clip(w, n)
  }
  return line ? [...out, line] : out
}
const fmtGap = (ms: number) =>
  ms < H ? `${Math.floor(ms / MIN)} min` : ms < D ? `${Math.floor(ms / H)} h ${Math.floor((ms % H) / MIN)} min` : `${Math.floor(ms / D)} d ${Math.floor((ms % D) / H)} h`
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s)
// a name cut at a word, never mid-word, and never ending on a dash or a comma
const clipWord = (s: string, n: number) => (s.length > n ? `${(wrap(s, n - 1)[0] ?? '').replace(/[\s—–,:;·|-]+$/, '')}…` : s)
const pad = (s: string, n: number) => clip(s, n).padEnd(n)
const readJson = async ($: $, path: string): Promise<any> => {
  try {
    return JSON.parse(await $.fs.read(path))
  } catch {
    return null
  }
}

function fixCursor(plan: Plan | null, at: number): number {
  const steps = plan?.steps ?? []
  for (let k = 0; k < steps.length; k++) {
    const i = (Math.max(0, at) + k) % steps.length
    if (!steps[i]?.done && !steps[i]?.parked) return i
  }
  return -1
}
const isEnough = (steps: Step[]) => steps.some(s => s.base) && steps.filter(s => s.base).every(s => s.done)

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

// ---- onboarding: headroom's own plan, ticked by real events ----

const ONB = ['Found out about headroom', 'Installed', 'Get to know headroom', 'Make your first plan', 'Finish one step', 'Come back after a break', 'Meet the Headroom chat']
const ONB_HOW = ['', '', 'Four short screens. Nothing is sent.', 'Ticks when the agent writes your plan.', 'Ticks when you tick a step of yours.', 'Ticks the first time you return.', 'Ticks when the Headroom chat starts.']
// hooks → log → pane → Headroom chat; each line fits the 40-cell body
const EXPLAIN: [string, string, string][] = [
  ['Hooks write a log', 'Each prompt and stop adds one line to', '~/.claude/headroom/activity.jsonl.'],
  ['Plans live beside it', 'The agent writes ladders/<project>.json.', 'This onboarding is a plan there too.'],
  ['The pane reads both', 'Every 2 s, no model. ctrl+g presses', 'the first row; nothing else sends.'],
  ['The Headroom chat asks', 'A background chat in your ← list. It', 'reads the same files when you ask it.'],
]
const onbDone = (v: View) => (v.onb?.steps ?? []).filter(s => s.done).length
const onbNext = (v: View) => (v.onb ? v.onb.steps.findIndex(s => !s.done) : 2)
const screenOf = (v: View): Screen => v.screen ?? (v.onb && onbNext(v) >= 0 && !v.plan ? 'onb' : 'plan')

// first start: write the onboarding with steps 1–2 ticked (found on the marketplace, installed)
async function startOnboarding($: $, v: View) {
  if (await readJson($, onbPath(v))) return
  const now = new Date(await $.clock.now()).toISOString()
  // installed_plugins.json: "headroom@<marketplace>": [{ installedAt }]; nothing there under --plugin-dir
  const record = await readJson($, v.installed)
  const key = Object.keys(record?.plugins ?? {}).find(k => k.startsWith('headroom@'))
  const onb: Onboarding = {
    title: 'onboarding',
    status: 'accepted',
    ...(key ? { source: key.slice('headroom@'.length), installedAt: record.plugins[key]?.[0]?.installedAt } : {}),
    startedAt: now,
    steps: ONB.map((t, i) => ({ t, first: ONB_HOW[i] ?? '', kind: 'look', ...(i < 2 ? { done: true, doneAt: now } : {}) })),
  }
  await $.fs.write(onbPath(v), JSON.stringify(onb, null, 2) + '\n')
}

async function tickOnb($: $, which: number[], quiet = false) {
  const v = await read($, view)
  const onb = await readJson($, onbPath(v))
  if (!onb?.steps) return
  const now = new Date(await $.clock.now()).toISOString()
  const fresh = which.filter(i => onb.steps[i] && !onb.steps[i].done)
  if (!fresh.length) return
  for (const i of fresh) onb.steps[i] = { ...onb.steps[i], done: true, doneAt: now }
  await $.fs.write(onbPath(v), JSON.stringify(onb, null, 2) + '\n')
  if (!quiet) await say($, `✓ onboarding: ${ONB[fresh.at(-1) ?? 0]}`)
}

// ---- reading the disk ----

type Row = { ts: string; t: number; event: string; session_id?: string; cwd?: string; project?: string; prompt?: string }

async function load($: $): Promise<void> {
  const v = await read($, view)
  if (!v.dir) return
  const now = await $.clock.now()
  const parsed = await readJson($, planPath(v))
  const plan: Plan | null = parsed && Array.isArray(parsed.steps) ? { ...parsed, steps: parsed.steps.slice(0, LIST_ROWS) } : null
  const onbRaw = await readJson($, onbPath(v))
  const onb: Onboarding | null = onbRaw && Array.isArray(onbRaw.steps) ? onbRaw : null
  // every plan, for "first plan written", "first step ticked" and the week's numbers
  const names = await $.fs.list(`${v.dir}/ladders`).then(
    l => l.filter(f => f.kind === 'file' && f.name.endsWith('.json') && f.name !== '_onboarding.json').map(f => f.name),
    () => [] as string[],
  )
  const plans: Plan[] = []
  for (const name of names) {
    const p = await readJson($, `${v.dir}/ladders/${name}`)
    if (p && Array.isArray(p.steps)) plans.push(p)
  }
  // ponytail: reads the last 256 KB of the log, a few weeks of work; enough for a week of stats
  const size = await $.fs.stat(v.log).then(s => s.size).catch(() => 0)
  const text = size ? await $.fs.read(v.log, { offset: Math.max(0, size - 262_144) }).catch(() => '') : ''
  const rows: Row[] = text.split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line)
      const t = Date.parse(row?.ts)
      // the Headroom chat runs in the data dir: its own lines are not your work
      return row && t && row.cwd !== v.dir ? [{ ...row, t }] : []
    } catch {
      return []
    }
  })
  // SessionStart is not activity: it would reset the gap the moment you come back
  const here = rows.filter(r => r.project === v.project && r.event !== 'SessionStart')
  const last = here.at(-1)
  // whole minutes: the poll redraws only when something on screen would change
  const gapMs = last ? Math.floor(Math.max(0, now - last.t) / MIN) * MIN : null
  const lastPrompt = here.findLast(r => typeof r.prompt === 'string')?.prompt ?? null
  const cursor = fixCursor(plan, v.cursor)
  const isResumed = v.isResumed && gapMs !== null && gapMs >= 20 * MIN
  const stats = countStats(rows, plans, now)

  // onboarding steps 4–7 tick on real events, never on a button
  if (onb) {
    const prompts = rows.filter(r => r.event === 'UserPromptSubmit')
    const started = Date.parse(onb.startedAt)
    const isBack = prompts.some((r, i) => i > 0 && r.t > started && r.t - (prompts[i - 1]?.t ?? r.t) >= PAUSE)
    const due = [plans.length > 0 && 3, plans.some(p => p.steps.some(s => s.done)) && 4, isBack && 5, !!v.chats?.some(c => c.isHeadroom) && 6].filter(
      (i): i is number => typeof i === 'number' && !onb.steps[i]?.done,
    )
    if (due.length) return tickOnb($, due).then(() => load($))
  }

  // what the agent wrote for the owner: waiting items, the handoff note; and the parked thoughts
  const w = await readJson($, waitingPath(v))
  const waiting: Waiting[] = (Array.isArray(w) ? w : Array.isArray(w?.items) ? w.items : [])
    .filter((x: any) => x && typeof x.title === 'string' && typeof x.rec === 'string')
    .map((x: any, i: number) => ({ ...x, id: String(x.id ?? i) }))
  const p = await readJson($, parkedPath(v))
  const parked: Parked[] = Array.isArray(p) ? p.filter((x: any) => typeof x?.text === 'string') : []
  const h = await readJson($, handoffPath(v))
  const handoff: Handoff | null =
    h && typeof h.leftOff === 'string' && typeof h.next === 'string' ? { ...h, ageMs: Math.floor(Math.max(0, now - Date.parse(h.at)) / MIN) * MIN } : null
  stats.parked = parked.length
  // a blocked chat is "waiting on you" only while fresh: its last line in the log, else its start
  const chats = v.chats?.map(c => aged(c, now, rows.findLast(r => r.session_id === c.sessionId)?.t ?? 0)) ?? null
  const card = v.card && waitsOf({ ...v, waiting, chats }).some(x => x.id === v.card) ? v.card : null

  const next = { plan, onb, hasAnyPlan: plans.length > 0, stats, gapMs, lastPrompt, cursor, isResumed, waiting, parked, handoff, card, chats }
  const old = { plan: v.plan, onb: v.onb, hasAnyPlan: v.hasAnyPlan, stats: v.stats, gapMs: v.gapMs, lastPrompt: v.lastPrompt, cursor: v.cursor, isResumed: v.isResumed, waiting: v.waiting, parked: v.parked, handoff: v.handoff, card: v.card, chats: v.chats }
  if (JSON.stringify(next) === JSON.stringify(old)) return
  await update($, view, old => ({ ...old, ...next }))
}

// only what the log and the plans hold; an estimate is marked ≈ when drawn, a missing number is null
function countStats(rows: Row[], plans: Plan[], now: number): Stats {
  const day = (t: number) => new Date(t).toDateString()
  const today = rows.filter(r => day(r.t) === day(now))
  const events = today.filter(r => r.event !== 'SessionStart')
  let activeMs = 0
  for (let i = 1; i < events.length; i++) {
    const gap = (events[i]?.t ?? 0) - (events[i - 1]?.t ?? 0)
    if (gap > 0 && gap < 5 * MIN) activeMs += gap
  }
  const prompts = rows.filter(r => r.event === 'UserPromptSubmit')
  let sincePauseMs: number | null = null
  const lastAt = prompts.at(-1)?.t
  if (lastAt !== undefined) {
    let i = prompts.length - 1
    while (i > 0 && (prompts[i]?.t ?? 0) - (prompts[i - 1]?.t ?? 0) < PAUSE) i--
    sincePauseMs = now - lastAt >= PAUSE ? -1 : Math.floor((now - (prompts[i]?.t ?? now)) / MIN) * MIN
  }
  const steps = plans.flatMap(p => p.steps)
  const week = Array.from({ length: 7 }, (_, k) => prompts.filter(r => day(r.t) === day(now - (6 - k) * D)).length)
  return {
    prompts: today.filter(r => r.event === 'UserPromptSubmit').length,
    chats: new Set(events.map(r => r.session_id)).size,
    projects: new Set(events.map(r => r.project)).size,
    activeMs: events.length ? Math.floor(activeMs / MIN) * MIN : null,
    sincePauseMs,
    weekDone: steps.some(s => s.doneAt) ? steps.filter(s => s.doneAt && now - Date.parse(s.doneAt) < 7 * D).length : null,
    parked: null, // load fills it from parked.json
    week,
  }
}

// `claude agents --json`: the chats the ← list shows. Read on start, on opening Today or the chat
// screen, and every 30 s while one of those is shown; a process, never a model turn.
// Stale: blocked and untouched for over a day. Such a chat is not "waiting on you": it is never counted
// and never marked, only named in one dim line when there is a row to spare. An unknown age is fresh.
function aged(c: Chat, now: number, touchedAt: number): Chat {
  const at = Math.max(c.at ?? 0, touchedAt)
  const quietMs = at ? Math.max(0, now - at) : 0
  const isStale = c.isBlocked && quietMs >= D
  return { ...c, isWaiting: c.isBlocked && !isStale, isStale, quietDays: Math.floor(quietMs / D), label: isStale ? 'old' : c.isBlocked ? 'waiting on you' : c.state }
}
async function refreshChats($: $) {
  let chats: Chat[] | null = null
  const now = await $.clock.now()
  try {
    const { exitCode, stdout } = await $.process.run(['claude', 'agents', '--json'], { timeoutMs: 15_000 })
    const list = exitCode === 0 ? JSON.parse(stdout) : null
    if (Array.isArray(list))
      chats = list.map((a: any) => {
        // background chats say `state` (blocked = waiting on you), open ones `status`; the Headroom
        // chat is blocked too until you write to it, but it waits on nothing
        const isHeadroom = a.name === CHAT_NAME && a.kind === 'background' && !['stopped', 'done', 'failed'].includes(a.state)
        const raw = { id: String(a.id ?? a.sessionId ?? ''), sessionId: String(a.sessionId ?? ''), name: String(a.name ?? a.id ?? '?'), at: Number(a.startedAt) || null, isHeadroom, isBlocked: a.state === 'blocked' && !isHeadroom }
        return aged({ ...raw, state: a.state === 'blocked' ? 'idle' : String(a.state ?? a.status ?? ''), label: '', isWaiting: false, isStale: false, quietDays: 0 }, now, 0)
      })
  } catch {}
  await update($, view, old => ({ ...old, chats }))
  await load($)
}

// the Headroom chat: a background session with the plugin's lead agent, in the data dir. Spiked:
// `$.process.run` starts it and it lands in `claude agents` (the ← list); the launcher warns
// "no agent named headroom:lead" but the session does run as @headroom:lead.
async function startChat($: $) {
  const v = await read($, view)
  const root = (await $.process.hookEnv().catch(() => ({}) as Record<string, string>)).CLAUDE_PLUGIN_ROOT ?? ''
  const record = await readJson($, v.installed)
  const isInstalled = Object.entries(record?.plugins ?? {}).some(([k, list]) => k.startsWith('headroom@') && Array.isArray(list) && list.some((r: any) => r?.installPath === root))
  const argv = ['claude', '--bg', '-n', CHAT_NAME, '--agent', 'headroom:lead', ...(isInstalled || !root ? [] : ['--plugin-dir', root])]
  const res = await $.process.run(argv, { cwd: v.dir, timeoutMs: 60_000 }).catch(err => ({ exitCode: 1, stdout: '', stderr: String(err) }))
  await say($, res.exitCode === 0 ? 'Headroom chat started. ← from the prompt lists it.' : `Could not start it: ${clip(res.stderr.trim(), 60)}`)
  await refreshChats($)
}

async function stopChat($: $) {
  const id = (await read($, view)).chats?.find(c => c.isHeadroom)?.id
  if (id) await $.process.run(['claude', 'stop', id], { timeoutMs: 15_000 }).catch(() => {})
  await say($, 'Headroom chat stopped. Its history is kept.')
  await refreshChats($)
}

// the quiet line under the prompt, in every session with or without the pane: where this project
// stands, and a count only when something fresh waits (that count is the same in every chat)
function statusLine(v: View): string {
  const steps = v.plan?.steps ?? []
  const asked = steps.find(s => s.maybeDone && !s.done)
  const n = waitsOf(v).length
  const here = !v.plan
    ? v.onb && onbNext(v) >= 0 ? 'onboarding' : 'no plan yet'
    : v.plan.status === 'draft' ? 'a draft plan to look at'
    : v.plan.status === 'paused' ? 'paused'
    : asked ? `${asked.t}: done?`
    : steps[v.cursor]?.t ?? 'all steps done'
  return `headroom · ${here}${n ? ` · ${n} waiting` : ''}`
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
    `When the step looks done, set "maybeDone": true on it in ${planPath(v)}; never set "done", "doneAt" or "parked".`
  )
}

async function tick($: $, i: number) {
  const v = await read($, view)
  if (!v.plan?.steps[i]) return
  const doneAt = new Date(await $.clock.now()).toISOString()
  const steps = v.plan.steps.map((s, k) => (k === i ? { ...s, done: true, doneAt, maybeDone: false, parked: false } : s))
  await update($, view, old => ({ ...old, running: -1, cursor: i }))
  await writePlan($, v, { ...v.plan, steps })
  // "enough" is said once: on the tick that completes the minimum
  const isNowEnough = !!steps[i]?.base && isEnough(steps)
  await say($, `✓ done${isNowEnough ? ' · enough for today' : ''}`)
}

// ---- park it: a stray thought to parked.json, no prompt sent, no model call, the step unchanged ----

async function park($: $, text: string) {
  const v = await read($, view)
  const thought = text.replace(/\s+/g, ' ').trim()
  if (!thought) return say($, 'type the thought after “park”')
  const at = new Date(await $.clock.now()).toISOString()
  const parked = [{ text: thought, at, project: v.project }, ...v.parked]
  await $.fs.write(parkedPath(v), JSON.stringify(parked, null, 2) + '\n')
  await update($, view, old => ({ ...old, parked }))
  await say($, '✓ parked · your step is unchanged')
}

// ctrl+p: what is typed in the prompt box is parked and the box emptied; an empty box (or a
// slash command) gets "/headroom park " to type the thought after
async function parkDraft($: $) {
  const box = await $.prompt.read().catch(() => ({ text: '', cursor: 0 }))
  const draft = box.text.trim()
  if (draft && !draft.startsWith('/')) {
    await $.prompt.fill({ text: '' })
    await park($, draft)
  } else {
    await $.prompt.fill({ text: '/headroom park ' })
    await say($, 'type the thought, Enter parks it')
  }
}

// ---- waiting on you: waiting.json plus the background chats blocked on the owner ----

function waitsOf(v: View): Waiting[] {
  const sessions = (v.chats ?? []).filter(c => c.isWaiting).map(c => ({
    id: `session-${c.id}`,
    title: `${clipWord(c.name, 18)} needs an answer`,
    why: 'A background chat stopped to ask you.',
    rec: 'the agent reads it, says what it needs',
    send:
      `headroom: the background chat "${c.name}" (${c.id}) is blocked, waiting on me. Read its last turn with ` +
      `\`claude logs ${c.id}\`, changing nothing, and tell me in one line what it needs, with your recommended answer.`,
    isSession: true,
  }))
  return [...v.waiting, ...sessions]
}

const openCard = ($: $, id: string | null) => update($, view, old => ({ ...old, card: id }))

// the second Enter: the recommended answer goes out as the owner's prompt; a file item leaves the file
async function accept($: $, w: Waiting) {
  const v = await read($, view)
  if (!w.isSession) {
    const left = v.waiting.filter(x => x.id !== w.id)
    await $.fs.write(waitingPath(v), JSON.stringify(left, null, 2) + '\n')
    await update($, view, old => ({ ...old, waiting: left }))
  }
  await openCard($, null)
  await send($, w.send ?? `headroom: "${w.title}" waited on me. I take your recommendation: ${w.rec}.`, `Accepted “${w.rec}” in headroom`)
  await say($, `✓ accepted: ${clip(w.rec, 28)}`)
}

// the handoff tool: the agent's "you left off / next time", for the return card
async function writeHandoff($: $, leftOff: string, nextTime: string) {
  const v = await read($, view)
  const note: Handoff = { leftOff: clip(leftOff.trim(), 160), next: clip(nextTime.trim(), 120), at: new Date(await $.clock.now()).toISOString() }
  await $.fs.write(handoffPath(v), JSON.stringify(note, null, 2) + '\n')
  await update($, view, old => ({ ...old, handoff: note }))
}

const goTo = ($: $, screen: Screen) => async () => {
  await update($, view, old => ({ ...old, screen, explain: 0 }))
  if (screen === 'today' || screen === 'chat') void refreshChats($)
}

// ---- what each screen shows: one model for the drawing and for ctrl+g ----

type Act = { key: string; label: string; run: () => unknown; right?: string }
type Line = { left: string; right?: string; color?: string; rightColor?: string; dim?: boolean; bold?: boolean }
// one row of the body: a titled rule (loud = the accent, for NOW alone), a line, or a row that acts
type Item = { rule: string; right?: string; isLoud?: boolean } | { act: Act } | Line
// scope/where: the top frame's heading, the true home of what it shows. isWide: this screen needs the
// list's full rows (a card, a draft to review, Today, the chats), so the lower frame folds to its rules.
type Model = { scope: string; where: string; ctx: string; count: string; top: string; topRight?: string; title: string; titleColor: string; d1: string; d2: string; isOneText?: boolean; acts: Act[]; listRule: string; listRight?: string; list: Line[]; at?: number; note?: string; fold?: string; card: Item[] | null; isWide: boolean; bar: ('done' | 'here' | 'todo')[] }

// The rows each section gets in a room of R rows. The same R gives the same rows whatever the data,
// so nothing moves within one terminal size. Read top to bottom it is what a taller pane gains; read
// bottom to top it is what a shorter one folds first. NOW's title, its first action, Start and the bar
// are in the base and never fold.
type Layout = { acts: number; first: number; menu: number; plan: number; wait: number; parked: number; today: number; gap: number; tail: number }
const BASE = 18 // two frames 4 · heading, name, bar 3 · NOW 4 · PLAN 1 · heading 1 · three rules 3 · feedback, keys 2
const GROW: [keyof Layout, number, number][] = [
  // [what, its rows now, the cost]
  ['acts', 3, 2], // Mark it done, Park a thought
  ['wait', 2, 2], // early: a waiting item must be reachable
  ['plan', 3, 3],
  ['first', 2, 1],
  ['parked', 1, 1],
  ['today', 1, 1],
  ['gap', 1, 5], // a blank row between sections: air before more rows
  ['menu', 4, 4], // Today and the waiting rows are on the page already; the menu is for the rarer screens
  ['plan', LIST_ROWS, 4],
  ['wait', 4, 2],
  ['parked', 3, 2],
  ['today', 3, 2],
  ['today', 6, 3],
]
function layout(rows: number): Layout {
  // under BASE the feedback and keys lines go too; under that the engine scrolls the pane
  const l: Layout = { acts: 1, first: 1, menu: 0, plan: 0, wait: 0, parked: 0, today: 0, gap: 0, tail: rows >= BASE ? 2 : 0 }
  let spare = rows - BASE
  for (const [k, to, cost] of GROW) {
    if (cost > spare) break
    l[k] = to
    spare -= cost
  }
  return l
}
// a card in fewer rows: blank rows go first, then the dim ones, then plain lines; a rule or an action never
function fit(items: Item[], n: number): Item[] {
  const out = [...items]
  const drop = (isIt: (it: Item) => boolean) => {
    for (let i = out.length - 1; i >= 0 && out.length > n; i--) if (isIt(out[i] ?? { left: '' })) out.splice(i, 1)
  }
  drop(it => 'left' in it && !it.left.trim() && !it.right)
  drop(it => 'left' in it && !!it.dim)
  drop(it => 'left' in it)
  return out.slice(0, n)
}
// the numbers of Today, one per row, the most telling first: the pane shows as many as it has rows for
function todayLines(v: View): Line[] {
  const s = v.stats
  const dash = (n: number | null | undefined, f: (n: number) => string = String) => (n === null || n === undefined ? '—' : f(n))
  const max = Math.max(1, ...(s?.week ?? []))
  const spark = (s?.week ?? []).map(n => (n ? '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor((n / max) * 7.99))] : '·')).join('')
  return [
    { left: 'prompts today', right: dash(s?.prompts) },
    { left: 'active', right: dash(s?.activeMs, n => `≈ ${fmtGap(n)}`) },
    { left: 'since last pause', right: dash(s?.sincePauseMs, n => (n < 0 ? 'on a pause' : fmtGap(n))) },
    { left: 'chats · projects today', right: s ? `${s.chats} · ${s.projects}` : '—' },
    { left: 'steps this week', right: dash(s?.weekDone) },
    { left: `this week  ${spark || '·······'}`, right: 'prompts a day' },
  ]
}

function model($: $, v: View): Model {
  const screen = screenOf(v)
  const steps = v.plan?.steps ?? []
  const done = steps.filter(s => s.done).length
  const isOnb = screen === 'onb'
  // the bar's words say where you are, never "0 of 6 done": the count of ticks is the bar itself
  const count = isOnb
    ? onbNext(v) < 0 ? 'all 7 done ✓' : `step ${onbNext(v) + 1} of 7`
    : !v.plan ? 'no plan yet'
    : v.plan.status === 'draft' ? `${steps.length} steps · a draft`
    : v.cursor < 0 ? (done === steps.length ? `all ${done} done ✓` : `${done} of ${steps.length} done`)
    : `step ${v.cursor + 1} of ${steps.length}`
  const m: Model = {
    // onboarding is headroom's own plan, one for every project; a plan belongs to this project's folder
    scope: isOnb ? 'ONBOARDING' : 'THIS PROJECT', where: isOnb ? 'once, for every project' : v.project,
    ctx: isOnb ? 'Getting to know headroom' : v.plan?.title ?? 'No plan here yet', count,
    top: 'NOW', title: '', titleColor: ACCENT, d1: '', d2: '', acts: [], listRule: isOnb ? 'STEPS' : 'PLAN', list: [], card: null, isWide: screen !== 'plan',
    // the bar, a cell run per step: done, the one you are on, not yet. On step 1 it already shows a mark.
    bar: (isOnb ? v.onb?.steps ?? [] : steps).map((s, i) => (s.done ? 'done' : i === (isOnb ? onbNext(v) : v.plan?.status === 'draft' ? -1 : v.cursor) ? 'here' : 'todo')),
  }
  const act = (key: string, label: string, run: () => unknown, right?: string) => m.acts.push({ key, label, run, right })
  const consent = (label: string) => `Pressed ${label} in headroom`
  const breakdown = (label: string) => act('main', label, () => send($, breakdownPrompt(v), consent(label)))

  // a waiting item's card: what it is, the recommended answer; Enter accepts, Esc closes
  const waits = waitsOf(v)
  const at = waits.findIndex(w => w.id === v.card)
  const w = waits[at]
  if (w) {
    act('main', 'Accept the recommended', () => accept($, w))
    act('notnow', 'Not now, keep it waiting', () => openCard($, null))
    const t = wrap(w.title, LINE - 2)
    const why = wrap(w.why ?? 'The agent added it to waiting.json.', LINE - 2)
    const rec = wrap(w.rec, LINE - 2)
    m.card = [
      { rule: 'WAITING ON YOU' },
      { left: `  ${t[0] ?? ''}`, bold: true },
      { left: `  ${t[1] ?? ''}`, bold: true },
      { left: `  ${why[0] ?? ''}`, dim: true },
      { left: `  ${why[1] ?? ''}`, dim: true },
      { left: '' },
      { left: '  recommended', dim: true },
      { left: `  ${rec[0] ?? ''}`, color: ACCENT, bold: true },
      { left: `  ${rec[1] ?? ''}`, color: ACCENT, bold: true },
      { left: '' },
      ...m.acts.map(a => ({ act: a })),
      { left: '' },
      { left: '  esc closes it, nothing is sent', dim: true },
    ]
    m.isWide = true
    return m
  }

  if (screen === 'onb') {
    const next = onbNext(v)
    const skip = () =>
      act('skip', 'Skip onboarding', async () => {
        await update($, view, old => ({ ...old, explain: 0, screen: null }))
        await tickOnb($, [0, 1, 2, 3, 4, 5, 6], true)
        await load($)
        await say($, 'Onboarding skipped.')
      })
    if (v.explain > 0) {
      const [t, a, b] = EXPLAIN[v.explain - 1] ?? ['', '', '']
      m.title = `${v.explain}/4  ${t}`
      m.d1 = a
      m.d2 = b
      if (v.explain < 4) act('main', 'Next', () => update($, view, old => ({ ...old, explain: old.explain + 1 })))
      else
        act('main', 'Got it ✓', async () => {
          await update($, view, old => ({ ...old, explain: 0 }))
          await tickOnb($, [2])
          await load($)
        })
      skip()
    } else if (next === 2) {
      const onb = v.onb
      m.title = 'Found headroom on the marketplace'
      // what is known for sure: the marketplace and when, from installed_plugins.json
      const ago = onb?.installedAt ? `${fmtGap(Math.max(0, Date.parse(onb.startedAt) - Date.parse(onb.installedAt)))} ago. ` : ''
      m.d1 = onb?.source ? `Installed from ${onb.source}.` : 'Loaded from a local folder (--plugin-dir).'
      m.d2 = `${ago}Two steps are behind you.`
      act('main', 'Show me how it works', () => update($, view, old => ({ ...old, explain: 1 })))
      skip()
    } else if (next === 3) {
      m.title = '▶ Make your first plan'
      m.d1 = 'The agent breaks your work into 3–7'
      m.d2 = 'steps. This is the first prompt sent.'
      breakdown('Break my work into steps')
    } else if (next < 0) {
      m.title = 'Onboarding done ✓'
      m.titleColor = 'success'
      m.d1 = 'That was all of it.'
      if (v.plan) act('main', 'Go to my plan', goTo($, 'plan'))
      else breakdown('Break my work into steps')
    } else {
      m.title = `▶ ${ONB[next]}`
      m.d1 = ONB_HOW[next] ?? ''
      if (next === 6) {
        m.d2 = 'A background chat, idle until you ask.'
        act('main', 'Start the Headroom chat', () => startChat($))
      } else {
        m.d2 = 'Nothing to press here.'
        act('main', 'Go to my plan', goTo($, 'plan'))
      }
    }
    m.list = ONB.map((t, i) => {
      const isDone = !!v.onb?.steps[i]?.done
      const isCur = i === next
      return { left: `${isDone ? '✓' : isCur ? '●' : '○'} ${t}`, color: isCur ? ACCENT : undefined, dim: isDone }
    })
  } else if (screen === 'today') {
    m.top = 'TODAY'
    m.topRight = 'everywhere'
    m.listRule = 'COUNTED'
    m.listRight = 'from the log'
    m.title = 'Today, across every chat'
    m.d1 = 'Counted from the log on this Mac.'
    m.d2 = '≈ is an estimate, — is not measured.'
    act('main', v.plan ? 'Back to my plan' : 'Back to onboarding', goTo($, v.plan ? 'plan' : 'onb'))
    m.list = todayLines(v)
  } else if (screen === 'chat') {
    const mine = v.chats?.find(c => c.isHeadroom)
    m.top = 'HEADROOM CHAT'
    m.topRight = 'everywhere'
    m.listRule = 'CHATS NOW'
    m.title = mine ? 'Headroom chat is running' : 'Headroom chat is not running'
    m.titleColor = mine ? 'success' : ACCENT
    m.d1 = mine ? 'In the prompt press ←, pick Headroom.' : 'One chat that knows all the others.'
    m.d2 = mine ? 'It reads the log. It changes nothing.' : 'It lives in the ← list of chats.'
    if (mine) {
      act('main', 'Copy “claude attach Headroom”', async () => {
        const r = await $.ui.copy({ text: `claude attach ${CHAT_NAME}` })
        await say($, r.isCopied ? 'Copied. ← from the prompt works too.' : 'Copy failed. Type: claude attach Headroom')
      })
      act('stopchat', 'Stop the Headroom chat', () => stopChat($))
    } else act('main', 'Start the Headroom chat', () => startChat($))
    const others = (v.chats ?? []).filter(c => !c.isHeadroom)
    m.list = v.chats
      ? [
          { left: `${mine ? '●' : '○'} Headroom`, right: mine ? `companion · ${mine.label || 'idle'}` : 'not started', color: mine ? 'success' : MUTED, rightColor: MUTED },
          ...others.slice(0, 6).map(c => ({ left: `· ${c.name}`, right: c.label, dim: c.isStale, rightColor: c.isWaiting ? undefined : MUTED })),
        ]
      : [{ left: 'Reading claude agents…', dim: true }]
  } else {
    // the plan: one mode per state, the main row always does that mode's one thing
    const mode = modeOf(v)
    const plan = v.plan
    const cur = steps[v.cursor]
    const asked = steps.findIndex(s => s.maybeDone && !s.done)
    if (mode === 'empty' || !plan) {
      m.title = 'No plan yet.'
      m.d1 = 'The agent breaks the work into 3–7'
      m.d2 = 'steps.'
      breakdown('Break my work into steps')
    } else if (mode === 'alldone') {
      const parked = steps.filter(s => s.parked && !s.done).length
      m.title = parked ? `${done} done · ${parked} parked` : `All ${steps.length} steps done ✓`
      m.titleColor = 'success'
      m.d1 = parked ? 'Parked steps wait, none lost.' : 'Enough. This plan is finished.'
      breakdown('Plan the next piece')
    } else if (mode === 'draft') {
      m.title = `The agent proposes ${steps.length} steps`
      m.d1 = 'Accept, or say what to change.'
      m.isWide = true
      act('main', 'Accept', async () => {
        await writePlan($, v, { ...plan, status: 'accepted' })
        await say($, '✓ plan accepted')
      })
      act('fix', 'Change it in chat', () => $.prompt.fill({ text: 'Fix the plan: ' }))
      act('drop', 'Drop the plan', async () => {
        await $.fs.remove(planPath(v)).catch(() => {})
        await load($)
      })
    } else if (mode === 'confirm') {
      m.title = `Step ${asked + 1} looks done`
      m.d1 = steps[asked]?.t ?? ''
      m.d2 = 'The agent proposes, you tick.'
      act('main', 'Yes, done ✓', () => tick($, asked))
      act('notyet', 'Not yet', () => writePlan($, v, { ...plan, steps: steps.map((s, k) => (k === asked ? { ...s, maybeDone: false } : s)) }))
    } else if (mode === 'long' || mode === 'back') {
      // the return card: the agent's handoff note, or, without one, the plan's last step, said as such
      const note = v.handoff
      const last = [...steps].reverse().find(s => s.done) ?? cur
      const left = note ? wrap(note.leftOff, LINE) : [`Last step: ${last?.t ?? 'none yet'}`]
      const nextTime = note ? wrap(note.next, LINE) : wrap(cur ? cur.first : 'Nothing open in the plan.', LINE)
      // one way on: back to NOW, where Start is
      act('main', 'Continue from here', () => update($, view, old => ({ ...old, isResumed: true })))
      m.isWide = true
      m.card = [
        { rule: 'YOU LEFT OFF', right: `away ${fmtGap(v.gapMs ?? 0)}` },
        ...[...left.slice(0, 3).map(l => ({ left: l })), { left: note ? `the note is ${fmtGap(note.ageMs ?? 0)} old` : 'No handoff note was written.', dim: true }, { left: '' }, { left: '' }].slice(0, 4),
        { left: '' },
        { rule: 'NEXT TIME', right: note ? 'the agent’s note' : 'from the plan' },
        { left: nextTime[0] ?? '', bold: true },
        { left: nextTime[1] ?? '', bold: true },
        { left: '' },
        ...m.acts.map(a => ({ act: a })),
      ]
    } else if (mode === 'paused') {
      m.title = 'Paused.'
      m.titleColor = MUTED
      m.d1 = 'Your steps are kept as they are.'
      act('main', 'Continue', () => writePlan($, v, { ...plan, status: 'accepted' }))
    } else {
      const isAway = v.gapMs !== null && v.gapMs >= 20 * MIN
      const label = v.running === v.cursor ? 'Again' : 'Start'
      if (isEnough(steps)) {
        m.title = 'Enough for today ✓'
        m.titleColor = 'success'
        m.d1 = `If you have energy: ${cur?.t ?? ''}`
      } else {
        // the step in its own words, then its one small first action
        const first = wrap(cur?.first ?? '', LINE)
        m.title = cur?.t ?? ''
        m.d1 = first[0] ?? ''
        m.d2 = first.length > 2 ? clip(first.slice(1).join(' '), LINE) : first[1] ?? ''
        m.isOneText = true
      }
      m.topRight = isAway ? `away ${fmtGap(v.gapMs ?? 0)}` : v.running === v.cursor ? 'sent' : ''
      act('main', label, async () => {
        if (!cur) return
        const text = startPrompt(v, v.cursor, cur)
        // a look step starts at once; a do step lands as a draft and you press Enter yourself
        if (cur.kind === 'look') await send($, text, consent(label))
        else {
          await $.prompt.fill({ text })
          await say($, 'It is in your prompt box. Enter sends it.')
        }
        await update($, view, old => ({ ...old, running: v.cursor }))
      })
      act('tick', 'Mark it done', () => tick($, v.cursor))
      act('park', 'Park a thought', () => parkDraft($), 'ctrl+p')
    }
    m.list = steps.map((s, i) => {
      const isCur = mode !== 'draft' && i === v.cursor
      const mark = mode === 'draft' ? `${i + 1}` : s.done ? '✓' : s.parked ? '‖' : isCur ? '●' : '○'
      return { left: `${mark} ${s.t}`, right: s.parked && !s.done ? 'parked' : '', bold: isCur, dim: !isCur, rightColor: MUTED }
    })
    if (!plan) m.list = [{ left: 'Your steps will be listed here.', dim: true }]
    const after = mode === 'step' ? steps.find((s, i) => i > v.cursor && !s.done && !s.parked) : undefined
    m.at = Math.max(0, v.cursor)
    m.fold = after ? `next: ${after.t}` : ''
    m.note = v.lastPrompt ? `stopped at “${v.lastPrompt}”` : ''
  }
  return m
}

// ctrl+g: the first action row of whatever the pane shows
async function mainAction($: $) {
  await model($, await read($, view)).acts[0]?.run()
  // the rows may have changed under the ring: put it on row 1, as after any action (denied, harmless, when the pane does not hold the keys)
  $.clock.after(50, () => void ringTo($, 'main'))
}

// the tool's call, typed loosely: its input as the model sent it
async function onHandoff($: $, call: object): Promise<any> {
  const e: { leftOff?: unknown; next?: unknown } = call
  if (typeof e.leftOff !== 'string' || typeof e.next !== 'string') return { deny: 'handoff needs leftOff and next, both strings' }
  await writeHandoff($, e.leftOff, e.next)
  return { result: 'saved', content: [{ type: 'text', text: 'Handoff note saved. The pane shows it when the owner comes back.' }] }
}

// ---- wiring ----

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'headroom', description: 'Open the headroom pane; /headroom park <thought> parks a thought', argumentHint: '[park <thought>]', immediate: true })
    if (!e.isInteractive) return result
    const home = (await $.env.get('HOME')) ?? ''
    const dir = (await $.env.get('HEADROOM_DIR')) ?? `${home}/.claude/headroom`
    // the Headroom chat itself runs in the data dir: no pane there
    if (e.cwd === dir) return result
    const log = (await $.env.get('HEADROOM_LOG')) ?? `${dir}/activity.jsonl`
    const installed = (await $.env.get('HEADROOM_INSTALLED')) ?? `${home}/.claude/plugins/installed_plugins.json`
    const project = e.cwd.split('/').filter(Boolean).at(-1) ?? 'home'
    // a reload runs this again with $.state kept
    const v = await update($, view, old => ({ ...old, dir, log, installed, project }))
    // the handoff note: the agent's "you left off / next time", read by the return card
    await $.tool
      .register({
        name: 'handoff',
        description:
          'headroom: save the handoff note before you stop work in this project. leftOff: where the work stands, one or two plain sentences. next: the one first action for next time, under 2 minutes.',
        inputSchema: { type: 'object', properties: { leftOff: { type: 'string' }, next: { type: 'string' } }, required: ['leftOff', 'next'] },
        isDeferred: false,
      })
      .catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    await startOnboarding($, v).catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    let polls = 0
    // ponytail: 2 s poll, the API has no file watch; claude agents every 30 s (WAITING ON YOU lists the blocked ones)
    $.clock.every(2000, async () => {
      await load($)
      if (++polls % 15 === 0) await refreshChats($)
    })
    await load($)
    void refreshChats($)
    // 0.4.0 pinned a notice there; the quiet line is drawn by the StatusLine hook now
    $.ui.status(undefined)
    void $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS })
    return result
  })

  on('command.run', { command: 'headroom' }, async ($, e) => {
    // /headroom park <thought>: parked from anywhere, no prompt sent, the pane not moved
    const [verb, ...rest] = e.args.trim().split(/\s+/)
    if (verb === 'park') {
      if (!rest.length) {
        await $.prompt.fill({ text: '/headroom park ' })
        return { text: 'type the thought after “park”' }
      }
      await park($, rest.join(' '))
      return { text: (await read($, view)).fb }
    }
    // asked for: the pane takes the keys, the ring on the first row, so Enter does it at once
    await $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS, focus: true })
    return { text: `pane open · ↑↓ move, Enter acts, Esc back to the chat · ${KEY} presses its first row from the chat` }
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
  // ctrl+p: park what is typed in the prompt box, from the prompt or the pane. The ruling said ctrl+x p,
  // but no ctrl+x <letter> chord reaches a plugin's ui.key hook (2.1.352); ctrl+p is bound to nothing there
  on('ui.key', { component: 'Prompt', key: 'p', ctrl: true }, $ => {
    void parkDraft($).catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    return {}
  })
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'p', ctrl: true }, $ => {
    void parkDraft($).catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    return {}
  })
  // Esc on an open card closes it, nothing sent; otherwise Esc hands the keys back as before
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (!(await read($, view)).card) return next(e)
    void openCard($, null).then(() => $.clock.after(50, () => void ringTo($, 'main')))
    return {}
  })

  // typed loosely: the tool is the plugin's own, so the built types do not list its name until it has loaded once
  const handoffTool: any = 'mcp__headroom__handoff'
  on('tool.run', { tool: handoffTool }, onHandoff).catch(() => ({ deny: 'headroom: the handoff note was not saved' }))

  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    await update($, focused, () => e.element ?? null)
    return result
  }).catch(($, e, next) => next(e))

  // up/down walk the rows (actions, then the menu): one column, one axis
  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if ((e.key !== 'up' && e.key !== 'down') || e.ctrl || e.meta || e.shift || !rowKeys.length) return next(e)
    const at = rowKeys.indexOf((await read($, focused)) ?? '')
    const to = rowKeys[Math.min(rowKeys.length - 1, Math.max(0, at < 0 ? 0 : at + (e.key === 'down' ? 1 : -1)))]
    if (to) void ringTo($, to)
    return {}
  })

  // the quiet line under the prompt: drawn in every session that has the plugin, pane or no pane, so a
  // narrow window or a closed pane still shows where you are. $.ui.status is not used: the engine
  // draws that one as a notice, with a warning mark and colour no plugin can change.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const rest = await next(e)
    const v = await read($, view)
    // no row to spare beside the person's own status line: theirs wins
    if (!v.dir || e.props.maxRows < (e.props.text ? 2 : 1)) return rest
    const { Box, Text } = $.ui.resolve(e)
    const isUp = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE && p.isPlaced)
    return (
      <Box flexDirection="column">
        <Text dimColor>{clip(`${statusLine(v)}${isUp ? '' : ' · /headroom opens the pane'}`, Math.max(20, e.props.columns - 2))}</Text>
        {rest}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    // inside the round border and its padding, one cell spare
    const W = Math.max(30, (e.props.bodyColumns ?? COLUMNS) - 5)
    const m = model($, v)
    const screen = screenOf(v)
    const ring = e.props.isFocused ? await read($, focused) : null
    // the room: the rows the surface gives the body. Inline (a narrow window) the pane sits above the
    // prompt and would push the chat away, so it keeps to a short form there.
    const room = e.props.scroll?.bodyRows ?? 40
    const all = layout(e.props.placement === 'inline' ? Math.min(room, INLINE_ROWS) : room)
    // a wide screen borrows the lower frame's rows: that frame folds to its rules, its order unchanged
    const L = m.isWide ? { ...all, wait: 0, parked: 0, today: 0 } : all
    const gapLow = m.isWide ? 0 : all.gap
    const listRows = all.plan + (m.isWide ? all.wait + all.parked + all.today + all.gap * 3 : 0)

    const blank = (k: string) => <Text key={k}> </Text>
    // two ends of one row: the left clipped so the right always shows
    const lr = (k: string, l: Line) => {
      const right = l.right ?? ''
      const left = pad(l.left, W - right.length - (right ? 1 : 0))
      return (
        <Text key={k}>
          <Text color={l.color} dimColor={l.dim} bold={l.bold}>
            {left}
          </Text>
          {right ? <Text color={l.rightColor} dimColor={l.dim}>{` ${right}`}</Text> : null}
        </Text>
      )
    }
    // a titled section rule: "PARKED ─────────── 2 kept". Only NOW is loud; the rest are quiet.
    const rule = (k: string, title: string, right = '', isLoud = false) => {
      const side = clip(right, Math.max(0, W - title.length - 4))
      return (
        <Text key={k}>
          <Text color={isLoud ? ACCENT : MUTED} bold>
            {title}
          </Text>
          <Text color={MUTED}>{` ${'─'.repeat(Math.max(2, W - title.length - 1 - (side ? side.length + 1 : 0)))}`}</Text>
          {side ? <Text color={MUTED}>{` ${side}`}</Text> : null}
        </Text>
      )
    }
    // once an action has run the ring goes back to the first row, so a second Enter never repeats a tick
    // (after the press settles: the engine puts the ring back on the pressed row as the press ends)
    const after = async (run: () => unknown) => {
      await run()
      $.clock.after(50, () => void ringTo($, 'main'))
    }
    const drawn: string[] = []
    // the row holding the ring gets a › and accent text, which the terminal's focus inverts into an accent ground
    const row = (key: string, text: string, onPress: () => unknown, opts: { isPrimary?: boolean; isHere?: boolean; isPlain?: boolean; right?: string } = {}) => {
      drawn.push(key)
      const isOn = ring === key
      const hint = opts.right ?? (opts.isPrimary ? KEYCAP : '')
      return (
        <Button key={key} plain label={text.trim()} autoFocus={opts.isPrimary ? true : undefined} onPress={onPress}>
          <Text color={isOn || opts.isPrimary ? ACCENT : opts.isHere || opts.isPlain ? undefined : MUTED} bold={isOn || opts.isPrimary || opts.isHere}>
            {isOn ? '› ' : '  '}
            {`${pad(text, W - 2 - hint.length - (hint ? 1 : 0))}${hint ? ` ${hint}` : ''}`}
          </Text>
        </Button>
      )
    }
    let actIndex = 0
    const drawAct = (a: Act) => {
      const isPrimary = actIndex++ === 0 && a.key === 'main'
      return row(a.key, a.label, isPrimary ? a.run : () => after(a.run), { isPrimary, right: a.right })
    }
    const draw = (prefix: string, items: Item[]) =>
      items.map((it, i) => ('rule' in it ? rule(`${prefix}${i}`, it.rule, it.right, it.isLoud) : 'act' in it ? drawAct(it.act) : it.left || it.right ? lr(`${prefix}${i}`, it) : blank(`${prefix}${i}`)))
    const slots = (items: Item[], n: number): Item[] => [...items.slice(0, n), ...Array.from({ length: Math.max(0, n - items.length) }, () => ({ left: '' }))]

    // ---- THIS PROJECT: the name, the bar, NOW, PLAN ----
    const nowRows = 2 + L.first + L.acts
    const upper: Item[] = []
    if (all.gap) upper.push({ left: '' })
    if (m.card) upper.push(...slots(fit(m.card, nowRows + all.gap + 1 + listRows), nowRows + all.gap + 1 + listRows))
    else {
      const words = L.first === 1 ? [{ left: m.isOneText ? `${m.d1} ${m.d2}`.trim() : m.d1 || m.d2 }] : [{ left: m.d1 }, { left: m.d2, dim: !m.isOneText }]
      upper.push({ rule: m.top, right: m.topRight, isLoud: true }, { left: m.title, color: m.titleColor, bold: true }, ...words, ...slots(m.acts.map(a => ({ act: a })), L.acts))
      if (all.gap) upper.push({ left: '' })
      // the list keeps the current step in view; folded, its rule says the one next thing
      const from = Math.max(0, Math.min((m.at ?? 0) - (listRows >= 3 ? 1 : 0), m.list.length - listRows))
      const shown = m.list.slice(from, from + listRows)
      if (m.note && listRows - shown.length >= 2) shown.push({ left: '' }, { left: m.note, dim: true })
      upper.push({ rule: m.listRule, right: listRows ? m.listRight : m.fold }, ...slots(shown, listRows))
    }

    // ---- EVERYWHERE: WAITING ON YOU, PARKED, TODAY. One data dir, so the same rows in every chat ----
    const waits = waitsOf(v)
    const stale = (v.chats ?? []).filter(c => c.isStale)
    const quiet = Math.min(...stale.map(c => c.quietDays))
    const staleLine = stale.length ? `  ${stale.length} old chat${stale.length > 1 ? 's' : ''}, untouched for ${quiet >= 60 ? 'months' : quiet >= 14 ? 'weeks' : 'days'}` : ''
    const open = v.chats?.filter(c => !c.isHeadroom && !c.isStale).length
    const waitRows: Item[] = waits.length
      ? waits.slice(0, L.wait).map(w => ({ act: { key: `wait-${w.id}`, label: w.title, run: () => openCard($, w.id) } }))
      : [{ left: '  nothing is waiting on you' }]
    if (staleLine && waitRows.length < L.wait) waitRows.push({ left: staleLine, dim: true })
    const parkRows: Item[] = v.parked.length ? v.parked.slice(0, L.parked).map(p => ({ left: `  · ${p.text}`, dim: true })) : [{ left: '  nothing parked · ctrl+p parks', dim: true }]
    const lower: Item[] = [
      { rule: 'WAITING ON YOU', right: L.wait ? (waits.length > L.wait ? `first ${L.wait} of ${waits.length}` : '') : waits.length ? `${waits.length}` : 'nothing' },
      ...slots(waitRows, L.wait),
      ...(gapLow ? [{ left: '' }] : []),
      { rule: 'PARKED', right: !L.parked ? (v.parked.length ? `${v.parked.length} kept` : 'none') : v.parked.length > L.parked ? `newest ${L.parked} of ${v.parked.length}` : '' },
      ...slots(parkRows, L.parked),
      ...(gapLow ? [{ left: '' }] : []),
      { rule: 'TODAY', right: L.today || screen === 'today' ? '' : v.stats ? `${v.stats.prompts} prompt${v.stats.prompts === 1 ? '' : 's'}` : '' },
      ...slots(todayLines(v).map(l => ({ ...l, left: `  ${l.left}`, dim: true })), L.today),
      ...(gapLow ? [{ left: '' }] : []),
    ]
    const upperRows = draw('u', upper)
    // the waiting rows are quiet rows that act: plain text, no mark, no colour
    const lowerRows = lower.map((it, i) => ('act' in it ? row(it.act.key, it.act.label, () => after(it.act.run), { isPlain: true }) : draw(`l${i}-`, [it])[0]))
    // onboarding leaves the menu once it is finished
    const menu: [Screen, string][] = [['plan', 'My plan'], ['today', 'Today'], ['chat', `Headroom chat${v.chats?.some(c => c.isHeadroom) ? ' ●' : ''}`]]
    if (onbNext(v) >= 0 || screen === 'onb') menu.push(['onb', 'Onboarding'])
    const menuRows = L.menu ? [...menu.map(([s, label]) => row(`menu-${s}`, `${s === screen ? '●' : '○'} ${label}`, goTo($, s), { isHere: s === screen })), ...Array.from({ length: L.menu - menu.length }, (_, i) => blank(`menu-${i}`))] : []

    const isShifted = drawn.join() !== rowKeys.join()
    rowKeys = drawn
    // the row holding the ring went away (its press changed the screen): put the ring on the first row;
    // rows came or went above it: put the engine's focus back on the ring's row, so Enter presses what › marks
    if (e.props.isFocused && drawn.length && !drawn.includes(ring ?? '')) void ringTo($, drawn[0] ?? 'main')
    else if (e.props.isFocused && ring && isShifted) void ringTo($, ring)
    const barW = Math.max(4, W - m.count.length - 2)
    const cells = Array.from({ length: barW }, (_, i) => m.bar[Math.floor((i * m.bar.length) / barW)] ?? 'todo')
    const isAllDone = m.bar.length > 0 && m.bar.every(c => c === 'done')
    // runs of one kind, so a tick out of order still draws where it is
    const runs = cells.reduce<{ kind: string; n: number }[]>((out, kind) => (out.at(-1)?.kind === kind ? (out[out.length - 1] = { kind, n: (out.at(-1)?.n ?? 0) + 1 }, out) : [...out, { kind, n: 1 }]), [])
    const keys = !e.props.isFocused ? 'headroom · /headroom to use the keys' : m.card && v.card ? '↑↓ move · enter · esc closes it' : '↑↓ move · enter · esc back to chat'

    // two frames of fixed rows for this room: the frames never move, only the slots fill
    return (
      <Box flexDirection="column">
        <Box flexDirection="column" height={2 + 3 + upper.length} borderStyle="round" borderColor={ACCENT} paddingX={1}>
          {lr('zone', { left: m.scope, right: clipWord(m.where, W - m.scope.length - 2), color: ACCENT, bold: true, rightColor: MUTED })}
          {lr('name', { left: clipWord(m.ctx, W), bold: true })}
          <Text>
            {runs.map((r, i) => (
              <Text key={`bar${i}`} color={r.kind === 'todo' ? MUTED : isAllDone ? 'success' : ACCENT}>
                {(r.kind === 'done' ? '█' : r.kind === 'here' ? '▒' : '░').repeat(r.n)}
              </Text>
            ))}
            <Text bold>{`  ${m.count}`}</Text>
          </Text>
          {upperRows}
        </Box>
        <Box flexDirection="column" height={2 + 1 + lower.length + menuRows.length} borderStyle="round" borderColor={MUTED} paddingX={1}>
          {lr('all', { left: 'EVERYWHERE', right: open === undefined ? '' : `${open} chat${open === 1 ? '' : 's'} open`, bold: true, rightColor: MUTED })}
          {lowerRows}
          {menuRows}
        </Box>
        {L.tail ? (
          <Box flexDirection="column" paddingX={2}>
            <Text color={ACCENT}>{clip(v.fb, W) || ' '}</Text>
            <Text dimColor>{keys}</Text>
          </Box>
        ) : null}
      </Box>
    )
  })
}
