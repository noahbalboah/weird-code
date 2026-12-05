import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { CHAT_LABEL, compose, footer, header, route } from './chat'
import type { ChatFile } from './chat'
import { LOGOS } from './logos'
import type { AgentDetail, AgentDraft, AgentEntry, AgentId, AgentState, AgentTask } from '../types'

const PANE = 'agent-board'
const TITLE = "Weir'd Code"
const board = atom({ plugin: 'weird-code', key: 'board' } as const, [] as AgentTask[])
const error = atom({ plugin: 'weird-code', key: 'error' } as const, '')
const selected = atom({ plugin: 'weird-code', key: 'selected' } as const, '')
const detail = atom({ plugin: 'weird-code', key: 'detail' } as const, null as AgentDetail | null)
const notice = atom({ plugin: 'weird-code', key: 'notice' } as const, '')
// Tool-call groups the person expanded in a transcript, by `<task>:<index>`.
const open = atom({ plugin: 'weird-code', key: 'open' } as const, [] as string[])
const draft = atom(
  { plugin: 'weird-code', key: 'draft' } as const,
  { name: '', repo: '', brief: '', followup: '', show: false, model: 'grok-4.7', turns: '', agent: 'grok' } as AgentDraft,
)
const backends = atom({ plugin: 'weird-code', key: 'backends' } as const, {} as {
  [agent: string]: { label: string; cli: string; model: string; installed: boolean }
})
// The models each agent's picker offers; '' leaves the choice to the CLI's own configuration.
const MODELS: Record<AgentId, { value: string; label: string }[]> = {
  grok: [
    { value: 'grok-4.7', label: 'grok-4.7' },
    { value: 'grok-4.6', label: 'grok-4.6' },
    { value: 'grok-4.5', label: 'grok-4.5' },
  ],
  codex: [{ value: '', label: 'Codex default' }],
  gemini: [{ value: '', label: 'Antigravity default' }],
}
const AGENT_IDS: AgentId[] = ['grok', 'codex', 'gemini']
const AGENT_LABEL: Record<string, string> = { grok: 'Grok', codex: 'Codex', gemini: 'Gemini' }
// The pane's new-task view, selected like a task.
const NEW = '+new'
const bandOpen = atom({ plugin: 'weird-code', key: 'bandOpen' } as const, false)
const showArchived = atom({ plugin: 'weird-code', key: 'showArchived' } as const, false)
// Tasks this session already asked Claude to review, until they run again: the buttons say Sent and do nothing.
const reviewSent = atom({ plugin: 'weird-code', key: 'reviewSent' } as const, [] as string[])

const COLOR: Record<AgentState, string> = {
  running: '#4a8cf7',
  stuck: '#e3a008',
  done: '#2fa36b',
  failed: '#e0662f',
  review: '#3fb6c8',
  shipped: '#8b5cf6',
}
const LABEL: Record<AgentState, string> = {
  running: 'Running',
  stuck: 'Needs a look',
  done: 'Ready to review',
  failed: 'Failed',
  review: 'PR open',
  shipped: 'Shipped',
}
// The band shows running tasks and ones that changed in the last half hour.
const RECENT_S = 1800

const dur = (s: number) =>
  s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
const kilo = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(1)}M`)
const today = (tasks: AgentTask[], now: number) =>
  tasks.filter(t => now - t.started < 86400).reduce((sum, t) => sum + t.tokens, 0)
// A run's time as T3 Code shows it: 58s, 1m 58s, 2h 5m.
const clockTime = (s: number) =>
  s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
// The state dot on a hand-off row's logo, ringed in the row's background so it reads over any logo.
const dot = (c: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.5" fill="${c}" stroke="#141414" stroke-width="2"/></svg>`
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// Sizes on a Box are cells; an Svg is measured in CSS pixels, so every glyph is an Svg. SMIL (the spinner) plays only
// in an interactive Svg.
function glyph(state: AgentState): string {
  const c = COLOR[state]
  const body =
    state === 'running'
      ? `<circle cx="10" cy="10" r="7" fill="none" stroke="${c}" stroke-opacity="0.25" stroke-width="3"/><path d="M10 3 a7 7 0 0 1 7 7" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"><animateTransform attributeName="transform" type="rotate" from="0 10 10" to="360 10 10" dur="0.9s" repeatCount="indefinite"/></path>`
      : state === 'stuck'
        ? `<path d="M10 2 L19 18 L1 18 Z" fill="${c}" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 7.5 V12" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><circle cx="10" cy="15" r="1.3" fill="#fff"/>`
        : state === 'failed'
          ? `<circle cx="10" cy="10" r="9" fill="${c}"/><path d="M6.5 6.5 L13.5 13.5 M13.5 6.5 L6.5 13.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`
          : state === 'shipped' || state === 'review'
            ? `<circle cx="10" cy="10" r="9" fill="${c}"/><circle cx="7" cy="6" r="1.6" fill="#fff"/><circle cx="7" cy="14" r="1.6" fill="#fff"/><circle cx="13.5" cy="11" r="1.6" fill="#fff"/><path d="M7 7.5 V12.5 M7 9 C7 11 13.5 9 13.5 9.5" fill="none" stroke="#fff" stroke-width="1.5"/>`
            : `<circle cx="10" cy="10" r="9" fill="${c}"/><path d="M5.5 10.5 L8.5 13.5 L14.5 6.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">${body}</svg>`
}
// Lines added (green) against removed (red), as Conductor shows them.
function diffBar(add: number, rem: number): string {
  const total = Math.max(1, add + rem)
  const g = Math.round((add / total) * 40)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="6" viewBox="0 0 40 6"><rect width="40" height="6" rx="3" fill="#3a3a3a"/><rect width="${g}" height="6" rx="3" fill="#2fa36b"/><rect x="${g}" width="${40 - g}" height="6" rx="3" fill="#e0662f" opacity="${rem ? 1 : 0}"/></svg>`
}

const reviewPrompt = (t: AgentTask) =>
  `${t.label} task ${t.name}: ${LABEL[t.state].toLowerCase()}. Review it the agent-delegate way: agent_status for its ` +
  `summary, agent_diff for what really changed, run the checks in its worktree, then commit, push ${t.branch} and open ` +
  `the PR if it holds up, or send one follow-up or agent_archive it if not. Tell me the outcome in two lines.`

async function askReview($: EngineInterface, t: AgentTask) {
  const name = t.name
  let first = false
  await update($, reviewSent, x => {
    first = !x.includes(name)
    return first ? [...x, name] : x
  })
  if (!first) {
    $.ui.toast(`Already sent ${name} to Claude`)
    return
  }
  $.ui.toast(`Sent ${name} to Claude for review`)
  await $.prompt.submit({ text: reviewPrompt(t) })
}

// A task started from the pane belongs to this session, as one started by Claude's agent_start does.
async function run($: EngineInterface, args: string[]) {
  return $.process.run(['python3', `${$.plugin.root}/bin/agent-watch.py`, ...args], {
    env: { GROK_OWNER: await $.session.id() },
  })
}

// What each task was at the last read, so the gone-quiet toast fires once, never on every refresh.
const seen = new Map<string, { running: boolean; state: AgentState }>()
// Runs this module already tried to report, by `<task>:<ended>`, so a refused claim is not retried every refresh.
const reported = new Set<string>()
// A run that exited longer ago than this (while no session of its owner was open) is not reported late.
const REPORT_WINDOW_S = 6 * 3600
// A follow-up sent in this minute wins over the automatic review.
const REVIEW_GRACE_S = 60
// A run that ends after this load is eligible even when the six-hour window has passed.
const moduleStarted = Date.now() / 1000
// The 5s poll must not start a second --json while one refresh is still running. A refresh that arrives
// during it, including one from a button, waits and shares a single follow-up pass.
let refreshFlight: Promise<void> | null = null
let refreshAgain = false
// Turns addressed to an agent (`@grok …`), by turn id, from the turn's start to its first step.
const routed = new Map<string, { agent: AgentId; message: string }>()
type ChatEvent = {
  kind?: string
  body?: string
  model?: string
  effort?: string
  tokens?: number
  seconds?: number
  files?: ChatFile[]
}

// The moment a run this session started exits, its outcome goes to this session as a prompt of its own: why it
// stopped, the agent's last words and the diffstat. The claim (a lock file per run) makes it one message per run, and the
// exit file, not this module's memory, decides it, so a run that ended during a reload is still reported.
async function report($: EngineInterface, t: AgentTask) {
  const key = `${t.name}:${t.ended}`
  if (reported.has(key)) return
  reported.add(key)
  $.ui.toast(`${t.label} ${t.name}: ${t.why || LABEL[t.state].toLowerCase()}`)
  const c = await run($, ['--claim', t.name, await $.session.id()])
  if (c.exitCode !== 0) return
  const n = await run($, ['--notice', t.name])
  await update($, reviewSent, x => (x.includes(t.name) ? x : [...x, t.name]))
  void $.prompt.submit({ text: n.exitCode === 0 ? n.stdout.trim() : reviewPrompt(t) })
}

function refresh($: EngineInterface): Promise<void> {
  if (refreshFlight) {
    refreshAgain = true
    return refreshFlight
  }
  refreshFlight = (async () => {
    try {
      do {
        refreshAgain = false
        await refreshOnce($)
      } while (refreshAgain)
    } catch (err) {
      // A rejected engine call (a timed-out run, a refused write) shows in the pane instead of vanishing.
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      await update($, error, () => `refresh failed at ${new Date().toLocaleTimeString()}: ${msg}`.slice(0, 200)).catch(
        () => undefined,
      )
    } finally {
      refreshFlight = null
    }
  })()
  return refreshFlight
}

async function refreshOnce($: EngineInterface) {
  const r = await run($, ['--json'])
  if (r.exitCode !== 0) {
    await update($, error, () => r.stderr.slice(0, 200) || 'agent-watch failed')
    return
  }
  const all = JSON.parse(r.stdout) as AgentTask[]
  // Each session's pane, band, status and toasts show only the tasks it started.
  const sid = await $.session.id()
  const tasks = all.filter(t => t.owner === sid)
  const now = Date.now() / 1000
  for (const t of tasks) {
    const was = seen.get(t.name)
    const quiet = was?.running === true && t.running && was.state === 'running' && t.state === 'stuck'
    if (quiet) $.ui.toast(`${t.label} ${t.name} has gone quiet`)
    seen.set(t.name, { running: t.running, state: t.state })
    if (t.running) await update($, reviewSent, x => (x.includes(t.name) ? x.filter(n => n !== t.name) : x))
    // Settled means the run has stopped in done, failed, or stuck. Eligibility does not depend on this session
    // having watched it leave `running`: a reload, or a refresh that was still in flight when it finished, still asks.
    const settled = !t.running && (t.state === 'done' || t.state === 'failed' || t.state === 'stuck')
    const inWindow = t.ended >= moduleStarted || now - t.ended < REPORT_WINDOW_S
    const due =
      settled && !t.dismissed && !t.claimed && t.ended > 0 && inWindow && now - t.ended >= REVIEW_GRACE_S
    if (due) void report($, t)
  }
  await update($, board, () => tasks)
  // The new-task form starts on the repo of the latest task that recorded one.
  const wt = all.find(t => t.worktree !== '')?.worktree ?? ''
  const repo = wt.includes('/.worktrees/') ? wt.slice(0, wt.indexOf('/.worktrees/')) : ''
  if (repo !== '') await update($, draft, x => (x.repo === '' ? { ...x, repo } : x))
  await update($, error, () => '')
  const running = tasks.filter(t => t.running).length
  $.ui.status(running > 0 ? `Agents: ${running} running` : undefined)
  const name = await read($, selected)
  if (name !== '') {
    const d = await run($, ['--detail', name])
    if (d.exitCode === 0) await update($, detail, () => JSON.parse(d.stdout) as AgentDetail)
  }
}

async function pick($: EngineInterface, name: string) {
  await update($, selected, () => name)
  await update($, detail, () => null)
  await refresh($)
}

async function action($: EngineInterface, args: string[]) {
  const r = await run($, args)
  const line = (r.exitCode === 0 ? r.stdout : r.stderr).trim().split('\n').pop() || 'done'
  await update($, notice, () => line)
  $.ui.toast(line)
  await refresh($)
}

// Consecutive tool calls fold into one group, so the agent's own words stand out.
type Block = { kind: 'text' | 'thought'; body: string } | { kind: 'tools'; items: string[]; at: number }
function blocks(entries: AgentEntry[]): Block[] {
  const out: Block[] = []
  entries.forEach((x, i) => {
    const last = out[out.length - 1]
    if (x.kind === 'tool') {
      if (last && last.kind === 'tools') last.items.push(x.body)
      else out.push({ kind: 'tools', items: [x.body], at: i })
    } else out.push({ kind: x.kind, body: x.body })
  })
  return out
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'weird', description: "Open the Weir'd Code agent pane" })
    await $.command.register({
      name: 'weird-setup',
      description: 'Check which agent CLIs are installed and signed in, and what to run for the rest',
    })
    await update($, selected, () => '')
    const b = await run($, ['--backends'])
    if (b.exitCode === 0) await update($, backends, () => JSON.parse(b.stdout))
    void refresh($)
    $.clock.every(5000, () => void refresh($))

    return next(e)
  })

  // Every change of the session's state (a turn starting or ending, a prompt waiting) refreshes too, so a run that
  // ended is reported when the session goes idle even if the timer has stopped firing.
  on('session.state', async ($, e, next) => {
    void refresh($)
    return next(e)
  })

  // A prompt addressed to an agent (`@grok fix the header`) is answered by that agent, working in this folder:
  // `turn.start` notes the turn, and the turn's first step streams the agent's run as the reply. Claude is not
  // called for that turn, and the reply is an ordinary message in the transcript, so Claude reads it afterwards.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const to = route(e.text)
      if (to) routed.set(e.turnId, to)
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const to = e.agentId === undefined && e.index === 0 ? routed.get(e.turnId) : undefined
    if (!to) return yield* next(e)
    routed.delete(e.turnId)
    const label = CHAT_LABEL[to.agent]
    // Text is the reply and is kept; the agent's tool calls and thinking go out as thinking, shown and not kept.
    let answer = ''
    let block = -1
    let last: 'text' | 'thinking' | '' = ''
    const piece = (kind: 'text' | 'thinking', text: string) => {
      if (kind !== last) block += 1
      last = kind
      if (kind === 'text') answer += text
      return { kind, index: block, text }
    }
    // Words after a tool call or a thought are a new message: the CLIs send a message in pieces and mark no end to it.
    const gap = () =>
      last !== 'thinking' || answer === '' || answer.endsWith('\n\n') ? '' : answer.endsWith('\n') ? '\n' : '\n\n'
    const done = () => ({ turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: 'end_turn' as const, usage: null })

    if (to.message === '') {
      yield piece('text', `${header(label, '', '')}Say what you want ${label} to do after \`@${to.agent}\`.`)
      yield { kind: 'stop', stopReason: 'end_turn', usage: null }
      return done()
    }
    // A failure in here must not fall through to Claude: a hook that throws is skipped and the step goes on beneath.
    try {
      const sid = await $.session.id()
      const cwd = await $.session.cwd()
      const script = `${$.plugin.root}/bin/agent-chat.py`
      const mode = await $.state.get({ plugin: 'engine', key: 'mode' }).then(
        r => r.value,
        () => undefined,
      )
      // Two tries at most: a conversation the CLI no longer has is started again with the whole chat.
      for (let attempt = 0; attempt < 2; attempt++) {
        const st = await $.process.run(['python3', script, 'state', to.agent, '--chat', sid])
        const state = (st.exitCode === 0 ? JSON.parse(st.stdout || '{}') : {}) as { conversation?: string; seen?: string }
        const resumed = typeof state.conversation === 'string' && state.conversation !== '' && typeof state.seen === 'string'
        let found = resumed ? await $.session.messages({ after: state.seen }) : await $.session.messages({ last: 200 })
        let isCaughtUp = resumed
        if ('deny' in found) {
          found = await $.session.messages({ last: 200 })
          isCaughtUp = false
        }
        const all = 'deny' in found ? [] : found
        // The last message is this prompt itself.
        const seen = all.at(-1)?.uuid ?? ''
        const input = compose(all.slice(0, -1), to.message, label, isCaughtUp)
        const argv = ['python3', script, 'run', to.agent, cwd, '-', '--chat', sid, '--seen', seen]
        if (mode === 'plan') argv.push('--read-only')
        let isLost = false
        let rest = ''
        for await (const c of $.process.spawn({ argv, input })) {
          if (!('text' in c) || c.stream !== 'stdout') continue
          const lines = (rest + c.text).split('\n')
          rest = lines.pop() ?? ''
          for (const line of lines) {
            if (line.trim() === '') continue
            let ev: ChatEvent
            try {
              ev = JSON.parse(line) as ChatEvent
            } catch {
              continue
            }
            const body = ev.body ?? ''
            if (ev.kind === 'start') {
              const notes = [...(attempt > 0 ? ['new conversation'] : []), ...(mode === 'plan' ? ['read-only'] : [])]
              yield piece('text', header(label, ev.model ?? '', ev.effort ?? '', notes))
            } else if (ev.kind === 'text') yield piece('text', gap() + body)
            else if (ev.kind === 'thought') yield piece('thinking', body)
            else if (ev.kind === 'tool') yield piece('thinking', `\n${body}\n`)
            else if (ev.kind === 'error')
              yield piece('text', `${answer === '' ? header(label, '', '') : '\n\n'}> ${body.split('\n').join('\n> ')}\n`)
            else if (ev.kind === 'lost') isLost = true
            else if (ev.kind === 'done') yield piece('text', footer(ev.files ?? [], ev.tokens ?? 0, ev.seconds ?? 0))
          }
        }
        if (!isLost) break
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      yield piece('text', `${answer === '' ? header(label, '', '') : '\n\n'}> ${label} could not run: ${why.slice(0, 300)}\n`)
    }
    if (answer === '') yield piece('text', `${header(label, '', '')}> ${label} did not answer.\n`)
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    return done()
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Svg, Button, Code, Input, Link, Select } = $.ui.resolve(e)
    const tasks = await read($, board)
    const err = await read($, error)
    const name = await read($, selected)
    const note = await read($, notice)
    const dr = await read($, draft)
    const sent = await read($, reviewSent)
    const lg = LOGOS
    const logo = (agent: string, px: number) =>
      lg[agent] ? <Svg source={lg[agent]} alt={AGENT_LABEL[agent] ?? agent} width={px} height={px} /> : null
    const icon = (s: AgentState, px: number) => (
      <Svg source={glyph(s)} alt={LABEL[s]} width={px} height={px} isInteractive={s === 'running' ? true : undefined} />
    )
    const prChip = (t: AgentTask) =>
      t.pr.url ? (
        <Link href={t.pr.url} label={`PR #${t.pr.number} · ${(t.pr.state ?? '').toLowerCase()}`} />
      ) : null

    if (name === NEW) {
      const repos = [...new Set(tasks.map(t => t.repo).filter(r => r !== ''))]
      const repoChoice = repos.includes(dr.repo) ? dr.repo : dr.repo === '' && repos.length > 0 ? repos[0] : 'other'
      const slug = (b: string) =>
        b
          .toLowerCase()
          .replace(/[^a-z0-9 ]+/g, ' ')
          .split(' ')
          .filter(w => w.length > 2)
          .slice(0, 4)
          .join('-')
          .slice(0, 40)
      const suggested = slug(dr.brief)
      const finalName = (dr.name.trim() || suggested).replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '')
      const finalRepo = repoChoice === 'other' ? dr.repo.trim() : repoChoice
      const bk = await read($, backends)
      const agent: AgentId = dr.agent ?? 'grok'
      const who = bk[agent]?.label ?? agent
      const installed = bk[agent]?.installed !== false
      const ready = finalName !== '' && finalRepo !== '' && dr.brief.trim().length >= 20 && installed
      const start = () => {
        if (!installed) {
          void update($, notice, () => `${who} needs the ${bk[agent]?.cli ?? agent} CLI installed and signed in.`)
          return
        }
        if (!ready) {
          void update($, notice, () => 'Write a brief of at least a sentence, and pick a repo.')
          return
        }
        void update($, draft, x => ({ ...x, name: '', brief: '' }))
        void pick($, '')
        void action($, ['--start', finalName, finalRepo, dr.brief.trim(), agent === 'grok' ? dr.turns : '', dr.model, agent])
      }
      const field = (title: string, hint: string, child: unknown) => (
        <Box flexDirection="column" gap="xs" key={`f-${title}`}>
          <Text weight="semibold">{title}</Text>
          <Text dimColor size="footnote">
            {hint}
          </Text>
          {child}
        </Box>
      )
      const card = { borderStyle: 'round', borderColor: '#2e2e2e', backgroundColor: '#202020', paddingX: 'sm', paddingY: 'sm' } as const
      return (
        <Box flexDirection="column" gap="md" padding="sm">
          <Button key="back" plain dimColor onPress={() => void pick($, '')}>
            ‹ All tasks
          </Button>
          <Box flexDirection="column" gap="xs">
            <Text size="title" weight="semibold">
              New task
            </Text>
            <Text dimColor size="footnote">
              The agent works in its own worktree and never commits. When it finishes, Claude reviews the diff and lands it.
            </Text>
          </Box>
          <Box flexDirection="column" gap="md" {...card}>
            {field(
              'Agent',
              'Who does the work. It sees only the brief, none of this conversation.',
              <Select
                key="new-agent"
                options={AGENT_IDS.map(a => ({
                  value: a,
                  label: `${bk[a]?.label ?? a}${bk[a] && !bk[a].installed ? ` (${bk[a].cli} not installed)` : ''}`,
                }))}
                value={agent}
                onSelect={v =>
                  void update($, draft, x => ({ ...x, agent: v as AgentId, model: MODELS[v as AgentId][0]?.value ?? '' }))
                }
              />,
            )}
            {field(
              `What should ${who} do?`,
              'The problem and its evidence, the files or area, what done looks like, and the checks to run.',
              <Input
                key="new-brief"
                autoFocus
                placeholder="e.g. The Options window's language list overflows at 1280x720 in pt-BR; fit it and run cargo test -p co-ui"
                submitLabel="Start"
                value={dr.brief}
                onInput={v => void update($, draft, x => ({ ...x, brief: v }))}
                onSubmit={() => start()}
              />,
            )}
            {dr.brief.trim() !== '' && (
              <Box flexDirection="column" borderStyle="round" borderColor="#2a2a2a" paddingX="sm" paddingY="xs">
                <Text dimColor size="caption" weight="semibold">
                  BRIEF
                </Text>
                <Text size="footnote">{dr.brief}</Text>
              </Box>
            )}
            {field(
              'Repo',
              `The checkout ${who} branches from; its worktree goes in <repo>/.worktrees.`,
              <Box flexDirection="column" gap="xs">
                <Select
                  key="new-repo"
                  options={[...repos.map(r => ({ value: r, label: r.split('/').slice(-2).join('/') })), { value: 'other', label: 'Other path…' }]}
                  value={repoChoice}
                  onSelect={v => void update($, draft, x => ({ ...x, repo: v === 'other' ? '' : v }))}
                />
                {repoChoice === 'other' && (
                  <Input
                    key="new-repo-path"
                    placeholder="/absolute/path/to/a/git/checkout"
                    value={dr.repo}
                    onInput={v => void update($, draft, x => ({ ...x, repo: v }))}
                    onSubmit={v => void update($, draft, x => ({ ...x, repo: v }))}
                  />
                )}
              </Box>,
            )}
            <Box flexDirection="row" gap="md" flexWrap="wrap">
              {field(
                'Name',
                suggested ? `Leave empty for ${suggested}` : 'Lowercase words with dashes',
                <Input
                  key="new-name"
                  placeholder={suggested || 'fix-login-overflow'}
                  value={dr.name}
                  onInput={v => void update($, draft, x => ({ ...x, name: v }))}
                  onSubmit={v => void update($, draft, x => ({ ...x, name: v }))}
                />,
              )}
              {field(
                'Model',
                agent === 'grok' ? 'Flat subscription: 4.7 unless it misbehaves' : 'Set in the CLI\'s own config',
                <Select
                  key="new-model"
                  options={MODELS[agent]}
                  value={MODELS[agent].some(m => m.value === dr.model) ? dr.model : (MODELS[agent][0]?.value ?? '')}
                  onSelect={v => void update($, draft, x => ({ ...x, model: v }))}
                />,
              )}
              {agent === 'grok' && field(
                'Turn limit',
                'Default is $GROK_MAX_TURNS, else 150; a follow-up gets at least 150',
                <Select
                  key="new-turns"
                  options={[
                    { value: '', label: 'Default' },
                    { value: '60', label: '60 turns' },
                    { value: '150', label: '150 turns' },
                    { value: '250', label: '250 turns' },
                  ]}
                  value={dr.turns}
                  onSelect={v => void update($, draft, x => ({ ...x, turns: v }))}
                />,
              )}
            </Box>
          </Box>
          <Box flexDirection="row" alignItems="center" gap="sm">
            <Button key="new-start" label={`Hand ${finalName || 'task'} to ${who}`} variant="primary" onPress={() => start()} />
            <Text dimColor size="footnote">
              {ready
                ? `in ${finalRepo.split('/').slice(-1)[0]} · ${who}${dr.model ? ` ${dr.model}` : ''}${agent === 'grok' && dr.turns !== '' ? ` · ${dr.turns} turns` : ''}`
                : installed
                  ? 'needs a brief and a repo'
                  : `${bk[agent]?.cli ?? agent} is not installed`}
            </Text>
          </Box>
          {note !== '' && (
            <Text dimColor size="footnote">
              {note}
            </Text>
          )}
        </Box>
      )
    }

    if (name !== '') {
      const d = await read($, detail)
      const t = d ?? tasks.find(x => x.name === name)
      const opened = await read($, open)
      return (
        <Box flexDirection="column" gap="sm" padding="sm">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            <Button key="back" plain dimColor onPress={() => void pick($, '')}>
              ‹ All tasks
            </Button>
            {t && (
              <Text dimColor tabular>
                {LABEL[t.state]} · {dur(t.elapsed)}
              </Text>
            )}
          </Box>
          <Box flexDirection="row" alignItems="center" gap="sm">
            {t && icon(t.state, 16)}
            <Text weight="semibold">{name}</Text>
            {t && logo(t.agent, 14)}
            {t && (
              <Text dimColor size="footnote">
                {t.label}
              </Text>
            )}
            {t && prChip(t)}
          </Box>
          {d === null && <Text dimColor>Loading…</Text>}
          {d && (
            <Box flexDirection="column" gap="sm">
              <Box flexDirection="row" alignItems="center" gap="sm">
                <Svg source={diffBar(d.added, d.removed)} alt={`+${d.added} −${d.removed}`} width={40} height={6} />
                <Text dimColor size="footnote" tabular>
                  +{d.added} −{d.removed} · {d.label}{d.model ? ` ${d.model}` : ''} · {kilo(d.tokens)} tokens · {d.total} steps
                  {d.meta.started ? ` · started ${d.meta.started.replace('T', ' ').replace('Z', ' UTC')}` : ''}
                </Text>
              </Box>
              {d.running && d.activity !== '' && (
                <Text mono size="footnote" wrap="truncate-end">
                  ▸ {d.activity}
                </Text>
              )}
              {!d.running && d.why !== '' && d.state !== 'shipped' && d.state !== 'review' && (
                <Text color={COLOR[d.state]}>
                  {d.why.charAt(0).toUpperCase() + d.why.slice(1)}
                  {d.hit_limit ? '; check the diff, then follow up.' : '.'}
                </Text>
              )}
              <Box flexDirection="row" gap="sm" flexWrap="wrap">
                {d.running && (
                  <Button key="stop" label="Stop" onPress={() => void action($, ['--stop', name])} />
                )}
                {!d.running && d.state !== 'shipped' && d.state !== 'review' && (
                  <Button
                    key="review"
                    label={sent.includes(name) ? 'Sent to Claude ✓' : 'Ask Claude to review'}
                    variant="primary"
                    onPress={() => void askReview($, d)}
                  />
                )}
                {!d.running && !d.dismissed && (
                  <Button
                    key="archive"
                    label="Archive"
                    onPress={async () => {
                      await action($, ['--dismiss', name])
                      await pick($, '')
                    }}
                  />
                )}
                {d.dismissed && <Button key="restore" label="Restore" onPress={() => void action($, ['--restore', name])} />}
                {d.state === 'shipped' && d.worktree !== '' && (
                  <Button key="cleanup" label="Clean up worktree" onPress={() => void action($, ['--cleanup', name])} />
                )}
              </Box>
              {!d.running && d.state !== 'shipped' && (
                <Input
                  key="followup"
                  placeholder={`Follow up: tell ${d.label} what to change, then press Enter`}
                  submitLabel="Send"
                  value={dr.followup}
                  onInput={v => void update($, draft, x => ({ ...x, followup: v }))}
                  onSubmit={v => {
                    if (v.trim() === '') return
                    void update($, draft, x => ({ ...x, followup: '' }))
                    void action($, ['--followup', name, v.trim()])
                  }}
                />
              )}
              {note !== '' && (
                <Text dimColor size="footnote">
                  {note}
                </Text>
              )}
              <Text weight="medium">Brief</Text>
              <Text dimColor size="footnote">
                {d.brief}
              </Text>
              {d.diffstat !== '' && (
                <Box flexDirection="column" gap="xs">
                  <Text weight="medium">Changes</Text>
                  <Code>{d.diffstat}</Code>
                </Box>
              )}
              {d.stderr !== '' && <Text color={COLOR.failed}>{d.stderr}</Text>}
              <Text weight="medium">
                Transcript{d.total > d.entries.length ? ` (last ${d.entries.length} of ${d.total})` : ''}
              </Text>
              {blocks(d.entries).map((b, i) => {
                if (b.kind !== 'tools')
                  return b.kind === 'thought' ? (
                    <Text key={`b${i}`} italic dimColor size="footnote">
                      {b.body}
                    </Text>
                  ) : (
                    <Text key={`b${i}`}>{b.body}</Text>
                  )
                const id = `${name}:${b.at}`
                const isOpen = opened.includes(id)
                return (
                  <Box key={`b${i}`} flexDirection="column">
                    <Button
                      key={`tools-${b.at}`}
                      plain
                      dimColor
                      onPress={() =>
                        void update($, open, xs => (isOpen ? xs.filter(x => x !== id) : [...xs, id].slice(-50)))
                      }
                    >
                      {isOpen ? '▾' : '▸'} {b.items.length} tool call{b.items.length === 1 ? '' : 's'}
                      {isOpen ? '' : ` · ${short(b.items[b.items.length - 1], 70)}`}
                    </Button>
                    {isOpen &&
                      b.items.map((it, j) => (
                        <Text key={`t${b.at}-${j}`} mono size="footnote" dimColor wrap="truncate-end">
                          {'  '}▸ {it}
                        </Text>
                      ))}
                  </Box>
                )
              })}
            </Box>
          )}
        </Box>
      )
    }

    const now = Date.now() / 1000
    const archivedOn = await read($, showArchived)
    const live = tasks.filter(t => !t.dismissed)
    const archived = tasks.filter(t => t.dismissed)
    const running = live.filter(t => t.running)
    const review = live.filter(t => !t.running && (t.state === 'done' || t.state === 'failed' || t.state === 'stuck'))
    const prOpen = live.filter(t => !t.running && t.state === 'review')
    const shipped = live.filter(t => t.state === 'shipped')
    const card = (t: AgentTask) => {
      const changed = t.added > 0 || t.removed > 0
      const sub = t.running && t.activity !== '' ? t.activity : t.state !== 'shipped' ? t.last : ''
      return (
        <Box
          flexDirection="column"
          key={t.name}
          borderStyle="round"
          borderColor="#2e2e2e"
          backgroundColor="#202020"
          paddingX="sm"
          paddingY="xs"
          gap="xs"
          hover={{ borderColor: COLOR[t.state] }}
        >
          <Box flexDirection="row" alignItems="center" gap="sm">
            {icon(t.state, 16)}
            <Box flexGrow={1}>
              <Button key={`open-${t.name}`} plain onPress={() => void pick($, t.name)}>
                {t.name}
              </Button>
            </Box>
            {logo(t.agent, 14)}
            {prChip(t)}
          </Box>
          <Box flexDirection="row" alignItems="center" gap="sm">
            <Text size="footnote" color={COLOR[t.state]}>
              {LABEL[t.state]}
            </Text>
            {changed && <Svg source={diffBar(t.added, t.removed)} alt={`+${t.added} −${t.removed}`} width={40} height={6} />}
            <Text dimColor size="footnote" tabular>
              {changed ? `+${t.added} −${t.removed} · ` : ''}
              {t.elapsed > 0 ? `${dur(t.elapsed)} · ` : ''}
              {kilo(t.tokens)} tokens
            </Text>
          </Box>
          {!t.running && t.why !== '' && t.state !== 'shipped' && t.state !== 'review' && (
            <Text size="footnote" color={COLOR[t.state]}>
              {t.why.charAt(0).toUpperCase() + t.why.slice(1)}
            </Text>
          )}
          {sub !== '' && (
            <Text dimColor size="footnote" mono={t.running ? true : undefined} wrap="truncate-end">
              {sub}
            </Text>
          )}
          {!t.running && !t.dismissed && t.state !== 'shipped' && t.state !== 'review' && (
            <Box flexDirection="row" gap="sm">
              <Button key={`rv-${t.name}`} label={sent.includes(t.name) ? 'Sent ✓' : 'Review'} variant={sent.includes(t.name) ? undefined : 'primary'} onPress={() => void askReview($, t)} />
              <Button key={`ar-${t.name}`} label="Archive" onPress={() => void action($, ['--dismiss', t.name])} />
            </Box>
          )}
        </Box>
      )
    }
    const section = (title: string, list: AgentTask[]) =>
      list.length === 0 ? null : (
        <Box flexDirection="column" gap="xs" key={`s-${title}`}>
          <Text dimColor size="caption" weight="semibold">
            {title.toUpperCase()} · {list.length}
          </Text>
          {list.map(card)}
        </Box>
      )
    return (
      <Box flexDirection="column" gap="md" padding="sm">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text weight="semibold">
            {running.length > 0 ? `${running.length} running` : 'All quiet'}
          </Text>
          <Text dimColor size="footnote" tabular>
            {tasks.length} task{tasks.length === 1 ? '' : 's'} · {kilo(today(tasks, now))} tokens today
          </Text>
        </Box>
        {err !== '' && <Text color={COLOR.failed}>{err}</Text>}
        {tasks.some(t => t.limited) && (
          <Text color={COLOR.failed}>An agent reported a rate or usage limit; new tasks on it may wait or fail.</Text>
        )}
        {tasks.length === 0 && err === '' && <Text dimColor>No agent tasks yet.</Text>}
        {section('Running', running)}
        {section('Needs review', review)}
        {section('PR open', prOpen)}
        {section('Shipped', shipped)}
        {archived.length > 0 && (
          <Box flexDirection="column" gap="xs">
            <Button key="archived-toggle" plain dimColor onPress={() => void update($, showArchived, x => !x)}>
              {archivedOn ? '▾' : '▸'} {archived.length} archived
            </Button>
            {archivedOn && archived.map(card)}
          </Box>
        )}
        <Button key="new-open" label="+ New task" variant="primary" onPress={() => void pick($, NEW)} />
        {note !== '' && (
          <Text dimColor size="footnote">
            {note}
          </Text>
        )}
      </Box>
    )
  })

  // A hand-off in the chat: under Claude's agent_start call, a card for the task it started, live from the board.
  // A click opens that task in the pane, as T3 Code's delegated-task cards do.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { tool, input, isErrored, isRunning } = e.props
    if (!tool.startsWith('mcp__plugin_weird-code_') || !tool.endsWith('__agent_start')) return next(e)
    const row = await next(e)
    const args = (input ?? {}) as { name?: unknown; agent?: unknown; title?: unknown }
    if (isErrored || isRunning || typeof args.name !== 'string') return row
    const name = args.name
    const t = (await read($, board)).find(x => x.name === name)
    const agentName = t?.label ?? AGENT_LABEL[typeof args.agent === 'string' ? args.agent : 'grok'] ?? 'Agent'
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // Not every surface draws an Svg; there the row goes without the logo and its dot.
    const Svg = 'Svg' in els ? els.Svg : undefined
    const agentId = t?.agent ?? (typeof args.agent === 'string' ? args.agent : 'grok')
    const mark = LOGOS[agentId]
    const state: AgentState = t?.state ?? 'running'
    const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : name
    const status = !t ? 'Starting' : state === 'failed' && t.why ? `${LABEL[state]} · ${t.why}` : LABEL[state]
    const time = t && t.elapsed > 0 ? clockTime(t.elapsed) : ''
    const open = async () => {
      await pick($, name)
      await $.ui.open({ id: PANE, title: TITLE })
    }
    // One row, as T3 Code draws a hand-off: the agent's logo with a dot in the state's colour, the title over the
    // state, and the run's time with a chevron that opens it in the pane.
    return (
      <Box
        key={`handoff-row-${name}`}
        flexDirection="row"
        alignItems="center"
        gap="sm"
        paddingX="sm"
        paddingY="xs"
        borderStyle="round"
        borderColor="#2a2a2a"
        backgroundColor="#141414"
        hover={{ backgroundColor: '#1c1c1c' }}
      >
        {Svg && (
          // Sized by the logo (Svg sizes are pixels; a Box's width and height count cells).
          <Box position="relative" flexShrink={0}>
            {mark ? (
              <Svg source={mark} alt={agentName} width={26} height={26} />
            ) : (
              <Svg source={glyph(state)} alt={LABEL[state]} width={20} height={20} />
            )}
            <Box position="absolute" right={0} bottom={0}>
              <Svg source={dot(COLOR[state])} alt={LABEL[state]} width={11} height={11} />
            </Box>
          </Box>
        )}
        <Box flexGrow={1} flexShrink={1} flexDirection="column">
          <Button key={`handoff-${name}`} label={`Open ${title}`} plain onPress={open}>
            <Text weight="semibold" wrap="truncate-end">
              {title}
            </Text>
          </Button>
          <Text dimColor size="footnote" wrap="truncate-end">
            {Svg ? status : `${agentName} · ${status}`}
          </Text>
        </Box>
        <Button key={`handoff-go-${name}`} label={`Open ${title}`} plain dimColor onPress={open}>
          {time ? `${time}  ›` : '›'}
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const all = await read($, board)
    const sent = await read($, reviewSent)
    const tasks = all.filter(t => !t.dismissed && (t.running || t.idle < RECENT_S))
    if (e.props.hasSurvey || tasks.length === 0) return next(e)
    const { Box, Text, Svg, Button } = $.ui.resolve(e)
    const expanded = await read($, bandOpen)
    const bandLogos = LOGOS
    const openTask = async (n: string) => {
      await pick($, n)
      await $.ui.open({ id: PANE, title: TITLE })
    }
    // The pane's look in one strip: a quiet card, and each task a pill outlined in its state's colour.
    const pill = (t: AgentTask) => (
      <Box
        key={`band-${t.name}`}
        flexDirection="row"
        alignItems="center"
        gap="xs"
        flexShrink={0}
        borderStyle="round"
        borderColor="#333333"
        backgroundColor="#262626"
        paddingX="xs"
        hover={{ borderColor: COLOR[t.state] }}
      >
        <Svg
          source={glyph(t.state)}
          alt={LABEL[t.state]}
          width={12}
          height={12}
          isInteractive={t.state === 'running' ? true : undefined}
        />
        {bandLogos[t.agent] && (
          <Svg source={bandLogos[t.agent] ?? ''} alt={t.label} width={12} height={12} />
        )}
        <Button key={`band-open-${t.name}`} plain onPress={() => void openTask(t.name)}>
          {t.name}
          {t.running ? <Text dimColor> {dur(t.elapsed)}</Text> : ''}
        </Button>
      </Box>
    )
    const head = (
      <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
        <Text weight="semibold">{TITLE}</Text>
        {all.some(t => t.limited) && (
          <Text color={COLOR.failed} size="footnote">
            rate-limited
          </Text>
        )}
      </Box>
    )
    const controls = (
      <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={0}>
        <Button key="band-toggle" plain dimColor onPress={() => void update($, bandOpen, x => !x)}>
          {expanded ? 'Less' : 'More'}
        </Button>
        <Button key="band-all" plain dimColor onPress={() => void openTask('')}>
          Open ›
        </Button>
      </Box>
    )
    const frame = { borderStyle: 'round', borderColor: '#2e2e2e', backgroundColor: '#1e1e1e', paddingX: 'sm' } as const
    if (!expanded) {
      const shown = tasks.slice(0, 4)
      return (
        <Box flexDirection="row" alignItems="center" gap="sm" flexWrap="nowrap" overflow="hidden" {...frame}>
          {head}
          {shown.map(pill)}
          {tasks.length > shown.length && <Text dimColor>+{tasks.length - shown.length}</Text>}
          <Box flexGrow={1} />
          {controls}
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap="xs" paddingY="xs" {...frame}>
        <Box flexDirection="row" alignItems="center" gap="sm">
          {head}
          <Box flexGrow={1} />
          {controls}
        </Box>
        {tasks.map(t => (
          <Box flexDirection="row" alignItems="center" gap="sm" key={`band-row-${t.name}`}>
            {pill(t)}
            <Text size="footnote" color={COLOR[t.state]} wrap="truncate-end">
              {LABEL[t.state]}
            </Text>
            <Box flexGrow={1}>
              <Text dimColor size="footnote" mono={t.running ? true : undefined} wrap="truncate-end">
                {t.running ? t.activity : t.last}
              </Text>
            </Box>
            {!t.running && t.state !== 'shipped' && t.state !== 'review' && (
              <Box flexDirection="row" gap="xs" flexShrink={0}>
                <Button key={`band-rv-${t.name}`} plain dimColor={sent.includes(t.name) ? true : undefined} onPress={() => void askReview($, t)}>
                  {sent.includes(t.name) ? 'Sent ✓' : 'Review'}
                </Button>
                <Button key={`band-ar-${t.name}`} plain dimColor onPress={() => void action($, ['--dismiss', t.name])}>
                  Archive
                </Button>
              </Box>
            )}
          </Box>
        ))}
      </Box>
    )
  })

  on('command.run', { command: 'weird' }, async $ => {
    await pick($, '')
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: `${TITLE} pane opened.` }
  })

  on('command.run', { command: 'weird-setup' }, async $ => {
    const r = await run($, ['--doctor'])
    const b = await run($, ['--backends'])
    if (b.exitCode === 0) await update($, backends, () => JSON.parse(b.stdout))
    return { text: r.exitCode === 0 ? r.stdout.trim() : `The setup check failed: ${r.stderr.trim().slice(0, 300)}` }
  })
}
