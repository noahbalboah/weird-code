# Weir'd Code

A Claude Code plugin that hands bounded coding tasks to other coding agents (Grok Build, OpenAI Codex or Google's Gemini through the Antigravity CLI) and lets Claude watch, review and stop them. Claude stays the orchestrator and reviewer; the other agent does the work in its own git worktree, on your own subscription to it.

Formerly `grok-bridge`, which drove Grok Build only.

- **MCP tools:** `agent_start`, `agent_list`, `agent_status`, `agent_diff`, `agent_followup`, `agent_stop`, `agent_archive`, `agent_setup`
- **Skill:** `agent-delegate`, the pick an agent → brief → run → review the diff → land workflow
- **Hand-off cards in the chat:** under each `agent_start` call, a card says which agent got the task and what it is doing now, and updates live. Click **Open ›** to see the task in the pane.
- **Pane** (`/weird`): tasks grouped into **Running**, **Needs review**, **PR open** and **Shipped** (a task moves on by itself when its `<agent>/<name>` PR opens and merges; **Archive** hides any other finished task), each with its agent, a live icon (spinner, ⚠ needs a look, ✓ ready, ✕ failed, merged), elapsed time, lines changed (+/− with a bar), tokens, what it is doing right now, and its PR. Click a task for its details:
  - **Stop**, **Ask Claude to review** (sends Claude a review prompt), **Clean up worktree** after the PR merges;
  - **Follow up**: type a correction and the same agent gets one more run on the same worktree;
  - brief, changed files, and a transcript whose tool calls fold into expandable groups.
  **+ New task** opens a full form: agent, brief (with a wrapped preview), repo picker, name (suggested from the brief), model, and the turn limit for Grok.
- **Band above the prompt:** each running or recent task with its icon, elapsed time and current step; click to open it. Plus an `Agents: N running` status-line entry and a toast when a task finishes or goes quiet.
- **CLI:** `python3 plugin/bin/agent-watch.py` for a terminal board (`--once`, `--json`, `--backends`, `--detail NAME`, `--start NAME REPO BRIEF [TURNS] [MODEL] [AGENT]`, `--followup NAME TEXT`, `--stop NAME`, `--cleanup NAME`)

## Agents

| `agent` | CLI it runs | Sign-in | Sandbox | Command denials | Turn limit |
|---|---|---|---|---|---|
| `grok` (default) | `grok -p` (Grok Build; Cursor's agent CLI is now Grok Build too) | `grok login` | per-task profile: writes only to the worktree, `/tmp`, `~/.grok` and the worktree's git admin dir | yes: `git commit/push/reset/checkout/switch/rebase`, `gh`, `ssh`, `scp`, `rsync`, `curl`, `rm -rf`, `*deploy*`, `doppler`, reading `.env*` | `--max-turns` |
| `codex` | `codex exec --json --sandbox workspace-write` | `codex login` (ChatGPT plan) | writes only to the worktree, `/tmp` and the git admin dir; network off, so nothing can be pushed | none: Codex has no per-command deny list; the rules ride in the prompt | none; the idle watchdog ends a hung run |
| `gemini` | `agy -p --output-format stream-json --sandbox` (Antigravity CLI, which replaced the Gemini CLI in June 2026) | run `agy` once to sign in | terminal commands run in the OS sandbox | Antigravity's own `permissions.deny` rules in `~/.gemini/antigravity-cli/settings.json`, if you set any; commands it can't approve headless are skipped and the run goes on | none; the idle watchdog ends a hung run |

The plugin only claims what each CLI enforces. With Codex and Gemini the "no commits, stay in the worktree" rules come from the sandbox and the prompt, not from a deny list.

## Talk to an agent in the chat

Start a prompt with `@grok`, `@codex` or `@gemini` and that agent answers it, in the same chat:

```
@grok fix the overflow in the header
```

- **It works in place.** The agent runs in the folder the chat is in, with its own tools, and may edit files. It asks no permission; its own sandbox is the limit. Nothing is committed: you or Claude commit.
- **Its reply is the chat's reply.** Claude is not called for that turn. The reply starts with the agent's name and model, shows what it is doing while it works, and ends with the files it changed, its tokens and the time taken.
- **It remembers.** A later `@grok` resumes Grok's own conversation for this chat, and is told what was said in the chat since its last reply. The first one gets the conversation so far (the newest 60,000 characters).
- **Claude sees it.** The reply is an ordinary message in the transcript, so Claude knows what the agent said when you go back to typing without an `@`.
- **Stop** on the turn stops the agent.
- **Plan mode** runs the agent read-only.
- One agent works in a project at a time.

What each CLI enforces in place, which is less than in a worktree task because your real files are there:

| | Reading `.env*` | Commits, pushes, `gh`, deploys | Writes |
|---|---|---|---|
| Grok | blocked (deny rule) | blocked (deny rules) | its `workspace` sandbox |
| Codex | asked not to, in the prompt | asked not to (its sandbox has the network off) | `workspace-write`: the project and `/tmp` |
| Gemini | asked not to, in the prompt | asked not to | terminal commands in its OS sandbox |

This needs the hooks module, which Claude Code loads in the CLI, the desktop Code tab and VS Code. In a remote SSH, WSL or cloud session `@grok` is plain text to Claude. `/rewind` does not undo an agent's edits; the reply lists the files it touched.

## Hands-off review

When a run exits (finished, failed, or out of turns), the session that started it hears about it by itself about a minute later, so a follow-up sent in that minute still wins: it claims the run (a lock file per run, so it is told once) and gets a message of its own with why the run stopped, the end of the agent's own words, the diffstat and a review prompt. The exit file decides it, not the session's memory, so a run that ended while the plugin reloaded, or within six hours before the session opened, is still reported. Orchestrators never need to poll for the exit file. Claude then checks the diff, runs the checks, and opens the PR, sends one follow-up, or archives it. `GROK_AUTO_REVIEW=0` turns this off. On the board each card in **Needs review** says why: the turn limit it hit, its exit code (with the agent's own error for Codex and Gemini), the watchdog, or a diff nobody has reviewed yet. A run that writes nothing for `GROK_IDLE_LIMIT` seconds (default 1800) is stopped by a watchdog, so a hung run still reaches review.

## How a task runs

`agent_start` (or `plugin/bin/agent-task.sh <agent> <repo> <name> <brief.md> [max-turns] [model]`) does the following:

1. Creates `<repo>/.worktrees/<agent>-<name>` on a new branch `<agent>/<name>`, from `$GROK_BASE`, else the repo's `git config grok.base`, else the remote's default branch, else `origin/main`. A repo whose work lands on another branch than its default sets it once: `git -C <repo> config grok.base origin/integration`.
2. Runs the agent's CLI there headless, sandboxed as in the table above, with no approval prompts it could not answer, and a rule to stay in the worktree, never commit, and finish with a summary.
3. Puts the worktree's `.git` link back with `git worktree repair` if the run pointed it anywhere else (`--cleanup` does the same before it removes a worktree).
4. Adds `.worktrees/` to the clone's own `.git/info/exclude`, so the worktrees stay out of the checkout's `git status` (nothing tracked changes).
5. Streams the agent's events to `~/.local/state/grok-tasks/<name>/events.ndjson`, and writes `exit` and `diffstat` when the run ends. (The folder keeps its old name so tasks from grok-bridge stay on the board.)

The agent never commits. You, or Claude, review `agent_diff` (staged and unstaged changes against `HEAD`, and new files in full), run the checks, commit and open the PR.

## Requirements

- [Claude Code](https://claude.com/claude-code) 2.1.287 or later. The pane and the hand-off cards need the desktop app; the tools and skill work anywhere. The pane, the cards and `@agent` do not run in SSH or WSL sessions, and cloud sessions do not load the plugin.
- At least one agent CLI on your PATH, signed in: `grok`, `codex` or `agy`.
- `python3` and `git`. `gh`, signed in, lets the board show each task's pull request.
- macOS or Linux; the sandboxes use the OS sandbox.

## Install

```bash
claude plugin marketplace add noahbalboah/weird-code
```

```bash
claude plugin install weird-code@weird-code
```

Then restart Claude Code, or run `/reload-plugins`, and run `/weird-setup`: it checks `git`, `gh` and each agent CLI (installed, signed in, and the models the account offers) and says what to run for anything missing. Claude can run the same check with `agent_setup`, and `python3 plugin/bin/agent-watch.py --doctor` prints it in a terminal. Coming from grok-bridge: uninstall `grok-bridge@grok-bridge` first; your tasks carry over.

## Settings

The names keep their `GROK_` prefix from grok-bridge so existing settings keep working.

| env | default | what |
|---|---|---|
| `GROK_MODEL` | `grok-4.7` | Grok's model for new tasks (Codex and Gemini use their CLI's configured default) |
| `GROK_BASE` | `git config grok.base`, else the remote default branch | ref every task's worktree branches from |
| `GROK_AUTO_REVIEW` | `1` | `0` stops the automatic hand-off to Claude |
| `GROK_MAX_TURNS` | `150` | Grok's turn limit when none is given; a follow-up gets at least 150 |
| `GROK_IDLE_LIMIT` | `1800` | seconds without output before the watchdog stops a run, for every agent |

## Tests

```bash
python3 -m unittest discover plugin/tests
```

```bash
claude plugin test plugin
```

`python3 plugin/tests/e2e_chat.py <agent> <a git checkout>` checks `@agent` end to end by hand: it runs the real CLI in a headless Claude Code session (a first turn, a follow-up from the agent's memory, and a stop that must leave no process).

## Safety notes

The deny lists and sandboxes are guard rails, not a security boundary against a hostile model: a headless run executes commands without asking. Grok's deny list matches the command as written, so `git commit` is refused but the same thing spelled another way is not, and it stops the file-read tool on `.env` files, not a shell command that prints one. Keep secrets out of any folder an agent works in. The first `@agent` in a chat sends that agent's provider up to 60,000 characters of the conversation so far. Point it only at repos you'd let an agent edit, keep briefs bounded, and always review the diff before you commit. Task state, transcripts included, stays local in `~/.local/state/grok-tasks/`.

## License

MIT
