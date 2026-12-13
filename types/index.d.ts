// The plan file (~/.claude/headroom/ladders/<project>.json): the agent writes it, the pane reads it.
export type Step = {
  t: string // up to 30 chars, starts with a verb
  first: string // an action under 2 minutes
  kind: 'look' | 'do' // look changes nothing: no edits, no push, no merge
  base?: boolean // the day's minimum
  done?: boolean // only the owner sets it, from the pane
  maybeDone?: boolean // the agent proposes a tick; the pane asks "confirm ✓?"
}
export type Plan = { title?: string; status: 'draft' | 'accepted' | 'paused'; steps: Step[] }
export type Where = { dir: string; log: string; project: string }
export type View = Where & {
  real: Where // where real use reads; the tour swaps only the top-level dir/log/project
  plan: Plan | null
  gapMs: number | null
  lastPrompt: string | null
  cursor: number // the current step, -1 when all are done
  running: number // the step whose first action was sent, -1 for none
  isResumed: boolean // "continue as is" after a long gap
  tour: number | null // 0..3 while the tour runs
}

declare module 'claude-code' {
  interface PluginState {
    headroom: { view: Shaped<View> }
  }
}
