export type AgentState = 'running' | 'stuck' | 'done' | 'failed' | 'review' | 'shipped'

export type AgentPr = { number?: number; state?: string; url?: string }

export type AgentId = 'grok' | 'codex' | 'gemini'

export type AgentTask = {
  name: string
  // Which coding agent runs it, its label ('Grok', 'Codex', 'Gemini'), the model asked for ('' for the CLI's own
  // default) and the branch its worktree is on.
  agent: AgentId
  label: string
  model: string
  branch: string
  state: AgentState
  running: boolean
  tokens: number
  events: number
  idle: number
  started: number
  elapsed: number
  activity: string
  last: string
  files: number
  added: number
  removed: number
  hit_limit: boolean
  // The run's exit code, null while it runs or when it was stopped from outside; `ended` is when it exited.
  exit_code: string | null
  ended: number
  // Why a stopped task needs review (turn limit, a nonzero exit, an unreviewed diff); '' otherwise.
  why: string
  // The owning session was already told about this run.
  claimed: boolean
  limited: boolean
  pr: AgentPr
  repo: string
  dismissed: boolean
  // The Claude session that started the task; '' for one started outside Claude.
  owner: string
  worktree: string
}

export type AgentEntry = { kind: 'text' | 'thought' | 'tool'; body: string }

export type AgentDetail = AgentTask & {
  brief: string
  meta: { [key: string]: string }
  diffstat: string
  stderr: string
  total: number
  entries: AgentEntry[]
}

export type AgentDraft = {
  name: string
  repo: string
  brief: string
  followup: string
  show: boolean
  model: string
  turns: string
  agent: AgentId
}

declare module 'claude-code' {
  interface PluginState {
    'weird-code': {
      // Each agent's CLI, label and whether it is installed, from agent-watch.py --backends.
      backends: { [agent: string]: { label: string; cli: string; model: string; installed: boolean } }
      // Each agent's logo SVG, read from the plugin's assets at session start.
      logos: { [agent: string]: string }
      board: AgentTask[]
      error: string
      selected: string
      detail: AgentDetail | null
      notice: string
      open: string[]
      draft: AgentDraft
      bandOpen: boolean
      showArchived: boolean
      reviewSent: string[]
    }
  }
}
