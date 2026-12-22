import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The read-only pane on a disk in memory: four blocks in order (broad to narrow) at every height, the calm
// empty state, the `now` tool keyed by this chat's session id, its ticket marked and linked in MILESTONE and
// named in STEPS, the map's next ticket, CHATS grouped by milestone with bars on one grid, the one-line form.
// The live check is scripts/shots.sh.

const HOME = '/home/t'
const DIR = `${HOME}/.claude/headroom`
const NOW = Date.parse('2026-12-20T12:00:00Z')
// the plugin's own tool: the built types list it only once the plugin has loaded
const NOW_TOOL: any = 'mcp__headroom__now'
const SID = 'aaaa-1111'
const TRANSCRIPT = `${HOME}/.claude/projects/w-app/${SID}.jsonl`
const REF = 'Gorazdo/neurofolio#1257'
const pane = (rows: number) =>
  ({
    plugin: 'headroom', component: 'Pane', requestId: 'headroom', surface: 'terminal',
    props: { title: 'headroom', isFocused: false, bodyColumns: 42, placement: 'dock', scroll: { offset: 0, bodyRows: rows }, view: {} },
  }) as const
const START = { cwd: '/w/app', surface: 'terminal', isInteractive: true } as const
const AGENTS = [
  { sessionId: SID, cwd: '/w/app', name: 'Pane for headroom', kind: 'interactive', status: 'idle', startedAt: NOW - 3_600_000 },
  { sessionId: 'b', cwd: '/w/app/.claude/worktrees/x', name: 'Factory', kind: 'interactive', status: 'busy', startedAt: NOW - 3_600_000 },
  { sessionId: 'c', cwd: '/w/app', name: 'Live MDX Components', kind: 'background', state: 'blocked', startedAt: Date.parse('2026-08-01T10:00:00Z') },
  { sessionId: 'd', cwd: '/w/heat', name: 'Heating', kind: 'interactive', status: 'idle', startedAt: NOW - 3_600_000 },
  { sessionId: 'e', cwd: '/w/app', name: 'Nine steps', kind: 'interactive', status: 'waiting', startedAt: NOW - 3_600_000 },
]
const CACHE = JSON.stringify({
  ref: REF, title: 'Headless v1', at: new Date(NOW).toISOString(), next: 1265,
  items: [
    { n: 1258, t: 'Consent screen', closed: true, closedAt: new Date(NOW - 3_600_000).toISOString(), kind: 'research' },
    { n: 1259, t: 'Actor seam', closed: false, closedAt: null, kind: 'decide' },
    { n: 1265, t: 'Paid e2e lane', closed: false, closedAt: null, kind: 'build' },
  ],
})
// the map's frontier: 1 is closed, 2 is claimed, 3 is blocked, 4 is the first takeable
const sub = (n: number, state: string, blocked: number, who: string[] = []) => ({ number: n, title: `T${n} — long`, state, closed_at: null, labels: [{ name: 'wayfinder:task' }], assignees: who.map(login => ({ login })), issue_dependencies_summary: { blocked_by: blocked } })
const SUBS = [sub(1, 'closed', 0), sub(2, 'open', 0, ['x']), sub(3, 'open', 1), sub(4, 'open', 0), sub(5, 'open', 0)]
const note = (o: object) => JSON.stringify({ now: '', next: '', steps: [], ...o })

function world(on: On, files: Map<string, string>) {
  const runs: string[][] = []
  mock.env(on, { HOME })
  const clock = mock.clock(on, { now: NOW })
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text.slice(e.offset ?? 0) }
  })
  on('fs.stat', (_, e) => {
    const text = files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false } }
  })
  on('fs.write', (_, e) => (files.set(e.path, e.text), { value: undefined }))
  on('fs.list', (_, e) => {
    const names = new Set([...files.keys()].filter(k => k.startsWith(`${e.path}/`)).map(k => k.slice(e.path.length + 1).split('/')[0] ?? ''))
    return { value: [...names].map(name => ({ name, kind: files.has(`${e.path}/${name}`) ? 'file' : 'dir', size: 0, mtimeMs: 0, isLink: false })) }
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const out = e.argv[0] === 'claude' ? AGENTS : e.argv[2]?.includes('sub_issues') ? SUBS : { title: 'Map — x', labels: [{ name: 'wayfinder:map' }] }
    return { value: { exitCode: 0, stdout: JSON.stringify(out), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.id', () => ({ value: SID }))
  on('session.info', () => ({ value: { transcriptPath: TRANSCRIPT, state: { status: 'idle' } } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'headroom' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__headroom__${e.name}` } }))
  on('ui.log', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { runs, clock }
}
async function lines($: any, rows: number): Promise<string[]> {
  const ui = await $.ui.mount(pane(rows))
  // a Link's text in the found tree carries its href too; the terminal draws only the text
  const hrefs: string[] = (await ui.findAll({ type: 'Link' })).map((l: any) => String(l.props.href))
  const out = ((await ui.findAll({ type: 'Text' })) as { props: Record<string, unknown>; text: string }[])
    .filter(t => t.props.wrap === 'truncate-end')
    .map(t => hrefs.reduce((x, h) => x.split(h).join(''), t.text))
  await ui.unmount()
  return out
}
const titles = (ls: string[]) => ls.flatMap(l => l.match(/^╭─ (\w+)/)?.[1] ?? [])
// the agents poll runs on the 15th tick of the 2 s clock; the notes are read on the tick after
const settle = async (clock: { advance: (ms: number) => Promise<void> }) => clock.advance(33_000)

test('empty: four framed blocks in order, each saying in a few words what will appear', async ($, on) => {
  const { clock } = world(on, new Map())
  await $.session.start(START)
  await settle(clock)
  const ls = await lines($, 40)
  expect(titles(ls)).toEqual(['CHATS', 'MILESTONE', 'STEPS', 'NOW'])
  const all = ls.join('\n')
  expect(all).toMatch(/Your move/)
  expect(all).toMatch(/nothing noted yet/)
  expect(all).toMatch(/no steps yet/)
  expect(all).toMatch(/no milestone yet/)
  expect(ls[0]).toMatch(/^Pane for headroom/)
  expect(all).not.toMatch(/TODAY|⚠|overdue|streak/)
})

test('fixed shares: every block keeps its rows and its place, at 15 (the minimum), 40 and 60 rows', async ($, on) => {
  world(on, new Map())
  await $.session.start(START)
  for (const rows of [15, 40, 60]) {
    const ls = await lines($, rows)
    expect(ls.length).toBe(rows)
    expect(titles(ls)).toEqual(['CHATS', 'MILESTONE', 'STEPS', 'NOW'])
    for (const l of ls.slice(1)) expect([...l].length).toBe(41)
  }
})

test('under the minimum: one line per block, its title and its most telling value', async ($, on) => {
  world(on, new Map())
  await $.session.start(START)
  const ls = await lines($, 14)
  expect(ls.length).toBe(5)
  expect(ls.slice(1).map(l => l.split(/\s+/)[0])).toEqual(['CHATS', 'MILESTONE', 'STEPS', 'NOW'])
})

test('the now tool writes this chat’s file, keyed by its session id; the STEPS header is a bar, a count and its ticket', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files)
  await $.session.start(START)
  await $.tool.call({
    tool: NOW_TOOL, now: 'Porting the pane', next: 'Look at the shots',
    steps: [{ t: 'Read the design', state: 'done' }, { t: 'Port the pane', state: 'doing' }, { t: 'Ship 1.0.2', state: 'planned' }],
  })
  expect(JSON.parse(files.get(`${DIR}/now/${SID}.json`) ?? '{}').next).toBe('Look at the shots')
  let ls = await lines($, 40)
  expect(ls.join('\n')).toMatch(/Look at the shots/)
  // the header sits right under the title, then a rule, then the list
  const at = ls.findIndex(l => l.startsWith('╭─ STEPS'))
  expect(ls[at + 1]).toMatch(/▰▰▱ +1\/3 · next: Ship 1\.0\.2/)
  expect(ls[at + 2]).toMatch(/not tied to a ticket/)
  expect(ls[at + 3]).toMatch(/^├─+┤$/)
  await $.tool.call({ tool: NOW_TOOL, ticket: 1262 })
  ls = await lines($, 40)
  expect(ls[at + 2]).toMatch(/for #1262/)
  // an omitted field keeps its value
  expect(JSON.parse(files.get(`${DIR}/now/${SID}.json`) ?? '{}').steps.length).toBe(3)
})

test('milestone: its ticket ▸ in MILESTONE and named in STEPS; set per chat and per folder', async ($, on) => {
  const files = new Map<string, string>([
    [`${DIR}/now/${SID}.json`, note({ steps: [{ t: 'Read it', state: 'doing' }], milestone: REF, ticket: 1259 })],
    [`${DIR}/cache/Gorazdo_neurofolio_1257.json`, CACHE],
  ])
  const { runs, clock } = world(on, files)
  await $.session.start(START)
  const all = (await lines($, 60)).join('\n')
  expect(all).toMatch(/#1257↗ Headless v1 ▰▱▱ 1\/3 tickets/)
  expect(all).toMatch(/▸ #1259↗ Actor seam +decide/)
  expect(all).toMatch(/✓ #1258↗ Consent screen +research/)
  expect(all).toMatch(/for #1259↗ Actor seam/)
  expect(all).toMatch(/next: #1265↗ Paid e2e lane/)
  // links, no URL text, and only on the ↗ after "#N": the map's number, each ticket row, "for #N", "next: #N"
  const ui = await $.ui.mount(pane(60))
  const found = await ui.findAll({ type: 'Link' })
  const hrefs = found.map(l => String(l.props.href))
  await ui.unmount()
  for (const l of found) expect(l.text.replace(String(l.props.href), '')).toBe('↗')
  expect(hrefs).toContain('https://github.com/Gorazdo/neurofolio/issues/1257')
  expect(hrefs).toContain('https://github.com/Gorazdo/neurofolio/issues/1258')
  expect(hrefs.filter(h => h.endsWith('/1259')).length).toBe(2)
  // one list row: this chat's ticket, no "+N more"
  const small = await lines($, 22)
  const m = small.findIndex(l => l.startsWith('╭─ MILESTONE'))
  const box = small.slice(m, small.findIndex((l, i) => i > m && l.startsWith('╰'))).join('\n')
  expect(box).toMatch(/▸ #1259↗ Actor seam/)
  expect(box).not.toMatch(/more/)
  // a fresh cache is not read again from GitHub
  expect(runs.some(r => r[0] === 'gh')).toBe(false)
  await $.tool.call({ tool: NOW_TOOL, milestone: 'https://github.com/o/r/issues/9' })
  expect(JSON.parse(files.get(`${DIR}/milestones.json`) ?? '{}')['/w/app']).toBe('o/r#9')
  expect(JSON.parse(files.get(`${DIR}/now/${SID}.json`) ?? '{}').milestone).toBe('o/r#9')
  // a wayfinder map's next: the first open sub-issue nothing blocks and nobody claimed, in the map's order
  await settle(clock)
  const fetched = JSON.parse(files.get(`${DIR}/cache/o_r_9.json`) ?? '{}')
  expect(fetched.next).toBe(4)
  expect(fetched.items[0].kind).toBe('build')
})

test('chats: grouped by milestone, each with its own bar or "no steps"; old chats never wait; closed today in the header', async ($, on) => {
  const files = new Map<string, string>([
    [`${DIR}/now/${SID}.json`, note({ milestone: REF })],
    [`${DIR}/now/b.json`, note({ steps: [{ t: 'a', state: 'done' }, { t: 'b', state: 'doing' }, { t: 'c', state: 'planned' }], milestone: REF, ticket: 1259 })],
    [`${DIR}/now/e.json`, note({ steps: [...Array(9)].map((_, i) => ({ t: `s${i}`, state: i < 2 ? 'done' : 'planned' })), milestone: REF })],
    [`${DIR}/cache/Gorazdo_neurofolio_1257.json`, CACHE],
  ])
  const { clock } = world(on, files)
  await $.session.start(START)
  await settle(clock)
  const ls = await lines($, 60)
  const at = ls.findIndex(l => l.startsWith('╭─ CHATS'))
  const chats = ls.slice(at, ls.findIndex((l, i) => i > at && l.startsWith('╰')) + 1).join('\n')
  expect(ls[at + 1]).toMatch(/2 waits · 1 ticket closed today/)
  // the waiting chat ◉ first after this one; no counts, no state words; 9 steps still ▰▱, one cell each
  expect(chats).toMatch(/Headless v1[\s\S]*├ ▸ Pane for headroom +no steps +│\n│ ├ ◉ Nine steps +▰▰▱{7} +│\n│ └ ● Factory #1259↗ +▰▰▱ +│/)
  expect(chats).toMatch(/no milestone\s*│\n│ └ · Live MDX Components +no steps +│/)
  expect(chats).toMatch(/other folders\s*│\n│ └ ○ Heating +no steps +│/)
  expect(chats).not.toMatch(/█|░|\d\/\d|works|idle|\bhere\b/)
  // every bar starts on one column
  const cols = ls.filter(l => /[▰▱]|no steps/.test(l) && /^│ [├└]/.test(l)).map(l => l.search(/[▰▱]|no steps/))
  expect(new Set(cols).size).toBe(1)
})

test('every chat in its own colour: the last agent-color row of its transcript; idle dims it; none stays plain', async ($, on) => {
  const row = (c: string) => `{"type":"agent-color","agentColor":"${c}","sessionId":"x"}\n`
  const files = new Map([
    [TRANSCRIPT, row('green') + row('purple')],
    // a worktree chat: its transcript sits under another folder, found by the scan
    [`${HOME}/.claude/projects/w-app/b.jsonl`, row('blue')],
    // an idle chat, under the folder named after its cwd
    [`${HOME}/.claude/projects/-w-heat/d.jsonl`, row('orange')],
  ])
  const { clock } = world(on, files)
  await $.session.start(START)
  await settle(clock)
  const ui = await $.ui.mount(pane(40))
  const colorOf = async (re: RegExp) => (await ui.findAll({ type: 'Text', text: re })).map(t => t.props.color)
  expect(await colorOf(/^Pane for headroom$/)).toContain('#b48cf2')
  expect(await colorOf(/^Factory /)).toContain('#6ea8fe')
  expect(await colorOf(/^Heating +$/)).toContain('#b88a6d')
  expect(await colorOf(/^Nine steps +$/)).toEqual([undefined])
  await ui.unmount()
})
