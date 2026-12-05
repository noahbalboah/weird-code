// Agents that answer in the chat: which prompts go to one, and what it is told about the conversation so far.
import type { AgentId } from '../types'

export const CHAT_LABEL: Record<AgentId, string> = { grok: 'Grok', codex: 'Codex', gemini: 'Gemini' }

/**
 * A prompt whose first word is `@grok`, `@codex` or `@gemini` (any case) goes to that agent, without the prefix.
 * `@grokking` and `@grok.com` are not addressed to anyone.
 */
export function route(text: string): { agent: AgentId; message: string } | null {
  const m = /^\s*@(grok|codex|gemini)(?=\s|$)([\s\S]*)$/i.exec(text)
  if (!m) return null
  return { agent: (m[1] ?? '').toLowerCase() as AgentId, message: (m[2] ?? '').trim() }
}

/** The first line of an agent's reply in the chat, and how a later hand-off tells whose reply a message was. */
export const header = (label: string, model: string, effort: string, notes: string[] = []) =>
  `**${label}**${[model, effort, ...notes].filter(x => x !== '').map(x => ` · ${x}`).join('')}\n\n`

type Message = { role: 'user' | 'assistant'; text: string; toolUses?: readonly { tool: string }[] }

/** Who wrote a message: the user, an agent (by its reply's header), or Claude. */
function speaker(m: Message): string {
  if (m.role === 'user') return 'User'
  const own = /^\*\*(Grok|Codex|Gemini)\*\*/.exec(m.text.trimStart())
  return own ? (own[1] ?? 'Claude') : 'Claude'
}

/**
 * The conversation as an agent reads it, newest last, cut from the old end to `cap` characters. Tool calls are one
 * line of names. `skip` leaves out one speaker's messages: an agent resuming its own conversation has its replies.
 */
export function handoff(messages: readonly Message[], cap = 60000, skip = ''): string {
  const parts: string[] = []
  let size = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m) continue
    const who = speaker(m)
    if (who === skip) continue
    const tools = m.toolUses && m.toolUses.length > 0 ? `\n(tools used: ${m.toolUses.map(t => t.tool).join(', ')})` : ''
    const body = m.text.trim()
    if (body === '' && tools === '') continue
    const part = `[${who}]\n${body}${tools}`
    if (size + part.length > cap) {
      if (parts.length === 0) parts.unshift(`[${who}]\n…${part.slice(part.length - cap)}`)
      break
    }
    parts.unshift(part)
    size += part.length + 2
  }
  return parts.join('\n\n')
}

/** What the agent is sent: the hand-off, when there is one, then the user's message. */
export function compose(messages: readonly Message[], message: string, label: string, resumed: boolean): string {
  const before = handoff(messages, 60000, resumed ? label : '')
  if (before === '') return message
  const lead = resumed
    ? 'Since your last reply, this was said in the chat (newest last):'
    : 'You are joining a chat already under way. The conversation so far (newest last):'
  return `${lead}\n\n${before}\n\n---\n\nThe user's message to you now:\n\n${message}`
}

export type ChatFile = { path: string; added: number; removed: number }

/** The last line of an agent's reply: what it changed, what it cost, how long it took. */
export function footer(files: readonly ChatFile[], tokens: number, seconds: number): string {
  const kilo = tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`
  const time = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  const shown = files.slice(0, 5).map(f => `\`${f.path}\` +${f.added} −${f.removed}`)
  const more = files.length > shown.length ? `, +${files.length - shown.length} more` : ''
  const changed =
    files.length === 0 ? 'No files changed' : `${files.length} file${files.length === 1 ? '' : 's'} changed: ${shown.join(', ')}${more}`
  return `\n\n---\n${changed} · ${kilo} tokens · ${time}\n`
}
