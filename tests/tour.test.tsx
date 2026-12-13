import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// The tour's simulated project is the fixture: this drives the tour end to end through the
// same presses a person makes. When the tour breaks, this goes red.

const HOME = '/home/t'
const NOW = Date.parse('2026-12-13T12:00:00Z')
const PANE = {
  plugin: 'headroom', component: 'Pane', requestId: 'headroom',
  props: { title: 'headroom', isFocused: true, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

// a disk in memory, plus a record of what the mod sent and said
function world(on: On, files: Map<string, string>, store: Record<string, unknown> = {}) {
  const sent: string[] = []
  const filled: string[] = []
  const toasts: string[] = []
  mock.store(on, store)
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
  on('fs.write', (_, e) => (files.set(e.path, e.text), { value: undefined }))
  on('fs.remove', (_, e) => (files.delete(e.path), { value: undefined }))
  on('prompt.submit', (_, e) => (sent.push(e.text), { text: e.text }))
  on('prompt.fill', (_, e) => (filled.push(e.text), { isFilled: true }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'headroom' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { sent, filled, toasts }
}

test('first run: the tour runs on the simulated project, then hands over to the real one', async ($, on) => {
  const files = new Map<string, string>()
  const { sent, toasts } = world(on, files)
  await $.session.start({ cwd: '/w/neurofolio', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = async (re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text

  // 1/4 accept the drafted plan
  expect(toasts.at(-1)).toMatch(/Tour 1\/4/)
  expect(await text(/proposes 3 steps/)).toBeDefined()
  await ui.press({ key: 'main' })
  expect(toasts).toContain('Plan accepted · 0/3')

  // 2/4 the main key on a look step submits at once, naming the sandbox plan file
  expect(toasts.at(-1)).toMatch(/Tour 2\/4/)
  expect(await text(/hello from the headroom tour/)).toBeDefined()
  await ui.press({ key: 'main' })
  expect(sent.at(-1)).toMatch(/starting step 1\/3 "Say hello".*headroom-tour\/ladders\/practice\.json/)

  // 3/4 the agent's proposed tick: confirm with one key
  expect(toasts.at(-1)).toMatch(/Tour 3\/4/)
  expect(await text(/looks done · confirm ✓\?/)).toBeDefined()
  await ui.press({ key: 'main' })
  expect(toasts).toContain('✓ 1/3')

  // 4/4 back after 3 h
  expect(toasts.at(-1)).toMatch(/Tour 4\/4/)
  expect(await text(/Welcome back · 3 h 10 min/)).toBeDefined()
  await ui.press({ key: 'main' })
  expect(toasts.at(-1)).toBe('Tour done, now your real project.')

  // the real project now, the flag set, and nothing written outside the sandbox
  expect(await text(/headroom · neurofolio/)).toBeDefined()
  expect(await text(/No plan yet/)).toBeDefined()
  // the flag is set: a new session starts on the real project, no tour
  await $.session.start({ cwd: '/w/neurofolio', surface: 'terminal', isInteractive: true })
  expect(toasts.at(-1)).toBe('Tour done, now your real project.')
  expect([...files.keys()].every(p => p.startsWith(`${HOME}/.claude/headroom-tour/`))).toBe(true)
  await ui.unmount()
})

test('the tour skips with one key and does not come back', async ($, on) => {
  const files = new Map<string, string>()
  const { toasts } = world(on, files)
  await $.session.start({ cwd: '/w/app', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'skip' })
  expect(toasts.at(-1)).toMatch(/Tour skipped/)
  await $.session.start({ cwd: '/w/app', surface: 'terminal', isInteractive: true })
  expect(toasts.at(-1)).toMatch(/Tour skipped/)
  await ui.unmount()
})

test('real use: four gap wordings, and a do step lands as a draft', async ($, on) => {
  const files = new Map<string, string>()
  const { filled } = world(on, files, { toured: true })
  const dir = `${HOME}/.claude/headroom`
  const plan = {
    status: 'accepted',
    steps: [
      { t: 'Map the tickets', first: 'open the board', kind: 'look', base: true, done: true },
      { t: 'Check saving', first: 'open :10150 and press Save', kind: 'do', base: true, done: false },
    ],
  }
  files.set(`${dir}/ladders/app.json`, JSON.stringify(plan))
  const at = (agoMs: number) =>
    files.set(`${dir}/activity.jsonl`, JSON.stringify({ ts: new Date(NOW - agoMs).toISOString(), event: 'UserPromptSubmit', project: 'app', prompt: 'fix the save' }) + '\n')

  const cases: [number, RegExp][] = [
    [5 * 60_000, /▶ open :10150 and press Save/],
    [70 * 60_000, /away 1 h 10 min/],
    [28 * 3_600_000, /Welcome back · 1 d 4 h/],
    [3 * 86_400_000, /Long time no see/],
  ]
  for (const [ago, words] of cases) {
    at(ago)
    await $.session.start({ cwd: '/w/app', surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: words }))?.text).toBeDefined()
    if (ago === 5 * 60_000) {
      await ui.press({ key: 'main' })
      expect(filled.at(-1)).toMatch(/starting step 2\/2 "Check saving"/)
    }
    await ui.unmount()
  }
})
