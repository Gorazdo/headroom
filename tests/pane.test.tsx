import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The read-only pane on a disk in memory: five blocks in order at every height, the calm empty state,
// the `now` tool keyed by this chat's session id, the milestone from its cache, old chats never waiting,
// TODAY from the log, the one-line form under the minimum. The live check is scripts/shots.sh.

const HOME = '/home/t'
const DIR = `${HOME}/.claude/headroom`
const NOW = Date.parse('2026-12-20T12:00:00Z')
// the plugin's own tool: the built types list it only once the plugin has loaded
const NOW_TOOL: any = 'mcp__headroom__now'
const SID = 'aaaa-1111'
const TRANSCRIPT = `${HOME}/.claude/projects/w-app/${SID}.jsonl`
const pane = (rows: number) =>
  ({
    plugin: 'headroom', component: 'Pane', requestId: 'headroom', surface: 'terminal',
    props: { title: 'headroom', isFocused: false, bodyColumns: 42, placement: 'dock', scroll: { offset: 0, bodyRows: rows }, view: {} },
  }) as const
const START = { cwd: '/w/app', surface: 'terminal', isInteractive: true } as const
const row = (agoMs: number, event: string, sid = SID) => JSON.stringify({ ts: new Date(NOW - agoMs).toISOString(), event, session_id: sid, cwd: '/w/app', project: 'app' }) + '\n'
const AGENTS = [
  { sessionId: SID, name: 'Pane for headroom', kind: 'interactive', status: 'idle', startedAt: NOW - 3_600_000 },
  { sessionId: 'b', name: 'Software factory', kind: 'interactive', status: 'busy', startedAt: NOW - 3_600_000 },
  { sessionId: 'c', name: 'Live MDX Components', kind: 'background', state: 'blocked', startedAt: Date.parse('2026-08-01T10:00:00Z') },
]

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
// the agents poll runs on the 15th tick of the 2 s clock
const settle = async (clock: { advance: (ms: number) => Promise<void> }) => clock.advance(31_000)

test('empty: five framed blocks in order, each saying calmly what will appear', async ($, on) => {
  const { clock } = world(on, new Map())
  await $.session.start(START)
  await settle(clock)
  const ls = await lines($, 40)
  expect(titles(ls)).toEqual(['NOW', 'STEPS', 'MILESTONE', 'CHATS', 'TODAY'])
  const all = ls.join('\n')
  expect(all).toMatch(/Your move/)
  expect(all).toMatch(/nothing noted yet/)
  expect(all).toMatch(/no steps yet/)
  expect(all).toMatch(/no milestone yet/)
  expect(ls[0]).toMatch(/^Pane for headroom/)
  expect(all).not.toMatch(/⚠|overdue|streak/)
})

test('fixed shares: every block keeps its rows and its place, at 21 (the minimum), 40 and 60 rows', async ($, on) => {
  world(on, new Map())
  await $.session.start(START)
  for (const rows of [21, 40, 60]) {
    const ls = await lines($, rows)
    expect(ls.length).toBe(rows)
    expect(titles(ls)).toEqual(['NOW', 'STEPS', 'MILESTONE', 'CHATS', 'TODAY'])
    for (const l of ls.slice(1)) expect([...l].length).toBe(41)
  }
})

test('under the minimum: one line per block, its title and its most telling value', async ($, on) => {
  world(on, new Map())
  await $.session.start(START)
  const ls = await lines($, 20)
  expect(ls.length).toBe(6)
  expect(ls.slice(1).map(l => l.split(/\s+/)[0])).toEqual(['NOW', 'STEPS', 'MILESTONE', 'CHATS', 'TODAY'])
})

test('the now tool writes this chat’s file, keyed by its session id; NOW and STEPS show it', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files)
  await $.session.start(START)
  await $.tool.call({
    tool: NOW_TOOL, now: 'Porting the pane', next: 'Look at the shots',
    steps: [{ t: 'Read the design', state: 'done' }, { t: 'Port the pane', state: 'doing' }, { t: 'Ship 1.0.0', state: 'planned' }],
  })
  expect(JSON.parse(files.get(`${DIR}/now/${SID}.json`) ?? '{}').next).toBe('Look at the shots')
  const all = (await lines($, 40)).join('\n')
  expect(all).toMatch(/Look at the shots/)
  expect(all).toMatch(/▰▰▱ +1 done · 1 now · 1 next/)
  expect(all).toMatch(/● Port the pane/)
  // an omitted field keeps its value
  await $.tool.call({ tool: NOW_TOOL, now: 'Taking shots' })
  expect(JSON.parse(files.get(`${DIR}/now/${SID}.json`) ?? '{}').steps.length).toBe(3)
})

test('milestone: set once per folder, read from the cache, closed tickets fill a ▰▱ bar from the left', async ($, on) => {
  const files = new Map<string, string>([
    [`${DIR}/milestones.json`, JSON.stringify({ '/w/app': 'Gorazdo/neurofolio#1257' })],
    [
      `${DIR}/cache/Gorazdo_neurofolio_1257.json`,
      JSON.stringify({
        ref: 'Gorazdo/neurofolio#1257', title: 'Headless v1', at: new Date(NOW).toISOString(),
        items: [{ t: 'Consent screen', closed: true, kind: 'research' }, { t: 'Actor seam', closed: false, kind: 'decide' }, { t: 'Paid e2e lane', closed: false, kind: 'build' }],
      }),
    ],
  ])
  const { runs } = world(on, files)
  await $.session.start(START)
  const all = (await lines($, 60)).join('\n')
  expect(all).toMatch(/Headless v1/)
  expect(all).toMatch(/▰▱▱ +1 of 3 closed/)
  expect(all).toMatch(/○ Actor seam +decide/)
  // one row left: the bar, not the title
  expect((await lines($, 21)).join("\n")).toMatch(/▰▱▱ +1 of 3 closed/)
  // a fresh cache is not read again from GitHub
  expect(runs.some(r => r[0] === 'gh')).toBe(false)
  await $.tool.call({ tool: NOW_TOOL, milestone: 'https://github.com/o/r/issues/9' })
  expect(JSON.parse(files.get(`${DIR}/milestones.json`) ?? '{}')['/w/app']).toBe('o/r#9')
})

test('chats: an old blocked chat is dim and never waiting; this one waits when it is your move', async ($, on) => {
  const { clock } = world(on, new Map())
  await $.session.start(START)
  await settle(clock)
  const all = (await lines($, 60)).join('\n')
  expect(all).toMatch(/3 chats/)
  expect(all).toMatch(/one chat waits on you: this one/)
  expect(all).toMatch(/· Live MDX Components +old · Aug/)
})

test('today: since the last pause, prompts, finished turns and chats touched, from the log', async ($, on) => {
  const files = new Map([[`${DIR}/activity.jsonl`, row(3_600_000, 'UserPromptSubmit') + row(600_000, 'UserPromptSubmit') + row(540_000, 'Stop') + row(300_000, 'UserPromptSubmit', 'b')]])
  world(on, files)
  await $.session.start(START)
  const all = (await lines($, 40)).join('\n')
  expect(all).toMatch(/since last pause +10 min/)
  expect(all).toMatch(/prompts today +3/)
  expect(all).toMatch(/Claude turns finished +1/)
  expect(all).toMatch(/chats you touched +2/)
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
