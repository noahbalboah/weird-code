# `@agent` answers in the chat: plan 1 (runner and turn takeover)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A prompt that starts with `@grok`, `@codex` or `@gemini` is answered in the chat by that agent, working in place in the session's project, with follow-ups resuming the agent's own conversation.

**Architecture:** A Python runner (`plugin/bin/agent-chat.py`) runs one agent turn in place and prints normalized NDJSON. A `turn.start` hook marks a turn as routed; a `turn.step` generator hook answers a routed turn from the runner's stream without calling Claude. Shared state is files under `~/.local/state/grok-tasks/chats/`.

**Tech Stack:** Python 3 standard library; Claude Code hooks module (TypeScript, `claude-code` types); the `grok`, `codex` and `agy` CLIs.

**Spec:** `docs/superpowers/specs/2026-12-04-agent-chat-design.md`. This plan covers its build steps 1 and 2. The picker and model lists, `agent_start` `isolation`, and the lineage list are later plans.

## Global Constraints

- Never read `.env` files; never add AI attribution to commits or PR text.
- A routed turn never reaches Claude: if the agent cannot run, the reply says why.
- Rules sent to every agent: work only in this folder, never read `.env` files, no commits, pushes, PRs or deploys, end with a summary.
- Grok keeps today's hard `--deny` list (from `agent-task.sh`), including `Read(**/.env*)`.
- Hand-off cap: 60,000 characters, cut from the old end.
- Idle limit: `GROK_IDLE_LIMIT` seconds, default 1800.
- One in-place run per repo (git top level, or the folder's real path when not a checkout).
- Plan mode: Grok `--permission-mode plan`, Codex `--sandbox read-only`, Gemini `--mode plan`.
- State files: `~/.local/state/grok-tasks/chats/<session id>/<agent>.json` with `conversation`, `seen`, `model`, `effort`.

## Review Focus

1. Stop pressed mid-run: no `grok`, `codex` or `agy` process is left (test in Task 3).
2. A resume id the CLI no longer knows: a fresh conversation starts and the header says so (Task 1 test `test_lost_conversation_restarts`).
3. A prompt that is only `@grok` with no message: the reply asks for a message; no agent starts (Task 2 test).
4. A second routed turn while another in-place run holds the repo lock, or a stale lock from a dead pid: refused with the holder's name; a dead holder's lock is taken over (Task 1 tests).
5. `@Grok` or `@GROK`, and `@grokking` or an email-like `@grok.com`: the first two route, the others do not (Task 2 test).

---

### Task 0: Ship the pending row fixes

**Files:** already modified on `main`'s working tree: `plugin/hooks/register.tsx`, `plugin/hooks/logos.ts`, `plugin/hooks/handoff.test.tsx`, `plugin/types/index.d.ts`, `plugin/tests/test_logos.py`.

- [ ] Move them to branch `fix/handoff-row-size`, bump the three version fields to 1.2.1, run `claude plugin test plugin`, `claude plugin validate plugin`, `python3 -m unittest discover plugin/tests`, commit, open a PR.

### Task 1: The in-place runner

**Files:**
- Create: `plugin/bin/agent-chat.py`
- Test: `plugin/tests/test_chat.py`

**Interfaces (produces):**
- `agent-chat.py state <agent> --chat <session id>` prints the state file's JSON, or `{}`.
- `agent-chat.py run <agent> <repo> <message file> --chat <session id> [--seen <uuid>] [--model M] [--effort E] [--read-only]` prints NDJSON, one object per line, flushed:
  - `{"kind":"start","label","model","effort","resumed":bool,"fresh":bool}` (`fresh` true when a known conversation was lost and restarted)
  - `{"kind":"text"|"thought"|"tool","body":str}`
  - `{"kind":"error","body":str}`
  - `{"kind":"done","code":int,"tokens":int,"seconds":int,"files":[{"path","added","removed"}]}`
  - Exit code 0 when the agent ran, 2 when it was refused before starting (the `error` event says why).
- Python functions tested directly: `argv_for(agent, repo, message, conv, resumed, model, effort, read_only) -> list[str]`, `events(agent, line, repo) -> list[dict]`, `conversation_of(agent, event) -> str | None`, `lock(repo) -> (ok: bool, holder: str)`, `changed(before, after) -> list[dict]`.

- [ ] **Step 1: failing tests** in `test_chat.py`: `argv_for` per agent, fresh and resumed, with model, effort and read-only (Grok: `--session-id` then `--resume`, `--sandbox workspace`, the deny list, `--permission-mode plan` when read-only; Codex: `exec … --sandbox workspace-write` then `exec resume <id>`, `-c model_reasoning_effort="high"`, `--sandbox read-only`; Gemini: `--conversation <id>`, `--effort`, `--mode plan`); `events` on the real streams saved from the `row-check`, `codex-check` and `gemini-check` runs (trimmed copies as fixtures in `plugin/tests/fixtures/`); `conversation_of` (Codex `thread.started.thread_id`, Gemini `init` `conversation_id`); `lock` held, free, and stale; `changed` from two numstat snapshots; `test_lost_conversation_restarts`.
- [ ] **Step 2:** run `python3 -m unittest plugin/tests/test_chat.py`; expect failures on the missing module.
- [ ] **Step 3: implement.** Reuse `norm`, `tool_summary`, `AGENTS`, `MODEL` from `agent-watch.py` (imported by path, as `agent_mcp.py` does). The CLI starts in its own process group; SIGTERM, SIGINT, SIGHUP and a broken stdout pipe kill the group. Read the child's stdout with a timeout for the idle limit. Save `conversation`, `seen`, `model`, `effort` when the run ends with code 0.
- [ ] **Step 4:** tests pass.
- [ ] **Step 5:** commit.

### Task 2: The turn takeover

**Files:**
- Modify: `plugin/hooks/register.tsx` (two hooks and their helpers; put the pure helpers in a new `plugin/hooks/chat.ts`)
- Test: `plugin/hooks/chat.test.tsx`

**Interfaces:**
- Consumes: Task 1's two commands and event shapes.
- Produces (in `chat.ts`): `route(text: string): { agent: AgentId; message: string } | null` (first word `@grok|@codex|@gemini`, case-insensitive, followed by whitespace or the end); `handoff(messages: SessionMessage[], cap = 60000): string`.

- [ ] **Step 1: failing tests:** `route` cases from Review Focus 3 and 5; `handoff` keeps the newest messages under the cap and reduces tool calls to one line; an un-addressed turn passes through (`next` called once); an addressed turn yields header, text and footer from a mocked `process.spawn`, never calls `next`, and passes the message without its prefix; a missing CLI yields a one-paragraph refusal.
- [ ] **Step 2:** `claude plugin test plugin`; expect the new tests to fail.
- [ ] **Step 3: implement.** `turn.start` (main loop only) stores `route(e.text)` under `e.turnId`. `turn.step` handles `e.index === 0` for a stored turn id: read state, read `$.session.messages({ after: seen })` (all messages when there is no `seen` or the read is denied), write the message file under the chat's state folder, spawn the runner, yield chunks, yield `stop`. Tool and thought events go out as `thinking` chunks; text as `text` chunks; a new block index each time the kind changes.
- [ ] **Step 4:** tests pass; `claude plugin validate plugin`; type check shows no new errors.
- [ ] **Step 5:** commit.

### Task 3: End to end, headless

**Files:** Create: `plugin/tests/e2e-chat.sh` (run by hand; it uses the real CLIs and the throwaway repo at `~/.local/state/grok-bridge-test/repo`).

- [ ] For each installed agent: `claude -p "@<agent> create <agent>-chat.txt containing the word alpha" --plugin-dir plugin`, then, resuming the same session, `@<agent> what word did you put in the file you just made? Answer with the word only.` Expect the file, and `alpha` in the second reply.
- [ ] Stop test: start a long routed turn, kill the `claude -p` process after 15 s, wait 10 s, expect no `grok`, `codex` or `agy` child of the runner alive.
- [ ] Record the results in the PR description.

### Task 4: Docs and PR

- [ ] README: a "Talk to an agent in the chat" section, and the in-place row in the "what each CLI enforces" table. Version 1.3.0. Open the PR. After it is installed, look at a routed turn in the desktop app (the spec's gate before the picker is built).
