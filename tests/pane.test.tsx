import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The pane on a disk in memory: the first frame, onboarding ticked by real
// events, honest stats, the plan's gap wordings. The live check is scripts/shots.sh, which drives real claude.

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
  on('prompt.fill', (_, e) => (filled.push(e.text), { isFilled: true }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'headroom' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { sent, filled, toasts, runs, clock }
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
  expect(await has(/▶ Get to know headroom/)).toBe(true)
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
  expect(await ui.find({ type: 'Text', text: /steps this week · parked +— · —/ })).toBeDefined()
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
    [28 * 3_600_000, /Welcome back · 1 d 4 h/],
    [3 * 86_400_000, /Long time no see/],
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
