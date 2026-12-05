---
name: agent-delegate
description: Hand a bounded coding, fix, survey or check task to another coding agent (Grok Build by default, or Codex or Gemini) instead of a Claude agent, then review and land it. Use whenever delegating work, unless the task needs Claude (hard design or debugging, a security-sensitive change, or the agent failed twice).
---

# Delegate to another agent

Claude orchestrates and reviews; the other agent does the bounded work. That saves Claude usage for the parts that need it.

1. **Pick the agent.** `grok` (Grok Build, flat subscription, the default; it is also Cursor's agent CLI now), `codex` (OpenAI Codex on the ChatGPT sign-in) or `gemini` (Google's Antigravity CLI, which replaced the Gemini CLI). `agent_list` says which are installed; `agent_setup` also says which are signed in, and what to run for one that is not. Use Grok unless the user names another, or Grok failed at this task.
2. **Brief.** Write a self-contained brief: the agent sees none of this conversation. Give the repo and area, the problem and evidence, what done looks like, the checks to run, and "end with a summary: files changed, checks run, anything left undone". The wrapper already adds the rules: stay in the worktree, no commits, pushes or PRs, never read .env files, no deploys.
3. **Start.** Use `agent_start` with `name` (a lowercase slug), `title` (a short human title for the chat's hand-off row), `repo` (an absolute path to a git checkout with an `origin` remote), `brief` and `agent`. Optional: `model` (leave unset for the agent's default) and, for Grok only, `max_turns` (default `$GROK_MAX_TURNS` or 150).
4. **Don't wait.** The chat shows a hand-off card under the call; a click opens the task in the **Weir'd Code** pane (`/weird`). Don't poll `agent_status` or wait on the run: when it stops, the plugin sends this session a message with why it stopped, the agent's last words and the diffstat. Review it then.
5. **Review.** `agent_diff` shows what actually changed: staged and unstaged edits and new files in full. Judge the diff, not the agent's summary, and run the checks yourself in `<repo>/.worktrees/<agent>-<name>`.
6. **Land.** Commit the way the repo expects, push the `<agent>/<name>` branch and open the PR as usual. If the diff is wrong, `agent_followup` once with a correction; otherwise take the work to Claude.
7. **Close it out.** Once a PR is open the task shows as *PR open*, and once it merges as *Shipped*, by itself. If you reject the work, or land it without a PR, use `agent_archive` so it leaves *Needs review*.
8. **Efficiency.** One task per run, never a long resume chain. Stop runaway tasks with `agent_stop`. Remove the worktree after the PR merges (the pane's **Clean up worktree**).
