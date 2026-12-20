import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Milestone, Now, Today, View } from '../types'

// headroom 1.0: a read-only side pane. No keys, no buttons, nothing sends a prompt or starts a session.
// One header row (this chat's name, in its colour), then five outlined blocks, always in this order,
// each a fixed share of the rows under the header whatever they hold:
//   NOW 20 % · STEPS 20 % · MILESTONE 25 % · CHATS 20 % · TODAY 15 %
// Too much is cut with "+N more"; too little leaves air inside the frame. Below MIN_ROWS each block is
// one line: its title and its most telling value.
// Sources: NOW and STEPS, the agent's `now` tool (one file per chat); MILESTONE, `gh` on a slow poll with
// a cache on disk; CHATS, `claude agents --json`; TODAY, the activity log the bash hook writes.

type $ = EngineInterface
const PANE = 'headroom'
const COLUMNS = 42
const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const PAUSE = 15 * MIN // a break: 15 min with no prompts
const OLD = 7 * D // a chat blocked and untouched this long is old: dim, never waiting
const MUTED = 'inactive'
const FALLBACK = 'planMode' // the theme's teal, when the chat has no colour
// /color names, our own calmer shades of them
const SHADES: Record<string, string> = {
  red: '#f0716f', orange: '#f0935a', yellow: '#dfb54a', green: '#62cc82', cyan: '#56c7de', blue: '#6ea8fe', purple: '#b48cf2', pink: '#f083b6',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const EMPTY: View = { dir: '', cwd: '', sessionId: '', name: '', color: null, isBusy: false, now: null, milestone: null, ref: null, agents: null, today: null, lastStopAt: null, touched: {}, at: 0 }
const view = atom({ plugin: 'headroom', key: 'view' } as const, EMPTY, { shape: 'view-v1' })

// ---- drawing: lines of segments, a pure function of the view and the room ----

type Seg = { t: string; c?: string; dim?: boolean; bold?: boolean }
type Line = Seg[]
type Key = 'now' | 'steps' | 'mile' | 'chats' | 'today'
const ORDER: Key[] = ['now', 'steps', 'mile', 'chats', 'today']
const PCT: Record<Key, number> = { now: 30, steps: 20, mile: 15, chats: 20, today: 15 }
const TITLE: Record<Key, [string, string]> = {
  now: ['NOW', 'this chat'], steps: ['STEPS', 'this chat'], mile: ['MILESTONE', 'this project'], chats: ['CHATS', 'everywhere'], today: ['TODAY', 'everywhere'],
}

const len = (s: string) => [...s].length
const clip = (s: string, n: number) => (len(s) > n ? `${[...s].slice(0, Math.max(1, n - 1)).join('')}…` : s)
const pad = (s: string, n: number) => clip(s, n) + ' '.repeat(Math.max(0, n - len(clip(s, n))))
const width = (l: Line) => l.reduce((n, s) => n + len(s.t), 0)
// words to lines of at most n cells
function wrap(s: string, n: number): string[] {
  const out: string[] = []
  let line = ''
  for (const w of s.split(/\s+/).filter(Boolean)) {
    if (line && len(line) + 1 + len(w) > n) {
      out.push(line)
      line = clip(w, n)
    } else line = line ? `${line} ${w}` : clip(w, n)
  }
  return line ? [...out, line] : out
}
const ago = (ms: number) => (ms < H ? `${Math.max(1, Math.floor(ms / MIN))} min` : ms < D ? `${Math.floor(ms / H)} h` : `${Math.floor(ms / D)} d`)

// the rows each block gets: its share of the rows under the header
export function blockSizes(rows: number): number[] {
  const room = rows - 1
  let cum = 0
  let at = 0
  return ORDER.map(k => {
    cum += PCT[k]
    const end = Math.round((room * cum) / 100)
    const n = end - at
    at = end
    return n
  })
}
// the shortest room where every block keeps its frame (2 rows) and one line inside
export const MIN_ROWS = (() => {
  let r = 80
  while (blockSizes(r - 1).every(n => n >= 3)) r--
  return r
})()

export const chatColor = (name: string | null) => (name && SHADES[name]) || FALLBACK
// STEPS: the same hue, dimmed. The engine draws dimColor as plain grey, so the shade is mixed here: halfway to mid-grey
const dimmed = (c: string) =>
  c.startsWith("#") ? `#${[1, 3, 5].map(i => Math.round((parseInt(c.slice(i, i + 2), 16) + 128) / 2).toString(16).padStart(2, "0")).join("")}` : "#4f9188"

type Chat = { name: string; kind: 'here' | 'work' | 'idle' | 'waits' | 'old'; right: string }
function chatsOf(v: View): Chat[] {
  return (v.agents ?? []).map(a => {
    const touched = Math.max(a.startedAt ?? 0, v.touched[a.sessionId] ?? 0)
    const isBlocked = a.state === 'blocked' || a.status === 'waiting'
    if (a.sessionId === v.sessionId) return { name: a.name, kind: 'here', right: v.isBusy ? 'working' : 'your turn' }
    if (isBlocked && touched && v.at - touched >= OLD) return { name: a.name, kind: 'old', right: `old · ${MONTHS[new Date(touched).getMonth()]}` }
    if (isBlocked) return { name: a.name, kind: 'waits', right: 'waits on you' }
    if (a.status === 'busy' || a.state === 'working') return { name: a.name, kind: 'work', right: 'working' }
    return { name: a.name, kind: 'idle', right: 'idle' }
  })
}
const RANK = { here: 0, waits: 1, work: 2, idle: 3, old: 4 }
const GLYPH = { here: '●', waits: '●', work: '●', idle: '○', old: '·' }

// a progress bar, filled from the left by count: ▰ per filled item in its colour, ▱ for the rest; █░ scaled when the items do not fit
function bar(fills: [number, string][], total: number, room: number): Seg[] {
  if (!total || room < 1) return []
  const isFit = total <= room
  const n = isFit ? total : room
  const out: Seg[] = []
  let at = 0
  let sum = 0
  for (const [k, c] of fills) {
    sum += k
    const to = Math.round((n * sum) / total)
    if (to > at) out.push({ t: (isFit ? "▰" : "█").repeat(to - at), c })
    at = Math.max(at, to)
  }
  if (n > at) out.push({ t: (isFit ? "▱" : "░").repeat(n - at), c: MUTED })
  return out
}

// one: the line a block shows when it has a single row, when that is not its first head line
type Content = { short: string; head: Line[]; list: Line[]; start: number; one?: Line }

function content(k: Key, v: View, cw: number, accent: string): Content {
  const lr = (l: string, r: string, lc: Partial<Seg> = {}, rc: Partial<Seg> = { c: MUTED }): Line =>
    r ? [{ t: pad(l, cw - len(r) - 1), ...lc }, { t: ` ${r}`, ...rc }] : [{ t: clip(l, cw), ...lc }]
  const quiet = (s: string): Line[] => wrap(s, cw).map(t => [{ t, c: MUTED }])
  const mine = !v.isBusy
  if (k === 'now') {
    const turn = mine ? 'Your move' : 'Claude is working'
    const n = v.now
    const head: Line[] = [[{ t: turn, c: accent, bold: true }]]
    if (!n) return { short: `${turn} · nothing noted yet`, head: [...head, ...quiet("nothing noted yet")], list: [], start: 0 }
    const main = mine ? n.next || n.now : n.now || n.next
    for (const t of wrap(main ?? '', cw).slice(0, 2)) head.push([{ t, bold: true }])
    const then = mine ? (v.lastStopAt ? `Claude finished ${ago(Math.max(0, v.at - v.lastStopAt))} ago` : '') : n.next ? `then you: ${n.next}` : ''
    if (then) head.push([{ t: clip(then, cw), c: MUTED }])
    return { short: clip(main || turn, 40), head, list: [], start: 0 }
  }
  if (k === 'steps') {
    const steps = v.now?.steps ?? []
    if (!steps.length) return { short: 'no steps yet', head: quiet("no steps yet"), list: [], start: 0 }
    const count = (s: string) => steps.filter(x => x.state === s).length
    const label = [count('done') && `${count('done')} done`, count('doing') && `${count('doing')} now`, count('planned') && `${count('planned')} next`].filter(Boolean).join(' · ')
    const mark = (s: string): Seg => (s === 'done' ? { t: '✓', c: MUTED } : s === 'doing' ? { t: '●', c: accent, bold: true } : { t: '○' })
    const strip = bar([[count("done"), dimmed(accent)], [count("doing"), accent]], steps.length, cw - len(label) - 2)
    const used = width(strip)
    return {
      short: label,
      head: [[...strip, { t: ' '.repeat(Math.max(0, cw - used - len(label))) }, { t: label, c: MUTED }]],
      list: steps.map(s => [mark(s.state), { t: clip(` ${s.t}`, cw - 1), ...(s.state === 'doing' ? { bold: true } : s.state === 'done' ? { c: MUTED } : {}) }]),
      start: Math.max(0, steps.findIndex(s => s.state !== 'done')),
    }
  }
  if (k === 'mile') {
    const m = v.milestone
    if (!v.ref) return { short: "no milestone yet", head: quiet("no milestone yet"), list: [], start: 0 }
    if (!m) return { short: v.ref, head: quiet(`Reading ${v.ref} from GitHub…`), list: [], start: 0 }
    const total = m.items.length
    const done = m.items.filter(i => i.closed).length
    const label = total ? `${done} of ${total} closed` : 'no tickets yet'
    const room = cw - len(label) - 2
    const cells = bar([[done, "suggestion"]], total, room)
    const used = width(cells)
    return {
      short: label,
      head: [[{ t: clip(m.title, cw), bold: true }], [...cells, { t: ' '.repeat(Math.max(0, cw - used - len(label))) }, { t: label, bold: true }]],
      one: [...cells, { t: " ".repeat(Math.max(0, cw - used - len(label))) }, { t: label, bold: true }],
      list: m.items.map(it => lr(`${it.closed ? '✓' : '○'} ${it.t}`, it.kind, it.closed ? { c: MUTED } : {})),
      start: Math.max(0, m.items.findIndex(i => !i.closed)),
    }
  }
  if (k === 'chats') {
    if (!v.agents) return { short: 'reading…', head: quiet('Reading your chats…'), list: [], start: 0 }
    const chats = chatsOf(v).sort((a, b) => RANK[a.kind] - RANK[b.kind])
    const label = `${chats.length} chat${chats.length === 1 ? '' : 's'}`
    const fit = Math.max(0, Math.floor((cw - len(label)) / 2))
    const tone = (c: Chat): Partial<Seg> => (c.kind === 'here' ? { c: accent, bold: true } : c.kind === 'idle' || c.kind === 'old' ? { c: MUTED } : {})
    const strip: Seg[] = chats.slice(0, fit).flatMap((c, i) => [...(i ? [{ t: ' ' }] : []), { t: GLYPH[c.kind], ...tone(c) }])
    const waits = chats.filter(c => c.kind === 'waits' || (c.kind === 'here' && !v.isBusy))
    const say = !waits.length ? 'nothing is waiting on you' : waits.length === 1 ? `one chat waits on you: ${waits[0]?.kind === 'here' ? 'this one' : waits[0]?.name}` : `${waits.length} chats wait on you`
    return {
      short: waits.length ? `${label} · ${waits.length} wait${waits.length === 1 ? 's' : ''}` : `${label} · nothing waits`,
      head: [[...strip, { t: ' '.repeat(Math.max(1, cw - width(strip) - len(label))) }, { t: label, c: MUTED }], [{ t: clip(say, cw) }]],
      list: chats.map(c => lr(`${GLYPH[c.kind]} ${c.name}`, c.right, tone(c), c.kind === 'here' ? { c: accent } : { c: MUTED })),
      start: 0,
    }
  }
  const t = v.today
  const pause = !t || t.sincePauseMs === null ? '—' : t.sincePauseMs < 0 ? 'on a pause' : ago(t.sincePauseMs)
  return {
    short: t ? `${t.prompts} prompts · ${t.turns} turns` : '—',
    head: [lr('since last pause', pause, {}, {}), lr('prompts today', String(t?.prompts ?? '—'), {}, {}), lr('Claude turns finished', String(t?.turns ?? '—'), {}, {}), lr('chats you touched', String(t?.chats ?? '—'), {}, {})],
    list: [],
    start: 0,
  }
}

// one block in exactly n rows: a frame in the block's colour, its title set into the top border
function block(k: Key, n: number, v: View, w: number, accent: string): Line[] {
  const cw = w - 4
  const c = content(k, v, cw, accent)
  const frame: Partial<Seg> = k === 'now' ? { c: accent } : k === "steps" ? { c: dimmed(accent) } : k === 'mile' ? { c: 'suggestion' } : k === 'today' ? { c: MUTED } : {}
  const room = n - 2
  const all = [...c.head, ...c.list]
  let lines: Line[]
  if (all.length <= room) lines = room >= all.length + 2 ? [[], ...all] : all
  // two rows or fewer: no row spent on "+N more", the head and then the current item
  else if (room === 1 && c.one) lines = [c.one]
  else if (room <= 2) lines = [...c.head, ...c.list.slice(c.start)].slice(0, room)
  else {
    const keep = Math.min(c.head.length, room - 1)
    const rest = room - 1 - keep
    const from = Math.max(0, Math.min(c.start, c.list.length - rest))
    const shown = c.list.slice(from, from + rest)
    lines = [...c.head.slice(0, keep), ...shown, [{ t: `+${all.length - keep - shown.length} more`, c: MUTED }]]
  }
  while (lines.length < room) lines.push([])
  const [title, scope] = TITLE[k]
  const right = clip(scope, Math.max(0, w - len(title) - 9))
  return [
    [{ t: '╭─ ', ...frame }, { t: title, ...frame, bold: true }, { t: ` ${'─'.repeat(Math.max(1, w - 8 - len(title) - len(right)))} `, ...frame }, { t: right, c: MUTED }, { t: ' ─╮', ...frame }],
    ...lines.map(l => [{ t: '│ ', ...frame }, ...l, { t: ' '.repeat(Math.max(0, cw - width(l))) }, { t: ' │', ...frame }]),
    [{ t: `╰${'─'.repeat(w - 2)}╯`, ...frame }],
  ]
}

export function paneLines(v: View, rows: number, w: number): Line[] {
  const accent = chatColor(v.color)
  const name: Line = [{ t: clip(v.name || v.cwd.split('/').filter(Boolean).at(-1) || 'this chat', w), c: accent, bold: true }]
  if (rows < MIN_ROWS)
    return [
      name,
      ...ORDER.map(k => {
        const frame = k === "now" ? accent : k === "steps" ? dimmed(accent) : k === 'mile' ? 'suggestion' : k === 'today' ? MUTED : undefined
        return [{ t: pad(TITLE[k][0], 11), c: frame, bold: true }, { t: clip(content(k, v, w - 11, accent).short, w - 11) }]
      }),
    ].slice(0, Math.max(1, rows))
  const sizes = blockSizes(rows)
  return [name, ...ORDER.flatMap((k, i) => block(k, sizes[i] ?? 3, v, w, accent))]
}

// the quiet line under the prompt when the window is too narrow for the pane
export function statusLine(v: View): string {
  const n = v.now
  const what = v.isBusy ? n?.now || 'Claude is working' : n?.next ? `your move: ${n.next}` : 'your move'
  return `headroom · ${what} · /headroom opens the pane`
}

// ---- reading the disk ----

const readJson = async ($: $, path: string): Promise<any> => {
  try {
    return JSON.parse(await $.fs.read(path))
  } catch {
    return null
  }
}
const safe = (s: string) => s.replace(/[^\w.-]/g, '_')
const nowPath = (v: View) => `${v.dir}/now/${safe(v.sessionId)}.json`
const milestonesPath = (v: View) => `${v.dir}/milestones.json`
const cachePath = (v: View, ref: string) => `${v.dir}/cache/${safe(ref)}.json`
type Row = { t: number; event: string; session_id?: string }

async function load($: $): Promise<void> {
  const v = await read($, view)
  if (!v.dir) return
  const at = Math.floor((await $.clock.now()) / MIN) * MIN
  const raw = v.sessionId ? await readJson($, nowPath(v)) : null
  const now: Now | null = raw && typeof raw === 'object' ? { now: str(raw.now), next: str(raw.next), steps: Array.isArray(raw.steps) ? raw.steps.filter(okStep) : [] } : null
  const ref: string | null = str((await readJson($, milestonesPath(v)))?.[v.cwd]) || null
  const cached = ref ? await readJson($, cachePath(v, ref)) : null
  const milestone: Milestone | null = cached && typeof cached.title === 'string' && Array.isArray(cached.items) ? cached : null
  // ponytail: reads the last 256 KB of the log, days of work; enough for today
  const log = `${v.dir}/activity.jsonl`
  const size = await $.fs.stat(log).then(s => s.size).catch(() => 0)
  const text = size ? await $.fs.read(log, { offset: Math.max(0, size - 262_144) }).catch(() => '') : ''
  const rows: Row[] = text.split('\n').flatMap(line => {
    try {
      const r = JSON.parse(line)
      const t = Date.parse(r?.ts)
      return t ? [{ t, event: String(r.event), session_id: r.session_id }] : []
    } catch {
      return []
    }
  })
  const touched: Record<string, number> = {}
  for (const r of rows) if (r.session_id) touched[r.session_id] = r.t
  const lastStopAt = rows.findLast(r => r.event === 'Stop' && r.session_id === v.sessionId)?.t ?? null
  const next = { now, ref, milestone: ref && milestone?.ref === ref ? milestone : null, today: countToday(rows, at), touched, lastStopAt, at }
  const old = { now: v.now, ref: v.ref, milestone: v.milestone, today: v.today, touched: v.touched, lastStopAt: v.lastStopAt, at: v.at }
  if (JSON.stringify(next) !== JSON.stringify(old)) await update($, view, o => ({ ...o, ...next }))
}
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const okStep = (s: any) => typeof s?.t === 'string' && ['done', 'doing', 'planned'].includes(s.state)

// only what the log holds: no streaks, no targets
export function countToday(rows: Row[], now: number): Today | null {
  if (!rows.length) return null
  const day = (t: number) => new Date(t).toDateString()
  const today = rows.filter(r => day(r.t) === day(now))
  const prompts = rows.filter(r => r.event === 'UserPromptSubmit')
  let sincePauseMs: number | null = null
  const last = prompts.at(-1)?.t
  if (last !== undefined) {
    let i = prompts.length - 1
    while (i > 0 && (prompts[i]?.t ?? 0) - (prompts[i - 1]?.t ?? 0) < PAUSE) i--
    sincePauseMs = now - last >= PAUSE ? -1 : Math.max(0, now - (prompts[i]?.t ?? now))
  }
  return {
    prompts: today.filter(r => r.event === 'UserPromptSubmit').length,
    turns: today.filter(r => r.event === 'Stop').length,
    chats: new Set(today.filter(r => r.event === 'UserPromptSubmit').map(r => r.session_id)).size,
    sincePauseMs,
  }
}

// `claude agents --json`: every chat, this one's name (it follows /rename) and nothing else
async function refreshAgents($: $) {
  try {
    const { exitCode, stdout } = await $.process.run(['claude', 'agents', '--json'], { timeoutMs: 15_000 })
    const list = exitCode === 0 ? JSON.parse(stdout) : null
    if (!Array.isArray(list)) return
    const agents: Agent[] = list.map((a: any) => ({
      sessionId: String(a.sessionId ?? ''), name: String(a.name ?? a.id ?? '?'), state: a.state, status: a.status, startedAt: Number(a.startedAt) || null,
    }))
    const v = await read($, view)
    const name = agents.find(a => a.sessionId === v.sessionId)?.name ?? v.name
    if (JSON.stringify([agents, name]) !== JSON.stringify([v.agents, v.name])) await update($, view, o => ({ ...o, agents, name }))
  } catch {}
}

// the chat's colour: the last {"type":"agent-color"} row of its transcript (written by /color).
// ponytail: reads the transcript's last 4 MB; the row is written again as the chat goes on
async function refreshColor($: $) {
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return
    const size = await $.fs.stat(transcriptPath).then(s => s.size)
    const text = await $.fs.read(transcriptPath, { offset: Math.max(0, size - 4_194_304) })
    const hits = [...text.matchAll(/"type":"agent-color","agentColor":"([a-z]+)"/g)]
    const color = hits.at(-1)?.[1] ?? null
    if (color !== (await read($, view)).color) await update($, view, o => ({ ...o, color }))
  } catch {}
}

// the milestone: the map issue and its sub-issues, from gh, cached on disk for every chat in the project
async function refreshMilestone($: $, force = false) {
  const v = await read($, view)
  const ref = v.ref
  const m = ref?.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/)
  if (!ref || !m) return
  const cached = await readJson($, cachePath(v, ref))
  if (!force && cached && (await $.clock.now()) - Date.parse(cached.at) < 5 * MIN) return
  const gh = async (path: string) => {
    const r = await $.process.run(['gh', 'api', path], { timeoutMs: 30_000 })
    return r.exitCode === 0 ? JSON.parse(r.stdout) : null
  }
  try {
    const issue = await gh(`repos/${m[1]}/issues/${m[2]}`)
    const subs = await gh(`repos/${m[1]}/issues/${m[2]}/sub_issues?per_page=100`)
    if (!issue || !Array.isArray(subs)) return
    const kind = (labels: any[]) => {
      const l = (labels ?? []).map((x: any) => String(x?.name ?? ''))
      return l.includes('research') ? 'research' : l.includes('grilling') ? 'decide' : l.includes('task') ? 'build' : ''
    }
    const short = (t: string) => String(t ?? '').split(' — ')[0] ?? ''
    const ms: Milestone = {
      ref, title: short(issue.title), at: new Date(await $.clock.now()).toISOString(),
      items: subs.map((s: any) => ({ t: short(s.title), closed: s.state === 'closed', kind: kind(s.labels) })),
    }
    await $.fs.write(cachePath(v, ref), JSON.stringify(ms, null, 2) + '\n')
    await load($)
  } catch {}
}

// the `now` tool: the agent notes what it does, your next step and the steps, for this chat only
async function onNow($: $, call: object): Promise<any> {
  const e: { now?: unknown; next?: unknown; steps?: unknown; milestone?: unknown } = call
  const v = await read($, view)
  if (!v.dir || !v.sessionId) return { deny: 'headroom is not set up in this session' }
  const steps = Array.isArray(e.steps) ? e.steps.filter(okStep).map((s: any) => ({ t: clip(s.t.trim(), 60), state: s.state })) : undefined
  if (e.steps !== undefined && !steps) return { deny: 'steps: a list of {t, state: done|doing|planned}' }
  const old = (await readJson($, nowPath(v))) ?? {}
  const note = {
    now: typeof e.now === 'string' ? clip(e.now.trim(), 160) : old.now ?? '',
    next: typeof e.next === 'string' ? clip(e.next.trim(), 160) : old.next ?? '',
    steps: steps ?? old.steps ?? [],
    at: new Date(await $.clock.now()).toISOString(),
  }
  await $.fs.write(nowPath(v), JSON.stringify(note, null, 2) + '\n')
  let said = 'Noted. The pane shows it.'
  if (typeof e.milestone === 'string' && e.milestone.trim()) {
    const ref = e.milestone.trim().replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+).*$/, '$1#$2')
    if (!/^[\w.-]+\/[\w.-]+#\d+$/.test(ref)) return { deny: 'milestone: owner/repo#number or the issue URL' }
    const map = (await readJson($, milestonesPath(v))) ?? {}
    await $.fs.write(milestonesPath(v), JSON.stringify({ ...map, [v.cwd]: ref }, null, 2) + '\n')
    said += ` Milestone for ${v.cwd}: ${ref}.`
  }
  await load($)
  if (typeof e.milestone === 'string') void refreshMilestone($, true)
  return { result: 'saved', content: [{ type: 'text', text: said }] }
}

// ---- wiring ----

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({ name: 'headroom', description: 'Open the headroom pane', immediate: true })
    if (!e.isInteractive) return result
    const home = (await $.env.get('HOME')) ?? ''
    const dir = (await $.env.get('HEADROOM_DIR')) ?? `${home}/.claude/headroom`
    const sessionId = await $.session.id().catch(() => '')
    const isBusy = (await $.session.info().catch(() => null))?.state?.status === 'busy'
    await update($, view, o => ({ ...o, dir, cwd: e.cwd, sessionId, isBusy }))
    await $.tool
      .register({
        name: 'now',
        description:
          'headroom: note for the side pane what you are doing now, the owner’s next step, and the steps of the work. Call it whenever the step or the next action changes; no ceremony. ' +
          'now: what you are doing, a few plain words. next: the one next action for the owner, under 2 minutes. ' +
          'steps: the whole list each time, [{t, state: done|doing|planned}], t up to 40 chars. ' +
          'milestone: once per project, the map issue the project works toward, owner/repo#number. Every field is optional; an omitted one keeps its value.',
        inputSchema: {
          type: 'object',
          properties: {
            now: { type: 'string' },
            next: { type: 'string' },
            steps: { type: 'array', items: { type: 'object', properties: { t: { type: 'string' }, state: { enum: ['done', 'doing', 'planned'] } }, required: ['t', 'state'] } },
            milestone: { type: 'string' },
          },
        },
        isDeferred: false,
      })
      .catch(err => $.ui.log(`headroom: ${err}`, { to: 'debug' }))
    let polls = 0
    // ponytail: the API has no file watch: the files every 2 s, chats and colour every 30 s, gh every 5 min (cached)
    $.clock.every(2000, async () => {
      await load($)
      polls++
      if (polls % 15 === 0) await Promise.all([refreshAgents($), refreshColor($)])
      if (polls % 150 === 0) await refreshMilestone($)
    })
    await load($)
    void Promise.all([refreshAgents($), refreshColor($), refreshMilestone($)])
    void $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS })
    return result
  })

  // whose turn it is: the session's own state, the words `claude agents` prints
  on('session.state', async ($, e, next) => {
    const result = await next(e)
    const isBusy = e.status === 'busy'
    if ((await read($, view)).isBusy !== isBusy) await update($, view, o => ({ ...o, isBusy }))
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'headroom' }, async $ => {
    await $.ui.open({ id: PANE, title: 'headroom', columns: COLUMNS })
    return { text: 'headroom pane open' }
  })

  // typed loosely: the tool is the plugin's own, so the built types do not list its name until it has loaded once
  const nowTool: any = 'mcp__headroom__now'
  on('tool.run', { tool: nowTool }, onNow).catch(() => ({ deny: 'headroom: the note was not saved' }))

  // the quiet line under the prompt, only while the pane is not seated (a window under 144 columns)
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const rest = await next(e)
    const v = await read($, view)
    if (!v.dir || e.props.maxRows < (e.props.text ? 2 : 1)) return rest
    if ((await $.ui.panes().catch(() => [])).some(p => p.id === PANE && p.isPlaced)) return rest
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        <Text dimColor>{clip(statusLine(v), Math.max(20, e.props.columns - 2))}</Text>
        {rest}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const v = await read($, view)
    const lines = paneLines(v, e.props.scroll?.bodyRows ?? 40, Math.max(24, (e.props.bodyColumns ?? COLUMNS) - 1))
    return (
      <Box flexDirection="column">
        {lines.map((l, i) => (
          <Text key={`l${i}`} wrap="truncate-end">
            {l.length ? l.map((s, j) => <Text key={`s${j}`} color={s.c} dimColor={s.dim} bold={s.bold}>{s.t}</Text>) : ' '}
          </Text>
        ))}
      </Box>
    )
  })
}
