import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The tour runs on a fixture in memory: these drive it with the key a person presses
// (the main button; ctrl+g at the prompt runs the same action, and scripts/shots.sh presses it in real claude) and check it never touches the
// real data dir or the model. The live check is scripts/shots.sh, which drives real claude.

const HOME = '/home/t'
const DIR = `${HOME}/.claude/headroom`
const NOW = Date.parse('2026-12-13T12:00:00Z')
const PANE = {
  plugin: 'headroom', component: 'Pane', requestId: 'headroom',
  props: { title: 'headroom', isFocused: false, bodyColumns: 42, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const START = { cwd: '/w/neurofolio', surface: 'terminal', isInteractive: true } as const

// a disk in memory, plus a record of what the mod sent and said
function world(on: On, files: Map<string, string>) {
  const sent: string[] = []
  const filled: string[] = []
  const toasts: string[] = []
  const writes: string[] = []
  mock.env(on, { HOME })
  mock.clock(on, { now: NOW })
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text.slice(e.offset ?? 0) }
  })
  on('fs.stat', (_, e) => {
    const text = files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false } }
  })
  on('fs.write', (_, e) => (files.set(e.path, e.text), writes.push(e.path), { value: undefined }))
  on('fs.remove', (_, e) => (files.delete(e.path), { value: undefined }))
  on('prompt.submit', (_, e) => (sent.push(e.text), { text: e.text }))
  on('prompt.fill', (_, e) => (filled.push(e.text), { isFilled: true }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'headroom' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { sent, filled, toasts, writes }
}

test('first run shows the tour, ctrl+g walks it, and nothing real is touched', async ($, on) => {
  const files = new Map<string, string>()
  const { sent, filled, writes, toasts } = world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const has = async (re: RegExp) => !!(await ui.find({ type: 'Text', text: re }))
  const key = () => ui.press({ key: 'main' })

  expect(await has(/tour 1\/4/)).toBe(true)
  expect(await has(/The agent proposes 4 steps/)).toBe(true)
  // a reload runs session.start again: the tour stays where it is
  await key()
  await $.session.start(START)
  expect(await has(/tour 2\/4/)).toBe(true)
  expect(await has(/open :3000\/writer and press Save/)).toBe(true)
  await key()
  expect(await has(/Step 1 looks done/)).toBe(true)
  await key()
  expect(await has(/Welcome back · 3 h 10 min/)).toBe(true)
  await key()
  expect(toasts.at(-1)).toMatch(/Tour done/)
  expect(await has(/headroom/)).toBe(true)
  expect(await has(/No plan yet/)).toBe(true)

  // the tour sent nothing to the model and wrote one file: the first-run flag
  expect(sent).toEqual([])
  expect(filled).toEqual([])
  expect(writes).toEqual([`${DIR}/toured`])
  // the flag holds: the next session starts on the real project
  await $.session.start(START)
  expect(await has(/tour/)).toBe(false)
  await ui.unmount()
})

test('the tour skips and does not come back', async ($, on) => {
  const files = new Map<string, string>()
  const { toasts } = world(on, files)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'skip' })
  expect(toasts.at(-1)).toMatch(/Tour skipped/)
  await $.session.start(START)
  expect(await ui.find({ type: 'Text', text: /tour 1\/4/ })).toBeUndefined()
  await ui.unmount()
})

test('real use: four gap wordings, and a do step lands as a draft', async ($, on) => {
  const files = new Map<string, string>([[`${DIR}/toured`, 'x']])
  const { filled } = world(on, files)
  const plan = {
    status: 'accepted',
    steps: [
      { t: 'Map the tickets', first: 'open the board', kind: 'look', base: true, done: true },
      { t: 'Check saving', first: 'open :10150 and press Save', kind: 'do', base: true, done: false },
    ],
  }
  files.set(`${DIR}/ladders/app.json`, JSON.stringify(plan))
  const at = (agoMs: number) =>
    files.set(`${DIR}/activity.jsonl`, JSON.stringify({ ts: new Date(NOW - agoMs).toISOString(), event: 'UserPromptSubmit', project: 'app', prompt: 'fix the save' }) + '\n')

  const cases: [number, RegExp][] = [
    [5 * 60_000, /▶ open :10150 and press Save/],
    [70 * 60_000, /Away 1 h 10 min/],
    [28 * 3_600_000, /Welcome back · 1 d 4 h/],
    [3 * 86_400_000, /Long time no see/],
  ]
  for (const [ago, words] of cases) {
    at(ago)
    await $.session.start({ ...START, cwd: '/w/app' })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: words }))?.text).toBeDefined()
    if (ago === 5 * 60_000) {
      await ui.press({ key: 'main' })
      expect(filled.at(-1)).toMatch(/starting step 2\/2 "Check saving"/)
    }
    await ui.unmount()
  }
})

