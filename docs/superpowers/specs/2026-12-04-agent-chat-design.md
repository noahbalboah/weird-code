# Agents that answer in the chat (`@grok`, `@codex`, `@gemini`)

Status: approved by Noah on 2026-12-04 ("build it how t3 does it and adapt for us").

## Intent

Noah wants to send another coding agent straight to work on the project he has open, from the same chat he types to Claude in, the way T3 Code lets him pick a provider per thread. He types `@grok fix the header overflow`; Grok does it in this project with its own tools and its answer is the chat's reply. Claude must be able to do the same thing itself through a tool.

Why: the other agents run on flat subscriptions he already pays for, he likes T3 Code's flow, and switching apps or waiting on a background hand-off is slower than asking in place.

## What T3 Code does, and what we copy

T3 never lets one model use another's tools. Each provider runs its own agent loop with its own tools and sign-in, and T3 draws the events in one timeline. We copy that:

- The agent's own CLI does the work (`grok`, `codex`, `agy`), on its own sign-in.
- A picker says who answers; `@name` addresses one message.
- A lineage list shows the agents started from this chat.
- Claude gets a delegate tool with `isolation: shared | worktree`, like T3's `delegate_task`.

## Goals

1. `@grok …`, `@codex …` or `@gemini …` as the first word of a prompt sends that message to the agent. Its reply streams into the chat as that turn's answer. Claude is not called for that turn.
2. A picker above the prompt ("Replying: Claude ▾") switches who answers plain messages, with the agent's model and effort. It stays where it is put until changed. `@name` overrides it for one message; `@claude` does the same in the other direction.
3. The agent works in the folder the chat is in, edits allowed.
4. Follow-ups continue the agent's own conversation, so it remembers what it did.
5. Claude sees the agent's reply as an ordinary message when the user switches back.
6. Pressing stop on the turn stops the agent.
7. Claude can start the same kind of in-place run with `agent_start` and `isolation: "shared"`.
8. Model and effort are selectable per agent, in the picker and on `agent_start`.
9. The pane lists the agents started from this chat, T3's "Lineage · 2 running": logo, state dot, title, elapsed time.

## Non-goals

- GPT, Grok or Gemini using Claude Code's own tools (needs API keys and a copy of every tool's schema; Anthropic does not support it).
- API keys or a gateway. Everything runs on the CLIs' own sign-ins.
- Claude Code permission prompts for what the agent does. Its own sandbox is the limit, as in T3's default mode.
- Two agents writing in the same folder at once.
- Rebuilding T3's git sidebar (branch, PR, changes). The desktop app already shows those.

## Anti-goals (it has failed if these happen, even if it works)

- A message addressed to an agent reaches Claude instead, silently. If the agent cannot run, the turn says why and stops.
- An agent commits, pushes, opens a PR or deploys, or Grok reads a `.env` file (hard-blocked). For Codex and Gemini the `.env` rule is an instruction their CLIs cannot enforce; see "What is enforced".
- A stopped turn leaves the agent's process running.
- The chat lies about who answered. Every agent reply names the agent, model and effort.

## Constraints

- Mods (hooks modules) run in the CLI, the desktop Code tab and VS Code. They do not run in remote SSH, WSL or cloud sessions. There, `@grok` is plain text to Claude; Claude can still use the `agent_start` door.
- A plugin cannot add entries to the `@` file menu's file resolution, but a prompt that starts with `@grok` arrives as plain text and no file named `grok` is attached. The builder checks that a file or folder really named `grok`, `codex`, `gemini` or `claude` in the project does not confuse this, and picks the rule (the agent name wins when it is the first word).
- Claude Code's `/rewind` checkpoints track edits made by its own tools. An agent's edits are outside them. The reply's footer lists the files changed so this is visible.
- Noah's rules: no `.env` access, no AI attribution in commits, no fragile fixes.

## Approaches considered

**A. The agent answers the turn (chosen).** A `turn.step` hook takes the turn, starts the agent's CLI and yields its output as the response. Direct, costs no Claude usage, and the reply is part of the transcript. Risk was whether a hook can hold a reply open for minutes; the test below settled it.

**B. Claude relays.** `@grok …` becomes an instruction for Claude to call a tool that runs Grok. Works with what exists, but every message costs a Claude turn and the answer arrives as a tool result or a retelling. Kept only as the door Claude uses on its own initiative (goal 7).

**C. A second chat in the pane.** The pane gets a message box per agent. No takeover, but it is a different chat that Claude cannot see. Rejected: Noah asked for this chat.

Noah picked A, and added that Claude must be able to do the same through a tool.

## Evidence: the takeover test (throwaway, not kept)

A 25-line mod at `/private/tmp/claude-501/s/732690340422/scratchpad/takeover-spike` hooked `turn.step`. For a prompt starting `@spike` it did not call `next`, started `sh` through `$.process.spawn`, and yielded each line as a `text` chunk, 9 lines 25 s apart. Run headless (`claude -p … --plugin-dir …`, engine 2.1.335):

- All 9 pieces arrived as stream deltas at their real times over 201.9 s.
- The assistant message recorded was the 9 lines joined.
- The run reported 1 turn, `total_cost_usd` 0. No model request was made.

Not yet seen: how the desktop Code tab draws a taken-over turn. The first build step is to look at it there before building the rest.

## Design

### One engine, two doors

A new runner, `plugin/bin/agent-chat.py`, runs one agent turn in place:

```
agent-chat.py <agent> <repo> <chat-id> <message-file> [--model M] [--effort E]
```

- It starts the agent's CLI in `<repo>` (no worktree), resuming the agent's conversation for this chat when one exists.
- It prints normalized NDJSON on stdout, one event per line: `{"kind": "text" | "thought" | "tool" | "error" | "done", "body": …}`. It reuses the per-agent parsers in `agent-watch.py` (`norm`, already tested against real Grok, Codex and Gemini streams).
- It records the run in the existing task state directory (`~/.local/state/grok-tasks/<name>/`), with `mode=chat` in `meta`, so the board, band and lineage list show it. Chat runs are marked claimed from the start: the reply is already in the chat, so no review message is sent.
- On SIGTERM it kills the agent's whole process group and exits.
- Per-agent flags (the builder confirms each against the installed CLI):

| | In place, sandboxed | Resume | Model | Effort |
|---|---|---|---|---|
| Grok | `--cwd <repo>`, the existing sandbox profile and deny rules | `--session-id <uuid>` first, then `--resume <uuid>` | `-m` | `--effort low…xhigh` |
| Codex | `exec --cd <repo> --sandbox workspace-write` | `thread_id` from `thread.started`, then `exec resume <id>` | `-m` | `-c model_reasoning_effort=…` |
| Gemini | run from `<repo>` with `--sandbox` | `--conversation <id>`; where the id comes from is for the builder to find. `--continue` (most recent for the folder) is not acceptable: another run could be newer | `--model` | `--effort low…max` |

**What is enforced, T3's way (Noah's decision).** All three agents are offered in the chat from the start. As in T3 Code, each provider enforces what its own CLI can, and the plugin does not pretend otherwise:

- Grok: hard deny rules for reading `.env*` files, commits, pushes, `gh`, deploys and the rest of today's list.
- Codex: its `workspace-write` sandbox (writes limited to the project); the `.env`, commit and push rules are instructions only.
- Gemini: its `--sandbox`; the same rules are instructions only.

Noah was told that in a real checkout this means Codex and Gemini are asked, not forced, to leave `.env` files alone. The README's "what each CLI enforces" table says this for in-place runs too. A hard block for those two (our own OS sandbox around the CLI) is a possible later step, not part of this build.

The rules text the wrapper prepends today stays: work only in this folder, never read `.env` files, no commits, pushes, PRs or deploys, end with a summary.

**Door 1, the user's.** In `register.tsx`, a `turn.step` hook (an async generator) handles a step when all hold: it is the main loop (`e.agentId` absent), `e.index === 0`, and the turn is routed to an agent. Routing: the last user message starts with `@<agent>`, or the picker is on an agent and the message does not start with `@claude`. Everything else is `return yield* next(e)`.

For a routed step the hook:

1. Writes the message file (see Context below).
2. Yields a header as text: `**Grok** · grok-4.7 · high`.
3. Iterates `$.process.spawn` on `agent-chat.py`. `text` events are yielded as `text` chunks. `tool` and `thought` events are yielded as `thinking` chunks: the types say thinking a hook streams is shown live and not recorded, which keeps the transcript to the agent's words. If the desktop does not show hook-made thinking usefully, the fallback is compact text lines (`$ npm test`, `edit src/a.ts`).
4. Yields a footer as text: files changed with `+/−` counts (from `git diff --stat` before and after), the agent's token count, and how long it took.
5. Yields `stop` with `end_turn` and returns the step result.

Stopping the turn aborts `next.signal`; leaving the spawn loop kills the child (documented), and the runner's SIGTERM handler kills the CLI under it.

An agent that cannot run (CLI missing, not signed in, another run of it active in this repo, rate-limited) produces a one-paragraph reply saying so, from the hook. It never falls through to Claude.

**Door 2, Claude's.** `agent_start` gains two inputs:

- `isolation`: `"worktree"` (default, today's behaviour) or `"shared"` (in place, through the same runner and the same per-chat agent conversation, so Grok remembers what the user asked it earlier).
- `effort`: passed through as above.

A shared run started by Claude is asynchronous like today's hand-offs: the tool returns at once and the existing finish message reports the outcome. The delegate skill tells Claude not to edit files while a shared run it started is active, and to prefer `worktree` for anything long.

One in-place run per repo at a time, whichever door started it. A second is refused with the name of the one running. "Repo" is the git top level of the session's folder (`git rev-parse --show-toplevel`), so a chat in a subfolder and one at the root share the lock; a linked worktree is its own. In a folder that is not a git checkout the lock is the folder's real path, and the reply's footer gives time and tokens with no file counts.

**Plan mode.** When the session is in plan mode, a routed turn runs the agent read-only (Grok `--permission-mode plan`, Codex `--sandbox read-only`, Gemini `--mode plan`) and the header says so. Every other permission mode allows edits.

**An agent whose CLI lacks something this design assumes.** Resume by id is goal 4: an agent that cannot resume a named conversation is not offered in the chat (picker and `@name`) until it can, and stays available for worktree hand-offs. A CLI with no effort flag or no model list simply shows no such option.

### Context

- **First message to an agent in a chat:** the message file holds a hand-off of the conversation so far (from `$.session.messages()`: user and assistant text, tool calls reduced to one line each), newest last, cut from the old end to a cap of 60,000 characters (about T3's 16,000-token default), then the user's message.
- **Later messages:** only what was said in the chat since that agent's last reply (the user's and Claude's messages), then the new message. The agent's own session holds the rest.
- The `@name` prefix is removed from what the agent receives.
- Which chat messages an agent has already seen, and the agent's conversation id, are kept in files, not in the plugin's own store, because both doors need them and the MCP server is a separate process: `~/.local/state/grok-tasks/chats/<session id>/<agent>.json` (`conversation`, `seen` = id of the last chat message sent, `model`, `effort`). The hook gets the session id from `$.session.id()`; the MCP server and the runner get it from `CLAUDE_CODE_SESSION_ID`, as `agent-task.sh` already does for `owner`.
- **What "a chat" is:** one Claude Code session id. `/resume` keeps the id, so the agent conversations and the picker carry on. `/clear` and a fork get a new id, so the next `@grok` starts a fresh agent conversation with a hand-off of whatever the new transcript holds. Compaction changes nothing: `seen` names a message id; if that id is no longer in the transcript, send a fresh hand-off of what is there.
- **Attachments:** images and other non-text blocks on a routed message are not sent; the message file names them in one line ("2 images were attached and not passed on") and the reply's header repeats it. Files mentioned with `@path` are passed by path for the agent to read itself, since it works in the same folder.

### The picker and the lineage list

- **Picker:** a control at the left of the existing band above the prompt: `Replying: Claude ▾`. Opening it lists Claude and each installed agent; choosing an agent shows its model and effort. The choice is per chat session and survives a plugin reload. When an agent is selected the band shows its logo, so it is hard to forget who will answer.
- **Models and effort:** `agent-watch.py --backends` grows to report each installed agent's models and each model's effort levels, read from the CLIs (`grok models`, `codex debug models`, `agy models`), cached for a day. The pane's new-task form and `agent_start` use the same lists. This replaces the hand-written `MODELS` table.
- **Lineage:** the top of the pane lists the agents started from this chat, chat runs and hand-offs together, as rows in the hand-off row's style (logo with state dot, title, elapsed time). A chat run's title is the first words of the message.
- Chat runs appear on the board with a "chat" tag and open the same detail view (full event log) as tasks.

### What the reply looks like

```
You:   @grok fix the overflow in the header

Grok · grok-4.7 · high
  (live, not kept) $ grep -n overflow src/Header.tsx
  (live, not kept) edit src/Header.tsx
  (live, not kept) $ npm test
Fixed: the title now truncates at one line. Tests pass.

1 file changed: src/Header.tsx +3 −1 · 26k tokens · 1m 12s
```

### Errors

- Agent exits non-zero or reports an error event: the reply ends with the error text and the last stderr lines; the turn still ends normally.
- The agent's stream goes quiet past the existing idle limit (`GROK_IDLE_LIMIT`): the runner stops it and the reply says it went quiet.
- A resume id the CLI no longer knows: start a new conversation with a fresh hand-off, and say so in the header line.

### Testing

- `plugin/tests`: unit tests for `agent-chat.py`'s event normalization and flag building per agent, with recorded streams.
- `claude plugin test`: the `turn.step` hook passes un-addressed turns through untouched, answers an addressed one from a mocked `process.spawn`, strips the prefix, refuses when the agent is missing, and never calls `next` for a routed turn. The picker's state and render on each surface.
- End to end, scripted like the takeover test: headless `claude -p "@grok …" --plugin-dir plugin` against the throwaway repo at `~/.local/state/grok-bridge-test/repo`, for each installed agent: a first message, a follow-up that depends on the first, and a stop mid-run that leaves no process behind.
- By hand in the desktop app: how the reply, the live activity lines and the picker look.

## Build order

1. Port the takeover test into the plugin behind `@grok` only, with no picker, and look at it in the desktop app. If the desktop draws it badly, try plain text only (no thinking chunks, no header) before anything else. If a taken-over turn cannot be made to read well there, stop and bring Noah the choice between approach B and dropping the feature; steps 2 to 5 do not start.
2. `agent-chat.py` with resume and stop for all three agents; context hand-off.
3. Picker, models and effort discovery.
4. `agent_start` `isolation` and `effort`; skill update.
5. Lineage list and board tags.

Each step ships as its own PR.

## Calls made by Claude, not Noah (correct any of these)

- `@name` must be the first word of the prompt.
- The picker is sticky per chat; `@name` is for one message.
- Agents work in place with edits allowed and no prompts, inside each CLI's own sandbox.
- The no-`.env`, no-commit, no-push rules carry over from hand-off tasks.
- Activity lines are shown live and not kept in the transcript.
- The hand-off cap is 60,000 characters.
- Claude's in-place runs are asynchronous; `worktree` stays the default for `agent_start`.
- A chat is one session id; `/clear` starts the agents fresh.
- Plan mode makes a routed agent read-only.
- Images on a routed message are not passed on, and the reply says so.
- An agent that cannot resume by id is left out of the chat until it can.
- State shared by the two doors lives in files under the task state directory.
- The git part of T3's sidebar is not rebuilt.

## Left to the builder

- Exact element layout of the picker within what the band's surface offers.
- Where Gemini's conversation id comes from.
- Whether hook-made thinking chunks display well on the desktop, and the fallback if not.
- The shape of the cached model list.
