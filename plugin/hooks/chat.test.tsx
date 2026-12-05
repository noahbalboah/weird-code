import { expect, test } from 'claude-code/testing'

import { compose, footer, handoff, route } from './chat'

const SID = 'f7188f36-cd71-400a-844a-9497b87ebc21'
const line = (o: unknown) => `${JSON.stringify(o)}\n`
// What `agent-chat.py state` prints for an agent with no conversation in this chat yet.
const NO_STATE = { exitCode: 0, stdout: '{}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }

test('route: an agent name as the first word addresses it, in any case; lookalikes do not', async () => {
  expect(route('@grok fix the header')).toEqual({ agent: 'grok', message: 'fix the header' })
  expect(route('  @Codex\nreview this')).toEqual({ agent: 'codex', message: 'review this' })
  expect(route('@GEMINI')).toEqual({ agent: 'gemini', message: '' })
  expect(route('@grokking the code')).toBe(null)
  expect(route('@grok.com is down')).toBe(null)
  expect(route('ask @grok to fix it')).toBe(null)
  expect(route('@claude hello')).toBe(null)
})

test('handoff: newest kept under the cap, tool calls as one line, an agent skips its own replies', async () => {
  const msgs = [
    { role: 'user' as const, text: 'old question', toolUses: [] },
    { role: 'assistant' as const, text: 'looked', toolUses: [{ tool: 'Bash' }, { tool: 'Read' }] },
    { role: 'assistant' as const, text: '**Grok** · grok-4.7\n\ndid it', toolUses: [] },
    { role: 'user' as const, text: 'thanks', toolUses: [] },
  ]
  expect(handoff(msgs)).toBe(
    '[User]\nold question\n\n[Claude]\nlooked\n(tools used: Bash, Read)\n\n[Grok]\n**Grok** · grok-4.7\n\ndid it\n\n[User]\nthanks',
  )
  expect(handoff(msgs, 60000, 'Grok')).toBe('[User]\nold question\n\n[Claude]\nlooked\n(tools used: Bash, Read)\n\n[User]\nthanks')
  expect(handoff(msgs, 20)).toBe('[User]\nthanks')
  expect(compose([], 'do it', 'Grok', false)).toBe('do it')
  expect(compose(msgs.slice(3), 'do it', 'Grok', true)).toBe(
    "Since your last reply, this was said in the chat (newest last):\n\n[User]\nthanks\n\n---\n\nThe user's message to you now:\n\ndo it",
  )
  expect(footer([{ path: 'a.ts', added: 3, removed: 1 }], 26400, 72)).toBe(
    '\n\n---\n1 file changed: `a.ts` +3 −1 · 26.4k tokens · 1m 12s\n',
  )
})

test('a turn addressed to an agent is answered from its run, and Claude is not asked', async ($, on) => {
  let asked = 0
  let sent: { argv?: readonly string[]; input?: string } = {}
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'earlier', toolUses: [], uuid: 'u1' },
      { role: 'user', text: '@grok fix it', toolUses: [], uuid: 'u2' },
    ],
  }))
  on('process.run', () => ({ value: NO_STATE }))
  on('process.spawn', async function* (_, e) {
    sent = e
    yield { stream: 'stdout' as const, text: line({ kind: 'start', label: 'Grok', model: 'grok-4.7', effort: 'high', resumed: false }) }
    yield { stream: 'stdout' as const, text: line({ kind: 'tool', body: '$ npm test' }) + line({ kind: 'text', body: 'Fixed.' }) }
    yield { stream: 'stdout' as const, text: line({ kind: 'done', code: 0, tokens: 1200, seconds: 5, files: [] }) }
    return { value: { code: 0, signal: null } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    asked += 1
    yield { kind: 'text' as const, index: 0, text: 'claude' }
    return { turnId: e.turnId, index: e.index, answer: 'claude', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })

  await $.turn.start({ text: '@grok fix it', turnId: 't1' })
  const chunks = []
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude', messageCount: 2 })
  for await (const c of stream) chunks.push(c)
  const text = chunks.flatMap(c => (c.kind === 'text' ? [c.text] : [])).join('')
  expect(asked).toBe(0)
  expect(text).toBe('**Grok** · grok-4.7 · high\n\nFixed.\n\n---\nNo files changed · 1.2k tokens · 5s\n')
  expect(chunks.some(c => c.kind === 'thinking' && c.text.includes('$ npm test'))).toBe(true)
  expect(chunks.at(-1)?.kind).toBe('stop')
  expect(sent.argv?.slice(2)).toEqual(['run', 'grok', '/r', '-', '--chat', SID, '--seen', 'u2'])
  expect(sent.input).toBe(
    "You are joining a chat already under way. The conversation so far (newest last):\n\n[User]\nearlier\n\n---\n\nThe user's message to you now:\n\nfix it",
  )

  // A turn addressed to no one goes to Claude untouched.
  await $.turn.start({ text: 'ask @grok later', turnId: 't2' })
  const plain = []
  for await (const c of $.turn.step({ turnId: 't2', index: 0, model: 'claude', messageCount: 3 })) plain.push(c)
  expect(asked).toBe(1)
  expect(plain).toEqual([{ kind: 'text', index: 0, text: 'claude' }])
})

test('words after a tool call or a thought start a new paragraph; pieces of one message stay joined', async ($, on) => {
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.messages', () => ({ value: [{ role: 'user', text: '@grok look', toolUses: [], uuid: 'u1' }] }))
  on('process.run', () => ({ value: NO_STATE }))
  on('process.spawn', async function* () {
    const out = [
      { kind: 'start', label: 'Grok', model: 'grok-4.7', effort: '', resumed: false },
      { kind: 'thought', body: 'hm' },
      { kind: 'text', body: 'I will' },
      { kind: 'text', body: ' look.' },
      { kind: 'tool', body: '$ ls' },
      { kind: 'text', body: 'Found it.' + String.fromCharCode(10) },
      { kind: 'thought', body: 'next' },
      { kind: 'text', body: 'Done.' },
      { kind: 'done', code: 0, tokens: 10, seconds: 1, files: [] },
    ]
    yield { stream: 'stdout' as const, text: out.map(line).join('') }
    return { value: { code: 0, signal: null } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: '@grok look', turnId: 't1' })
  const chunks = []
  for await (const c of $.turn.step({ turnId: 't1', index: 0, model: 'claude', messageCount: 1 })) chunks.push(c)
  expect(chunks.flatMap(c => (c.kind === 'text' ? [c.text] : [])).join('')).toBe(
    '**Grok** · grok-4.7\n\nI will look.\n\nFound it.\n\nDone.\n\n---\nNo files changed · 10 tokens · 1s\n',
  )
})

test('an agent name with no message asks for one and starts nothing', async ($, on) => {
  let spawned = 0
  on('process.spawn', async function* () {
    spawned += 1
    return { value: { code: 0, signal: null } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: '@codex', turnId: 't1' })
  const chunks = []
  for await (const c of $.turn.step({ turnId: 't1', index: 0, model: 'claude', messageCount: 1 })) chunks.push(c)
  expect(spawned).toBe(0)
  expect(chunks.flatMap(c => (c.kind === 'text' ? [c.text] : [])).join('')).toBe('**Codex**\n\nSay what you want Codex to do after `@codex`.')
})

test('a refused run says why in the reply', async ($, on) => {
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.messages', () => ({ value: [{ role: 'user', text: '@gemini hi', toolUses: [], uuid: 'u1' }] }))
  on('process.run', () => ({ value: NO_STATE }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: line({ kind: 'error', body: 'Gemini needs the `agy` CLI on PATH, signed in.' }) }
    return { value: { code: 2, signal: null } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: '@gemini hi', turnId: 't1' })
  const chunks = []
  for await (const c of $.turn.step({ turnId: 't1', index: 0, model: 'claude', messageCount: 1 })) chunks.push(c)
  expect(chunks.flatMap(c => (c.kind === 'text' ? [c.text] : [])).join('')).toBe(
    '**Gemini**\n\n> Gemini needs the `agy` CLI on PATH, signed in.\n',
  )
})

test('a run that throws is reported in the reply and never reaches Claude', async ($, on) => {
  let asked = 0
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: '/r' }))
  on('session.messages', () => ({ value: [{ role: 'user', text: '@grok hi', toolUses: [], uuid: 'u1' }] }))
  on('process.run', () => ({ value: NO_STATE }))
  on('process.spawn', async function* () {
    throw new Error('spawn refused')
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    asked += 1
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })
  await $.turn.start({ text: '@grok hi', turnId: 't1' })
  const chunks = []
  for await (const c of $.turn.step({ turnId: 't1', index: 0, model: 'claude', messageCount: 1 })) chunks.push(c)
  expect(asked).toBe(0)
  expect(chunks.flatMap(c => (c.kind === 'text' ? [c.text] : [])).join('')).toMatch(/^\*\*Grok\*\*\n\n> Grok could not run: /)
})
