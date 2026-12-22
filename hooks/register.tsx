import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Milestone, Note, Now, View } from '../types'

// headroom 1.0: a read-only side pane. No keys, no buttons, nothing sends a prompt or starts a session.
// One header row (this chat's name, in its colour), then four outlined blocks, broad to narrow, so NOW sits
// nearest the prompt, each a fixed share of the rows under the header whatever they hold:
//   CHATS 35 % · MILESTONE 20 % · STEPS 20 % · NOW 25 %
// Too much is cut with "+N more"; too little leaves air inside the frame. Below MIN_ROWS each block is
// one line: its title and its most telling value.
// Sources: NOW and STEPS, the agent's `now` tool (one file per chat, which also ties the chat to a milestone
// and a ticket); MILESTONE, `gh` on a slow poll with a cache on disk; CHATS, `claude agents --json` and every
// chat's note. The activity log gives "Claude finished N min ago" and when a chat was last touched.

type $ = EngineInterface
const PANE = 'headroom'
const COLUMNS = 42
const MIN = 60_000
const H = 60 * MIN
const D = 24 * H
const OLD = 7 * D // a chat blocked and untouched this long is old: dim, never waiting
const MUTED = 'inactive'
const FALLBACK = 'planMode' // the theme's teal, when the chat has no colour
// /color names, our own calmer shades of them
const SHADES: Record<string, string> = {
  red: '#f0716f', orange: '#f0935a', yellow: '#dfb54a', green: '#62cc82', cyan: '#56c7de', blue: '#6ea8fe', purple: '#b48cf2', pink: '#f083b6',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const EMPTY: View = { dir: '', cwd: '', sessionId: '', name: '', color: null, colors: {}, isBusy: false, now: null, milestone: null, ref: null, folders: {}, agents: null, notes: {}, lastStopAt: null, touched: {}, at: 0 }
const view = atom({ plugin: 'headroom', key: 'view' } as const, EMPTY, { shape: 'view-v3' })

// ---- drawing: lines of segments, a pure function of the view and the room ----

type Seg = { t: string; c?: string; dim?: boolean; bold?: boolean; href?: string }
type Line = Seg[]
type Key = 'now' | 'steps' | 'mile' | 'chats'
const ORDER: Key[] = ['chats', 'mile', 'steps', 'now']
const PCT: Record<Key, number> = { now: 25, steps: 20, mile: 20, chats: 35 }
const TITLE: Record<Key, [string, string]> = { now: ['NOW', 'this chat'], steps: ['STEPS', 'this chat'], mile: ['MILESTONE', 'this project'], chats: ['CHATS', 'everywhere'] }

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
  c.startsWith('#') ? `#${[1, 3, 5].map(i => Math.round((parseInt(c.slice(i, i + 2), 16) + 128) / 2).toString(16).padStart(2, '0')).join('')}` : '#4f9188'

// a progress bar, filled from the left by count: ▰ per filled item in its colour, ▱ for the rest; one cell
// per item up to `room`, scaled down to `room` cells beyond it, still ▰▱
function bar(fills: [number, string][], total: number, room: number): Seg[] {
  if (!total || room < 1) return []
  const n = Math.min(total, room)
  const out: Seg[] = []
  let at = 0
  let sum = 0
  for (const [k, c] of fills) {
    sum += k
    const to = Math.round((n * sum) / total)
    if (to > at) out.push({ t: '▰'.repeat(to - at), c })
    at = Math.max(at, to)
  }
  if (n > at) out.push({ t: '▱'.repeat(n - at), c: MUTED })
  return out
}

type Kind = 'here' | 'waits' | 'work' | 'idle' | 'old'
type Chat = { name: string; kind: Kind; note: Note | undefined; group: 'mile' | 'none' | 'away'; color: string | undefined }
const RANK = { here: 0, waits: 1, work: 2, idle: 3, old: 4 }
// state is the mark and the tone alone: this chat ● in its colour, the one waiting on you ◉ bold, working ●, idle ○ and old · dimmed
// this chat is ▸ (the mark MILESTONE gives this chat's ticket) in bold, since other chats now wear their colours too
const DOT = { here: '▸', waits: '◉', work: '●', idle: '○', old: '·' }
const BAR = 10 // CHATS bars: one column, one width
// a link is one ↗ cell after an issue's "#N": the terminal underlines every OSC 8 cell it draws (the pane
// adds no underline), so only the arrow is linked and the number stays plain
const go = (href: string | undefined): Seg => ({ t: '↗', c: MUTED, href })
// the issue's page, for a link; no URL text is drawn
const issueUrl = (ref: string | null, n?: number) => {
  const m = ref?.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/)
  return m ? `https://github.com/${m[1]}/issues/${n ?? m[2]}` : undefined
}
// a worktree under the project folder counts as the same folder
const isNear = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

function chatsOf(v: View): Chat[] {
  return (v.agents ?? [])
    .map(a => {
      const touched = Math.max(a.startedAt ?? 0, v.touched[a.sessionId] ?? 0)
      const isBlocked = a.state === 'blocked' || a.status === 'waiting'
      const kind: Kind =
        a.sessionId === v.sessionId ? 'here' : isBlocked && touched && v.at - touched >= OLD ? 'old' : isBlocked ? 'waits' : a.status === 'busy' || a.state === 'working' ? 'work' : 'idle'
      const note = v.notes[a.sessionId]
      const ref = note?.ref || v.folders[a.cwd] || ''
      // ponytail: a chat in this folder on another milestone is listed under "no milestone"; one group per milestone if that ever happens
      const group = v.ref && ref === v.ref ? 'mile' : isNear(a.cwd, v.cwd) ? 'none' : 'away'
      return { name: a.name, kind, note, group, color: SHADES[v.colors[a.sessionId] ?? ''] } as Chat
    })
    .sort((a, b) => RANK[a.kind] - RANK[b.kind])
}

// one block's words: `head` sits right under the title, then a ├──┤ rule, then `list`, cut from `start`
type Content = { short: string; head: Line[]; list: Line[]; start: number }

function content(k: Key, v: View, cw: number, accent: string): Content {
  const quiet = (s: string): Line[] => [[{ t: clip(s, cw), c: MUTED }]]
  const mine = !v.isBusy
  const m = v.milestone
  const ticket = v.now?.ticket
  if (k === 'now') {
    const turn = mine ? 'Your move' : 'Claude is working'
    const n = v.now
    const head: Line[] = [[{ t: turn, c: accent, bold: true }]]
    const main = mine ? n?.next || n?.now : n?.now || n?.next
    if (!main) return { short: `${turn} · nothing noted yet`, head: [...head, ...quiet('nothing noted yet')], list: [], start: 0 }
    for (const t of wrap(main, cw).slice(0, 2)) head.push([{ t, bold: true }])
    const then = mine ? (v.lastStopAt ? `Claude finished ${ago(Math.max(0, v.at - v.lastStopAt))} ago` : '') : n?.next ? `then you: ${n.next}` : ''
    if (then) head.push([{ t: clip(then, cw), c: MUTED }])
    return { short: clip(main, 40), head, list: [], start: 0 }
  }
  if (k === 'steps') {
    const steps = v.now?.steps ?? []
    if (!steps.length) return { short: 'no steps yet', head: quiet('no steps yet'), list: [], start: 0 }
    const count = (s: string) => steps.filter(x => x.state === s).length
    const tail = `${count('done')}/${steps.length}`
    const cells = bar([[count('done'), dimmed(accent)], [count('doing'), accent]], steps.length, BAR)
    // what comes after: the first planned step (the doing one is already marked in the list)
    const after = steps.find(s => s.state === 'planned')?.t
    const free = cw - width(cells) - 2 - len(tail)
    const rest: Line = after && free > 10 ? [{ t: ' · next: ', c: MUTED }, { t: clip(after, free - 9) }] : [{ t: ' steps', c: MUTED }]
    const title = m?.items.find(it => it.n === ticket)?.t
    const href = issueUrl(v.ref, ticket)
    const tie: Line = ticket ? [{ t: 'for ', c: MUTED }, { t: `#${ticket}`, c: accent, bold: true }, go(href), { t: clip(title ? ` ${title}` : '', cw - 6 - len(String(ticket))) }] : quiet('not tied to a ticket')[0] ?? []
    const mark = (s: string): Seg => (s === 'done' ? { t: '✓', c: MUTED } : s === 'doing' ? { t: '●', c: accent, bold: true } : { t: '○' })
    return {
      short: `${tail}${after ? ` · next: ${after}` : ' steps'}`,
      head: [[...cells, { t: '  ' }, { t: tail, bold: true }, ...rest], tie],
      list: steps.map(s => [mark(s.state), { t: clip(` ${s.t}`, cw - 1), ...(s.state === 'doing' ? { bold: true } : s.state === 'done' ? { c: MUTED } : {}) }]),
      start: Math.max(0, steps.findIndex(s => s.state !== 'done')),
    }
  }
  if (k === 'mile') {
    if (!v.ref) return { short: 'no milestone yet', head: quiet('no milestone yet'), list: [], start: 0 }
    if (!m) return { short: v.ref, head: quiet(`reading ${v.ref}…`), list: [], start: 0 }
    const total = m.items.length
    const done = m.items.filter(i => i.closed).length
    // only "#N" is a link, never a title: a terminal underlines every linked cell
    const mapN = `#${v.ref.split('#')[1]}↗` // its width; drawn as the number then go()
    const wide = len(mapN) + 1 + len(m.title) + 1 + Math.min(total, 10) + len(` ${done}/${total} tickets`) <= cw
    const tail = total ? [{ t: ` ${done}/${total}`, bold: true }, ...(wide ? [{ t: ' tickets', c: MUTED }] : [])] : [{ t: ' no tickets yet', c: MUTED }]
    const name = clip(m.title, Math.max(8, cw - len(mapN) - 1 - width(tail) - Math.min(total, 10) - 1))
    const cells = bar([[done, 'suggestion']], total, cw - len(mapN) - 1 - len(name) - 1 - width(tail))
    const at = m.items.findIndex(i => i.n === ticket)
    // next: the map's own frontier (first open, unblocked, unclaimed sub-issue), only when the map states one
    const nx = m.items.find(i => i.n === m.next)
    const head: Line[] = [[{ t: mapN.slice(0, -1), c: 'suggestion' }, go(issueUrl(v.ref)), { t: ` ${name} `, bold: true }, ...cells, ...tail]]
    if (nx) head.push([{ t: 'next: ', c: MUTED }, { t: `#${nx.n}`, bold: true }, go(issueUrl(v.ref, nx.n)), { t: clip(` ${nx.t}`, cw - 8 - len(String(nx.n))) }])
    // a ticket row: mark, its number (the link), the title in the cells left, the kind on the right
    const ticketRow = (it: Milestone['items'][number]): Line => {
      const tone: Partial<Seg> = it.n === ticket ? { c: accent, bold: true } : it.closed ? { c: MUTED } : {}
      const num = `#${it.n}`
      const kind = it.kind ? ` ${it.kind}` : ''
      return [{ t: `${it.n === ticket ? '▸' : it.closed ? '✓' : '○'} `, ...tone }, { t: num, ...tone }, go(issueUrl(v.ref, it.n)), { t: pad(` ${it.t}`, cw - 3 - len(num) - len(kind)), ...tone }, { t: kind, c: MUTED }]
    }
    return {
      short: total ? `${done}/${total} tickets${nx ? ` · next #${nx.n}` : ''}` : 'no tickets yet',
      head,
      list: m.items.map(ticketRow),
      start: at >= 0 ? at : nx ? m.items.indexOf(nx) : Math.max(0, m.items.findIndex(i => !i.closed)),
    }
  }
  if (!v.agents) return { short: 'reading…', head: quiet('reading your chats…'), list: [], start: 0 }
  const chats = chatsOf(v)
  const waits = chats.filter(c => c.kind === 'waits' || (c.kind === 'here' && mine)).length
  const day = (t: number) => new Date(t).toDateString()
  const closed = m ? m.items.filter(i => i.closedAt && day(Date.parse(i.closedAt)) === day(v.at)).length : null
  const head: Line = [...(waits ? [{ t: String(waits), bold: true }, { t: ' waits' }] : [{ t: 'nothing waits', c: MUTED }])]
  if (closed !== null) head.push({ t: ' · ', c: MUTED }, { t: String(closed), bold: true }, { t: ` ticket${closed === 1 ? '' : 's'} closed today` })
  // one chat in one row: mark, name (and its ticket when a cell is free), its own bar on a shared column
  const row = (c: Chat, w: number): Line => {
    const s = c.note
    const isDim = c.kind === 'idle' || c.kind === 'old'
    // the chat's own /color; idle and old dim it (plain grey without one)
    const hue = c.kind === 'here' ? accent : isDim ? (c.color ? dimmed(c.color) : MUTED) : c.color
    const tone: Partial<Seg> = { c: hue, bold: c.kind === 'here' || c.kind === 'waits' }
    const nameW = w - 2 - 1 - BAR
    const tag = c.note?.ticket ? `#${c.note.ticket}` : ''
    // the tag when it fits, its ↗ link only when that fits too
    const isTag = tag && len(c.name) + 1 + len(tag) <= nameW
    const isGo = isTag && len(c.name) + 2 + len(tag) <= nameW
    const label: Line = isTag
      ? [{ t: `${c.name} `, ...tone }, { t: tag, ...tone }, ...(isGo ? [go(issueUrl(s?.ref || v.ref, c.note?.ticket))] : []), { t: `${' '.repeat(nameW - len(c.name) - 1 - len(tag) - (isGo ? 1 : 0))} ` }]
      : [{ t: `${pad(c.name, nameW)} `, ...tone }]
    const cells: Line = s?.total
      ? bar(c.kind === 'here' ? [[s.done, dimmed(accent)], [s.doing, accent]] : [[s.done + s.doing, hue ?? 'text']], s.total, BAR)
      : [{ t: 'no steps', c: MUTED }]
    return [{ t: `${DOT[c.kind]} `, ...tone }, ...label, ...cells, { t: ' '.repeat(BAR - width(cells)) }]
  }
  const groups: [Chat['group'], string, string][] = [['mile', m?.title ?? v.ref ?? '', 'suggestion'], ['none', 'no milestone', MUTED], ['away', 'other folders', MUTED]]
  const list = groups.flatMap(([g, title, c]) => {
    const kids = chats.filter(x => x.group === g)
    return kids.length ? [[{ t: clip(title, cw), c, bold: true }], ...kids.map((x, i) => [{ t: i === kids.length - 1 ? '└ ' : '├ ', c: MUTED }, ...row(x, cw - 2)])] : []
  })
  return { short: `${chats.length} chats · ${waits ? `${waits} waits` : 'nothing waits'}`, head: [head], list, start: 0 }
}

// one block in exactly n rows: a frame in the block's colour, its title set into the top border; the head
// right under it, a ├──┤ rule when there is room, the list cut with "+N more", spare rows as air at the bottom
function block(k: Key, n: number, v: View, w: number, accent: string): Line[] {
  const cw = w - 4
  const c = content(k, v, cw, accent)
  const frame: Partial<Seg> = k === 'now' ? { c: accent } : k === 'steps' ? { c: dimmed(accent) } : k === 'mile' ? { c: 'suggestion' } : {}
  const inner = n - 2
  // tight: the head's first line, then one list row before its later lines
  const head = c.list.length ? c.head.slice(0, Math.max(1, inner - 1)) : c.head
  const isSplit = head.length && c.list.length && inner >= head.length + 3
  const top: (Line | 'rule')[] = isSplit ? [...head, 'rule'] : head
  const room = inner - top.length
  let body = c.list
  if (c.list.length > room) {
    const rest = Math.max(0, room - 1)
    const from = Math.max(0, Math.min(c.start, c.list.length - rest))
    // one row: the row that matters (this chat's ticket, the next one, the current step), no "+N more"
    body = room === 1 ? c.list.slice(c.start, c.start + 1) : room > 1 ? [...c.list.slice(from, from + rest), [{ t: `+${c.list.length - rest} more`, c: MUTED }]] : []
  }
  const rows = [...top, ...body].slice(0, inner)
  while (rows.length < inner) rows.push([])
  const [title, scope] = TITLE[k]
  const right = clip(scope, Math.max(0, w - len(title) - 9))
  return [
    [{ t: '╭─ ', ...frame }, { t: title, ...frame, bold: true }, { t: ` ${'─'.repeat(Math.max(1, w - 8 - len(title) - len(right)))} `, ...frame }, { t: right, c: MUTED }, { t: ' ─╮', ...frame }],
    ...rows.map(l => (l === 'rule' ? [{ t: `├${'─'.repeat(w - 2)}┤`, ...frame }] : [{ t: '│ ', ...frame }, ...l, { t: ' '.repeat(Math.max(0, cw - width(l))) }, { t: ' │', ...frame }])),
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
        const frame = k === 'now' ? accent : k === 'steps' ? dimmed(accent) : k === 'mile' ? 'suggestion' : undefined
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
  const now: Now | null = raw && typeof raw === 'object' ? { now: str(raw.now), next: str(raw.next), steps: Array.isArray(raw.steps) ? raw.steps.filter(okStep) : [], milestone: str(raw.milestone), ticket: Number(raw.ticket) || 0 } : null
  const map = await readJson($, milestonesPath(v))
  const folders: Record<string, string> = map && typeof map === 'object' ? map : {}
  // this chat's own milestone first, the folder's as the fallback
  const ref: string | null = now?.milestone || str(folders[v.cwd]) || null
  // every other chat's note: its steps as counts, its milestone and ticket, for CHATS
  const notes: Record<string, Note> = {}
  for (const a of v.agents ?? []) {
    const n = await readJson($, `${v.dir}/now/${safe(a.sessionId)}.json`)
    if (!n || typeof n !== 'object') continue
    const steps = Array.isArray(n.steps) ? n.steps.filter(okStep) : []
    const count = (s: string) => steps.filter((x: any) => x.state === s).length
    notes[a.sessionId] = { done: count('done'), doing: count('doing'), total: steps.length, ref: str(n.milestone), ticket: Number(n.ticket) || 0 }
  }
  const cached = ref ? await readJson($, cachePath(v, ref)) : null
  const milestone: Milestone | null = cached && typeof cached.title === 'string' && Array.isArray(cached.items) ? cached : null
  // ponytail: reads the last 256 KB of the log, days of work; enough for the last turn and the last touch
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
  const next = { now, ref, folders, notes, milestone: ref && milestone?.ref === ref ? milestone : null, touched, lastStopAt, at }
  const old = { now: v.now, ref: v.ref, folders: v.folders, notes: v.notes, milestone: v.milestone, touched: v.touched, lastStopAt: v.lastStopAt, at: v.at }
  if (JSON.stringify(next) !== JSON.stringify(old)) await update($, view, o => ({ ...o, ...next }))
}
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const okStep = (s: any) => typeof s?.t === 'string' && ['done', 'doing', 'planned'].includes(s.state)

// `claude agents --json`: every chat, this one's name (it follows /rename) and nothing else
async function refreshAgents($: $) {
  try {
    const { exitCode, stdout } = await $.process.run(['claude', 'agents', '--json'], { timeoutMs: 15_000 })
    const list = exitCode === 0 ? JSON.parse(stdout) : null
    if (!Array.isArray(list)) return
    const agents: Agent[] = list.map((a: any) => ({
      sessionId: String(a.sessionId ?? ''), cwd: String(a.cwd ?? ''), name: String(a.name ?? a.id ?? '?'), state: a.state, status: a.status, startedAt: Number(a.startedAt) || null,
    }))
    const v = await read($, view)
    const name = agents.find(a => a.sessionId === v.sessionId)?.name ?? v.name
    if (JSON.stringify([agents, name]) !== JSON.stringify([v.agents, v.name])) await update($, view, o => ({ ...o, agents, name }))
  } catch {}
}

// each chat's colour: the last {"type":"agent-color"} row of its transcript (written by /color), at
// ~/.claude/projects/<folder>/<session id>.jsonl. Read incrementally: the tail on first sight (the row is written
// again as a chat goes on), then only the bytes added since; nothing when size and mtime are unchanged.
// ponytail: module memory, so a reload reads each tail once more
const seen = new Map<string, { path: string | null; size: number; mtimeMs: number; color: string | null; at: number }>()
const lastColor = (text: string) => [...text.matchAll(/"type":"agent-color","agentColor":"([a-z]+)"/g)].at(-1)?.[1] ?? null
async function colorOf($: $, sid: string, guess: string | null, root: string, at: number): Promise<string | null> {
  let c = seen.get(sid)
  if (!c?.path) {
    // the folder named after the chat's cwd on every poll (a new chat writes its transcript late), else every
    // project folder at most each 10 min (a worktree chat may sit under its repo; an old chat may have none)
    let path = guess && (await $.fs.stat(guess).then(() => guess).catch(() => null))
    const isScan = !path && root && (!c || at - c.at > 10 * MIN)
    if (isScan) {
      const dirs = await $.fs.list(root).catch(() => [])
      for (const d of dirs) {
        if (d.kind !== 'dir') continue
        const p = `${root}/${d.name}/${sid}.jsonl`
        if (await $.fs.stat(p).then(() => true).catch(() => false)) {
          path = p
          break
        }
      }
    }
    c = { path: path || null, size: 0, mtimeMs: 0, color: null, at: isScan || !c ? at : c.at }
    seen.set(sid, c)
  }
  if (!c.path) return null
  const st = await $.fs.stat(c.path).catch(() => null)
  if (!st || (st.size === c.size && st.mtimeMs === c.mtimeMs)) return c.color
  const from = st.size < c.size || !c.size ? Math.max(0, st.size - 4_194_304) : c.size
  const text = await $.fs.read(c.path, { offset: from }).catch(() => '')
  c.color = lastColor(text) ?? (from === c.size ? c.color : null)
  c.size = st.size
  c.mtimeMs = st.mtimeMs
  return c.color
}
async function refreshColors($: $) {
  try {
    const v = await read($, view)
    const own = (await $.session.info().catch(() => null))?.transcriptPath ?? ''
    const root = own.split('/').slice(0, -2).join('/')
    const at = await $.clock.now()
    const colors: Record<string, string> = {}
    for (const a of v.agents ?? [{ sessionId: v.sessionId, cwd: v.cwd } as Agent]) {
      const guess = a.sessionId === v.sessionId ? own : root ? `${root}/${a.cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${a.sessionId}.jsonl` : null
      const c = await colorOf($, a.sessionId, guess || null, root, at)
      if (c) colors[a.sessionId] = c
    }
    const color = colors[v.sessionId] ?? null
    if (JSON.stringify([color, colors]) !== JSON.stringify([v.color, v.colors])) await update($, view, o => ({ ...o, color, colors }))
  } catch {}
}

// the milestone: the map issue and its sub-issues, from gh, cached on disk for every chat in the project
async function refreshMilestone($: $, force = false) {
  const v = await read($, view)
  const ref = v.ref
  const m = ref?.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/)
  if (!ref || !m) return
  const cached = await readJson($, cachePath(v, ref))
  // a cache from before 1.0.3 has no frontier
  if (!force && cached && 'next' in cached && (await $.clock.now()) - Date.parse(cached.at) < 5 * MIN) return
  const gh = async (path: string) => {
    const r = await $.process.run(['gh', 'api', path], { timeoutMs: 30_000 })
    return r.exitCode === 0 ? JSON.parse(r.stdout) : null
  }
  try {
    const issue = await gh(`repos/${m[1]}/issues/${m[2]}`)
    const subs = await gh(`repos/${m[1]}/issues/${m[2]}/sub_issues?per_page=100`)
    if (!issue || !Array.isArray(subs)) return
    const kind = (labels: any[]) => {
      const l = (labels ?? []).map((x: any) => String(x?.name ?? '').replace(/^wayfinder:/, ''))
      return l.includes('research') ? 'research' : l.includes('grilling') ? 'decide' : l.includes('task') ? 'build' : ''
    }
    const short = (t: string) => String(t ?? '').split(' — ')[0] ?? ''
    // a wayfinder map states its order: the frontier is the open sub-issues no open issue blocks and nobody
    // claimed, taken first in the map's order. Any other issue states none, so no next
    const isMap = (issue.labels ?? []).some((l: any) => l?.name === 'wayfinder:map')
    const front = isMap ? subs.find((s: any) => s.state === 'open' && s.issue_dependencies_summary?.blocked_by === 0 && !s.assignees?.length) : null
    const ms: Milestone = {
      ref, title: short(issue.title), at: new Date(await $.clock.now()).toISOString(), next: front ? Number(front.number) : null,
      items: subs.map((s: any) => ({ n: Number(s.number), t: short(s.title), closed: s.state === 'closed', closedAt: s.closed_at ?? null, kind: kind(s.labels) })),
    }
    await $.fs.write(cachePath(v, ref), JSON.stringify(ms, null, 2) + '\n')
    await load($)
  } catch {}
}

// the `now` tool: the agent notes what it does, your next step and the steps, for this chat only
async function onNow($: $, call: object): Promise<any> {
  const e: { now?: unknown; next?: unknown; steps?: unknown; milestone?: unknown; ticket?: unknown } = call
  const v = await read($, view)
  if (!v.dir || !v.sessionId) return { deny: 'headroom is not set up in this session' }
  const steps = Array.isArray(e.steps) ? e.steps.filter(okStep).map((s: any) => ({ t: clip(s.t.trim(), 60), state: s.state })) : undefined
  if (e.steps !== undefined && !steps) return { deny: 'steps: a list of {t, state: done|doing|planned}' }
  const ticket = e.ticket === undefined ? undefined : Number(String(e.ticket).replace(/^#/, ''))
  if (ticket !== undefined && !(Number.isInteger(ticket) && ticket >= 0)) return { deny: "ticket: an issue number in the milestone's repo, 0 to clear" }
  const ref = typeof e.milestone === 'string' ? e.milestone.trim().replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+).*$/, '$1#$2') : ''
  if (ref && !/^[\w.-]+\/[\w.-]+#\d+$/.test(ref)) return { deny: 'milestone: owner/repo#number or the issue URL' }
  const old = (await readJson($, nowPath(v))) ?? {}
  const note = {
    now: typeof e.now === 'string' ? clip(e.now.trim(), 160) : old.now ?? '',
    next: typeof e.next === 'string' ? clip(e.next.trim(), 160) : old.next ?? '',
    steps: steps ?? old.steps ?? [],
    // the chat's own milestone (CHATS groups by it); the folder keeps one too, for chats that never set theirs
    milestone: ref || old.milestone || '',
    ticket: ticket ?? old.ticket ?? 0,
    at: new Date(await $.clock.now()).toISOString(),
  }
  await $.fs.write(nowPath(v), JSON.stringify(note, null, 2) + '\n')
  let said = 'Noted. The pane shows it.'
  if (ref) {
    const map = (await readJson($, milestonesPath(v))) ?? {}
    await $.fs.write(milestonesPath(v), JSON.stringify({ ...map, [v.cwd]: ref }, null, 2) + '\n')
    said += ` Milestone for ${v.cwd}: ${ref}.`
  }
  await load($)
  if (ref) void refreshMilestone($, true)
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
          'milestone: the map issue the work moves toward, owner/repo#number. ticket: the issue number in that repo these steps belong to, 0 for none. ' +
          'Every field is optional; an omitted one keeps its value.',
        inputSchema: {
          type: 'object',
          properties: {
            now: { type: 'string' },
            next: { type: 'string' },
            steps: { type: 'array', items: { type: 'object', properties: { t: { type: 'string' }, state: { enum: ['done', 'doing', 'planned'] } }, required: ['t', 'state'] } },
            milestone: { type: 'string' },
            ticket: { type: 'integer' },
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
      if (polls % 15 === 0) await refreshAgents($).then(() => refreshColors($))
      if (polls % 150 === 0) await refreshMilestone($)
    })
    await load($)
    void Promise.all([refreshAgents($).then(() => refreshColors($)), refreshMilestone($)])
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
    const { Box, Text, Link } = $.ui.resolve(e)
    const v = await read($, view)
    const lines = paneLines(v, e.props.scroll?.bodyRows ?? 40, Math.max(24, (e.props.bodyColumns ?? COLUMNS) - 1))
    return (
      <Box flexDirection="column">
        {lines.map((l, i) => (
          <Text key={`l${i}`} wrap="truncate-end">
            {l.length
              ? l.map((s, j) => {
                  const t = <Text key={`s${j}`} color={s.c} dimColor={s.dim} bold={s.bold}>{s.t}</Text>
                  return s.href ? <Link key={`k${j}`} href={s.href}>{t}</Link> : t
                })
              : ' '}
          </Text>
        ))}
      </Box>
    )
  })
}
