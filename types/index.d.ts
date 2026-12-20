// now/<session id>.json, written by the `now` tool: this chat's NOW and STEPS, its milestone and its ticket
export type Step = { t: string; state: 'done' | 'doing' | 'planned' }
export type Now = { now: string; next: string; steps: Step[]; milestone: string; ticket: number } // ticket 0: none
// another chat's note, as CHATS reads it
export type Note = { done: number; doing: number; total: number; ref: string; ticket: number }
// cache/<ref>.json: the milestone issue and its sub-issues as gh last read them
export type Milestone = { ref: string; title: string; at: string; next: number | null; items: { n: number; t: string; closed: boolean; closedAt: string | null; kind: string }[] }
// one chat from `claude agents --json`
export type Agent = { sessionId: string; cwd: string; name: string; state?: string; status?: string; startedAt: number | null }
export type View = {
  dir: string // HEADROOM_DIR, else ~/.claude/headroom
  cwd: string // the project folder: the fallback milestone is kept per folder
  sessionId: string
  name: string // this chat's name in `claude agents`; follows /rename
  color: string | null // the /color name from the transcript; null: the fallback teal
  colors: Record<string, string> // every chat's /color name, by session id; absent: plain
  isBusy: boolean // Claude's turn
  now: Now | null
  ref: string | null // owner/repo#number: this chat's own, else its folder's
  folders: Record<string, string> // milestones.json: folder → ref
  milestone: Milestone | null
  agents: Agent[] | null // null: not read yet
  notes: Record<string, Note> // session id → that chat's note
  lastStopAt: number | null // this chat's last finished turn
  touched: Record<string, number> // session id → its last line in the log
  at: number // now, in whole minutes
}

declare module 'claude-code' {
  interface PluginState {
    headroom: { view: Shaped<View> }
  }
}
