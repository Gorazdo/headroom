// now/<session id>.json, written by the `now` tool: this chat's NOW and STEPS
export type Step = { t: string; state: 'done' | 'doing' | 'planned' }
export type Now = { now: string; next: string; steps: Step[] }
// cache/<ref>.json: the milestone issue and its sub-issues as gh last read them
export type Milestone = { ref: string; title: string; at: string; items: { t: string; closed: boolean; kind: string }[] }
// one chat from `claude agents --json`
export type Agent = { sessionId: string; name: string; state?: string; status?: string; startedAt: number | null }
// counted from activity.jsonl; sincePauseMs -1 = on a pause now, null = no prompts in the log
export type Today = { prompts: number; turns: number; chats: number; sincePauseMs: number | null }
export type View = {
  dir: string // HEADROOM_DIR, else ~/.claude/headroom
  cwd: string // the project folder: the milestone is kept per folder
  sessionId: string
  name: string // this chat's name in `claude agents`; follows /rename
  color: string | null // the /color name from the transcript; null: the fallback teal
  isBusy: boolean // Claude's turn
  now: Now | null
  ref: string | null // owner/repo#number, from milestones.json
  milestone: Milestone | null
  agents: Agent[] | null // null: not read yet
  today: Today | null
  lastStopAt: number | null // this chat's last finished turn
  touched: Record<string, number> // session id → its last line in the log
  at: number // now, in whole minutes
}

declare module 'claude-code' {
  interface PluginState {
    headroom: { view: Shaped<View> }
  }
}
