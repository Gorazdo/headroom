import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The read-only pane on a disk in memory: four blocks in order at every height, the calm empty state,
// the `now` tool keyed by this chat's session id, its ticket marked in MILESTONE and named in STEPS,
// CHATS grouped by milestone with each chat's own bar, the one-line form under the minimum.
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
]
const CACHE = JSON.stringify({
  ref: REF, title: 'Headless v1', at: new Date(NOW).toISOString(),
  items: [
    { n: 1258, t: 'Consent screen', closed: true, closedAt: new Date(NOW - 3_600_000).toISOString(), kind: 'research' },
    { n: 1259, t: 'Actor seam', closed: false, closedAt: null, kind: 'decide' },
    { n: 1265, t: 'Paid e2e lane', closed: false, closedAt: null, kind: 'build' },
  ],
})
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
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const out = e.argv[0] === 'claude' ? AGENTS : e.argv[2]?.includes('sub_issues') ? [] : { title: 'x' }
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
  const out = ((await ui.findAll({ type: 'Text' })) as { props: Record<string, unknown>; text: string }[]).filter(t => t.props.wrap === 'truncate-end').map(t => t.text)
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
  expect(titles(ls)).toEqual(['NOW', 'STEPS', 'MILESTONE', 'CHATS'])
  const all = ls.join('\n')
  expect(all).toMatch(/Your move/)
  expect(all).toMatch(/nothing noted yet/)
  expect(all).toMatch(/no steps yet/)
  expect(all).toMatch(/no milestone yet/)
  expect(ls[0]).toMatch(/^Pane for headroom/)
  expect(all).not.toMatch(/TODAY|⚠|overdue|streak/)
})

test('fixed shares: every block keeps its rows and its place, at 16 (the minimum), 40 and 60 rows', async ($, on) => {
  world(on, new Map())
  await $.session.start(START)
  for (const rows of [16, 40, 60]) {
    const ls = await lines($, rows)
    expect(ls.length).toBe(rows)
    expect(titles(ls)).toEqual(['NOW', 'STEPS', 'MILESTONE', 'CHATS'])
    for (const l of ls.slice(1)) expect([...l].length).toBe(41)
  }
})

test('under the minimum: one line per block, its title and its most telling value', async ($, on) => {
  world(on, new Map())
  await $.session.start(START)
  const ls = await lines($, 15)
  expect(ls.length).toBe(5)
  expect(ls.slice(1).map(l => l.split(/\s+/)[0])).toEqual(['NOW', 'STEPS', 'MILESTONE', 'CHATS'])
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
  expect(ls[at + 1]).toMatch(/▰▰▱ +1\/3 steps · 1 now/)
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
  const { runs } = world(on, files)
  await $.session.start(START)
  const all = (await lines($, 60)).join('\n')
  expect(all).toMatch(/Headless v1 ▰▱▱ 1\/3 tickets/)
  expect(all).toMatch(/▸ Actor seam +decide/)
  expect(all).toMatch(/for #1259 Actor seam/)
  // a fresh cache is not read again from GitHub
  expect(runs.some(r => r[0] === 'gh')).toBe(false)
  await $.tool.call({ tool: NOW_TOOL, milestone: 'https://github.com/o/r/issues/9' })
  expect(JSON.parse(files.get(`${DIR}/milestones.json`) ?? '{}')['/w/app']).toBe('o/r#9')
  expect(JSON.parse(files.get(`${DIR}/now/${SID}.json`) ?? '{}').milestone).toBe('o/r#9')
})

test('chats: grouped by milestone, each with its own bar or "no steps"; old chats never wait; closed today in the header', async ($, on) => {
  const files = new Map<string, string>([
    [`${DIR}/now/${SID}.json`, note({ milestone: REF })],
    [`${DIR}/now/b.json`, note({ steps: [{ t: 'a', state: 'done' }, { t: 'b', state: 'doing' }, { t: 'c', state: 'planned' }], milestone: REF, ticket: 1259 })],
    [`${DIR}/cache/Gorazdo_neurofolio_1257.json`, CACHE],
  ])
  const { clock } = world(on, files)
  await $.session.start(START)
  await settle(clock)
  const ls = await lines($, 60)
  const at = ls.findIndex(l => l.startsWith('╭─ CHATS'))
  const chats = ls.slice(at).join('\n')
  expect(ls[at + 1]).toMatch(/1 waits · 1 ticket closed today/)
  expect(chats).toMatch(/Headless v1[\s\S]*├ ● Pane for head… +no steps +here[\s\S]*└ ● Factory #1259 +▰▰▱ +1\/3 +works/)
  expect(chats).toMatch(/no milestone\s*│\n│ └ · Live MDX Comp.* +no steps +old/)
  expect(chats).toMatch(/other folders\s*│\n│ └ ○ Heating +no steps +idle/)
})

test('the chat colour: the last agent-color row of the transcript, our own shade of it', async ($, on) => {
  const files = new Map([[TRANSCRIPT, '{"type":"agent-color","agentColor":"green","sessionId":"x"}\n{"type":"agent-color","agentColor":"purple","sessionId":"x"}\n']])
  const { clock } = world(on, files)
  await $.session.start(START)
  await settle(clock)
  const ui = await $.ui.mount(pane(40))
  expect((await ui.findAll({ type: 'Text', text: /^Pane for headroom$/ })).map(t => t.props.color)).toContain('#b48cf2')
  await ui.unmount()
})
