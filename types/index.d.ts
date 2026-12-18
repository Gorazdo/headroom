// The plan file (<dir>/ladders/<project>.json): the agent writes it, the pane reads it.
export type Step = {
  t: string // up to 30 chars, starts with a verb
  first: string // an action under 2 minutes
  kind: 'look' | 'do' // look changes nothing: no edits, no push, no merge
  base?: boolean // the day's minimum
  done?: boolean // only the owner sets it, from the pane
  doneAt?: string // ISO time the owner ticked it (the pane writes it), for "steps this week"
  parked?: boolean // put aside from the pane: never lost, the cursor skips it
  maybeDone?: boolean // the agent proposes a tick; the pane asks "confirm ✓?"
}
export type Plan = { title?: string; status: 'draft' | 'accepted' | 'paused'; steps: Step[] }
// headroom's own onboarding, a plan like any other (<dir>/ladders/_onboarding.json), ticked by real events
export type Onboarding = Plan & {
  source?: string // the marketplace it came from (installed_plugins.json); absent under --plugin-dir
  installedAt?: string
  startedAt: string
}
// one chat from `claude agents --json`
export type Chat = {
  id: string
  sessionId: string // the log's session_id, for "last touched"
  name: string
  at: number | null // startedAt; null when claude agents does not say
  state: string // as claude agents says it, a blocked one as "idle"
  label: string // what the pane prints: waiting on you · old · the state
  isHeadroom: boolean
  isBlocked: boolean // stopped to ask the owner (never the Headroom chat)
  isWaiting: boolean // blocked and touched within a day: this counts as waiting on you
  isStale: boolean // blocked and untouched for over a day: never counted, never marked
  quietDays: number
}
// counted from the log and the plans; null where there is no data yet (drawn as —)
export type Stats = {
  prompts: number
  chats: number
  projects: number
  activeMs: number | null // ≈: the gaps under 5 min between today's events, summed
  sincePauseMs: number | null // since the last 15-min gap between prompts; -1 = on a pause now
  weekDone: number | null // steps ticked in the last 7 days (doneAt)
  parked: number | null
  week: number[] // prompts a day, the last 7 days, today last
}
// waiting.json in the data dir, written by the agent: things blocked on the owner, each with a recommended answer
export type Waiting = {
  id: string
  title: string // what waits, a few words
  why?: string // what it is, one line
  rec: string // the recommended answer, short
  send?: string // the prompt sent when the owner accepts; default: the title and the recommendation
  isSession?: boolean // a blocked background chat from `claude agents --json`, not from the file
}
// parked.json in the data dir: stray thoughts, newest first, parked without a prompt
export type Parked = { text: string; at: string; project?: string }
// handoff/<project>.json, written by the handoff tool before the agent stops
export type Handoff = { leftOff: string; next: string; at: string; ageMs?: number } // ageMs: the pane adds it on reading
export type Screen = 'onb' | 'plan' | 'today' | 'chat'
export type View = {
  dir: string // the data dir: HEADROOM_DIR, else ~/.claude/headroom
  log: string
  installed: string // installed_plugins.json (HEADROOM_INSTALLED moves it, for tests)
  project: string
  plan: Plan | null
  onb: Onboarding | null
  hasAnyPlan: boolean // any ladders/*.json besides the onboarding
  stats: Stats | null
  chats: Chat[] | null // null: not read yet, or claude agents did not answer
  gapMs: number | null
  lastPrompt: string | null
  cursor: number // the current step, -1 when none is open
  running: number // the step whose first action was sent, -1 for none
  isResumed: boolean // "continue as is" after a long gap
  screen: Screen | null // null: onboarding until there is a plan here, then the plan
  explain: number // 0, or 1..4 while "how it works" runs
  waiting: Waiting[] // from waiting.json; blocked sessions are added from chats when drawn
  parked: Parked[]
  handoff: Handoff | null
  card: string | null // the id of the waiting item whose card is open
  fb: string // the one reserved feedback line
}

declare module 'claude-code' {
  interface PluginState {
    headroom: { view: Shaped<View>; focused: string | null }
  }
}
