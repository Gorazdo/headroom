import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The pane on a disk in memory: the first frame, onboarding ticked by real events, honest stats, the
// plan's gap wordings, waiting on you, park it, the return card. ui.key (Esc, ctrl+p) cannot be raised
// here; scripts/shots.sh presses them in a real terminal. The live check is scripts/shots.sh, which drives real claude.

const HOME = '/home/t'
const DIR = `${HOME}/.claude/headroom`
const ONB = `${DIR}/ladders/_onboarding.json`
const NOW = Date.parse('2026-12-13T12:00:00Z')
const PANE = {
  plugin: 'headroom', component: 'Pane', requestId: 'headroom',
  props: { title: 'headroom', isFocused: false, bodyColumns: 42, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const START = { cwd: '/w/app', surface: 'terminal', isInteractive: true } as const
const prompt = (agoMs: number, extra = {}) =>
  JSON.stringify({ ts: new Date(NOW - agoMs).toISOString(), event: 'UserPromptSubmit', session_id: 's1', cwd: '/w/app', project: 'app', prompt: 'fix the save', ...extra }) + '\n'

function world(on: On, files: Map<string, string>, agents: object[] = []) {
  const sent: string[] = []
  const filled: string[] = []
  const draft = { text: '' }
  const toasts: string[] = []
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
  on('fs.list', (_, e) => ({
    value: [...files.keys()].filter(p => p.startsWith(`${e.path}/`) && !p.slice(e.path.length + 1).includes('/')).map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.write', (_, e) => (files.set(e.path, e.text), { value: undefined }))
  on('fs.remove', (_, e) => (files.delete(e.path), { value: undefined }))
  on('process.run', (_, e) => (runs.push([...e.argv]), { value: { exitCode: 0, stdout: JSON.stringify(agents), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/src/headroom' } }))
  on('prompt.submit', (_, e) => (sent.push(e.text), { text: e.text }))
  on('prompt.fill', (_, e) => (filled.push(e.text), (draft.text = e.text), { isFilled: true }))
  on('prompt.read', () => ({ value: { text: draft.text, cursor: draft.text.length } }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'headroom' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__headroom__${e.name}` } }))
  on('ui.log', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { sent, filled, toasts, runs, clock, draft }
}
const onbFile = (files: Map<string, string>) => JSON.parse(files.get(ONB) ?? 'null')
const doneSteps = (files: Map<string, string>) => onbFile(files).steps.map((s: { done?: boolean }) => !!s.done)

test('the first frame is the onboarding plan: steps 1–2 ticked, step 3 current', async ($, on) => {
  const files = new Map<string, string>()
  const { sent } = world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (re: RegExp) => !!(await ui.find({ type: 'Text', text: re }))
  expect(await has(/Found headroom on the marketplace/)).toBe(true)
  expect(await has(/Loaded from a local folder/)).toBe(true)
  expect(await has(/● Get to know headroom/)).toBe(true)
  expect(doneSteps(files)).toEqual([true, true, false, false, false, false, false])
  // four screens, hooks → log → pane → chat, then step 3 ticks; nothing went to the model
  await ui.press({ key: 'main' })
  expect(await has(/1\/4 {2}Hooks write a log/)).toBe(true)
  for (let i = 0; i < 4; i++) await ui.press({ key: 'main' })
  expect(doneSteps(files)[2]).toBe(true)
  expect(await has(/▶ Make your first plan/)).toBe(true)
  expect(sent).toEqual([])
  await ui.unmount()
})

test('installed: the install record names the marketplace and when', async ($, on) => {
  const files = new Map([[`${HOME}/.claude/plugins/installed_plugins.json`, JSON.stringify({ plugins: { 'headroom@gorazdo-plugins': [{ installPath: '/c/headroom', installedAt: new Date(NOW - 120_000).toISOString() }] } })]])
  world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Found headroom on the marketplace/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Installed from gorazdo-plugins\./ })).toBeDefined()
  expect(await ui.find({ type: "Text", text: /2 min ago\. Two steps are behind you/ })).toBeDefined()
  expect(onbFile(files).source).toBe('gorazdo-plugins')
  await ui.unmount()
})

test('real events tick onboarding: a plan written, a step ticked, a return after 15 min, the chat running', async ($, on) => {
  const files = new Map<string, string>()
  const agents: object[] = []
  const { clock } = world(on, files, agents)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // the onboarding started an hour ago; the prompts came after it
  const onb = onbFile(files)
  files.set(ONB, JSON.stringify({ ...onb, startedAt: new Date(NOW - 3_600_000).toISOString() }))
  files.set(`${DIR}/ladders/app.json`, JSON.stringify({ status: 'accepted', steps: [{ t: 'Map it', first: 'open', kind: 'look', base: true }, { t: 'Fix it', first: 'edit', kind: 'do' }] }))
  await clock.advance(2000)
  expect(doneSteps(files)[3]).toBe(true)
  await ui.press({ key: 'tick' })
  await clock.advance(2000)
  expect(doneSteps(files)[4]).toBe(true)
  // a step's tick date makes "steps this week" real
  expect(JSON.parse(files.get(`${DIR}/ladders/app.json`) ?? '{}').steps[0].doneAt).toBe(new Date(clock.now() - 2000).toISOString())
  files.set(`${DIR}/activity.jsonl`, prompt(40 * 60_000) + prompt(10 * 60_000))
  await clock.advance(2000)
  expect(doneSteps(files)[5]).toBe(true)
  agents.push({ id: 'ab12', kind: 'background', name: 'Headroom', state: 'idle' })
  await ui.press({ key: 'menu-chat' })
  await clock.advance(2000)
  expect(doneSteps(files)[6]).toBe(true)
  expect(await ui.find({ type: 'Text', text: /Headroom chat is running/ })).toBeDefined()
  await ui.unmount()
})

test('the Headroom chat starts as a background session with the lead agent', async ($, on) => {
  const files = new Map<string, string>()
  const { runs } = world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'menu-chat' })
  await ui.press({ key: 'main' })
  expect(runs).toContainEqual(['claude', '--bg', '-n', 'Headroom', '--agent', 'headroom:lead', '--plugin-dir', '/src/headroom'])
  await ui.unmount()
})

test('Today shows only what is measured: — before there is data, ≈ on the estimate', async ($, on) => {
  const files = new Map<string, string>()
  const { clock } = world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'menu-today' })
  expect(await ui.find({ type: 'Text', text: /steps this week · parked +— · 0/ })).toBeDefined()
  files.set(`${DIR}/activity.jsonl`, prompt(3 * 60_000) + prompt(60_000))
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /active +≈ 2 min/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /since last pause +3 min/ })).toBeDefined()
  await ui.unmount()
})

test('a plan: four gap wordings, and a do step lands as a draft', async ($, on) => {
  const files = new Map<string, string>()
  const { filled } = world(on, files)
  const plan = {
    status: 'accepted',
    steps: [
      { t: 'Map the tickets', first: 'open the board', kind: 'look', base: true, done: true },
      { t: 'Check saving', first: 'open :10150 and press Save', kind: 'do', base: true, done: false },
    ],
  }
  files.set(`${DIR}/ladders/app.json`, JSON.stringify(plan))
  const cases: [number, RegExp][] = [
    [5 * 60_000, /▶ open :10150 and press Save/],
    [70 * 60_000, /Away 1 h 10 min/],
    [28 * 3_600_000, /YOU LEFT OFF ─+ away 1 d 4 h/],
    [3 * 86_400_000, /No handoff note was written/],
  ]
  for (const [ago, words] of cases) {
    files.set(`${DIR}/activity.jsonl`, prompt(ago))
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: words }))?.text).toBeDefined()
    if (ago === 5 * 60_000) {
      await ui.press({ key: 'main' })
      expect(filled.at(-1)).toMatch(/starting step 2\/2 "Check saving"/)
    }
    await ui.unmount()
  }
})

const WAITING = `${DIR}/waiting.json`
const PLAN = {
  status: 'accepted',
  steps: [
    { t: 'Map the tickets', first: 'open the board', kind: 'look', base: true, done: true },
    { t: 'Check saving', first: 'open :10150 and press Save', kind: 'do', base: true, done: false },
  ],
}

test('waiting on you: the file and blocked chats, never the idle Headroom chat; Enter opens a card, Enter accepts', async ($, on) => {
  const files = new Map([
    [WAITING, JSON.stringify([{ id: 'merge-1150', title: 'Merge the card PR', why: 'Green, reviewed, waits for "merge".', rec: 'say merge', send: 'merge' }])],
    [`${DIR}/ladders/app.json`, JSON.stringify(PLAN)],
  ])
  const agents = [
    { id: 'aa11', kind: 'background', name: 'Headroom', state: 'blocked' },
    { id: 'bb22', kind: 'background', name: 'e2e fixer', state: 'blocked' },
    { id: 'cc33', kind: 'background', name: 'busy one', state: 'working' },
  ]
  const { sent } = world(on, files, agents)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (re: RegExp) => !!(await ui.find({ type: 'Text', text: re }))
  expect(await has(/WAITING ON YOU · 2/)).toBe(true)
  expect(await has(/◆/)).toBe(true)
  expect(await has(/e2e fixer is blocked/)).toBe(true)
  // the first Enter opens the card: what it is, the recommended answer; nothing sent
  await ui.press({ key: 'wait-merge-1150' })
  expect(await has(/Green, reviewed, waits for "merge"\./)).toBe(true)
  expect(await has(/say merge/)).toBe(true)
  expect(sent).toEqual([])
  // "Not now" closes it, nothing sent; the second Enter on the card accepts
  await ui.press({ key: 'notnow' })
  expect(await has(/recommended/)).toBe(false)
  await ui.press({ key: 'wait-merge-1150' })
  await ui.press({ key: 'main' })
  expect(sent).toEqual(['merge'])
  expect(JSON.parse(files.get(WAITING) ?? '[]')).toEqual([])
  expect(await has(/✓ accepted: say merge/)).toBe(true)
  // a blocked chat: accepting asks the agent to read it, changing nothing
  await ui.press({ key: 'wait-session-bb22' })
  await ui.press({ key: 'main' })
  expect(sent.at(-1)).toMatch(/"e2e fixer" \(bb22\) is blocked.*claude logs bb22/)
  await ui.unmount()
})

test('park it: the Park row (what ctrl+p runs) takes the draft, /headroom park <text> works from anywhere; no prompt, the step unchanged', async ($, on) => {
  const files = new Map([[`${DIR}/ladders/app.json`, JSON.stringify(PLAN)]])
  const { sent, draft, filled } = world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  draft.text = 'rename the Today strip?'
  await ui.press({ key: 'park' })
  const parked = () => JSON.parse(files.get(`${DIR}/parked.json`) ?? '[]').map((p: { text: string }) => p.text)
  expect(parked()).toEqual(['rename the Today strip?'])
  expect(draft.text).toBe('')
  expect(await ui.find({ type: 'Text', text: /✓ parked · 1 kept · step unchanged/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /PARKED · 1/ })).toBeDefined()
  // an empty box gets the command to type after
  await ui.press({ key: 'park' })
  expect(filled.at(-1)).toBe('/headroom park ')
  const res = await $.command.run({ command: 'headroom', args: 'park  day weather line', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 110 } })
  expect(res?.text).toMatch(/parked · 2 kept/)
  expect(parked()).toEqual(['day weather line', 'rename the Today strip?'])
  expect(sent).toEqual([])
  expect(JSON.parse(files.get(`${DIR}/ladders/app.json`) ?? '{}')).toEqual(PLAN)
  await ui.unmount()
})

test('the return card: the handoff note when written, the last step said honestly when not', async ($, on) => {
  const files = new Map([
    [`${DIR}/ladders/app.json`, JSON.stringify(PLAN)],
    [`${DIR}/activity.jsonl`, prompt(5 * 3_600_000)],
  ])
  world(on, files)
  await $.session.start(START)
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (re: RegExp) => !!(await ui.find({ type: 'Text', text: re }))
  expect(await has(/YOU LEFT OFF/)).toBe(true)
  expect(await has(/Last step: Map the tickets/)).toBe(true)
  expect(await has(/No handoff note was written\./)).toBe(true)
  expect(await has(/▶ open :10150 and press Save/)).toBe(true)
  await ui.unmount()
  await $.tool.call({ tool: 'mcp__headroom__handoff', leftOff: 'The save works; the empty store is untested.', next: 'Write the empty-store test.' })
  expect(JSON.parse(files.get(`${DIR}/handoff/app.json`) ?? '{}').next).toBe('Write the empty-store test.')
  await $.session.start(START)
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await has(/The save works; the empty store is/)).toBe(true)
  expect(await has(/NEXT TIME/)).toBe(true)
  expect(await has(/Write the empty-store test\./)).toBe(true)
  expect(await has(/Everything waiting on you/)).toBe(true)
  // "See the plan" leaves the card for the plan
  await ui.press({ key: 'plan' })
  expect(await has(/YOU LEFT OFF/)).toBe(false)
  expect(await has(/NOW/)).toBe(true)
  await ui.unmount()
})
