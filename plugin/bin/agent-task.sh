#!/bin/sh
# agent-task.sh <agent> <repo> <name> <brief.md> [max-turns] [model]
# Hand one bounded task to a coding agent's headless CLI and leave everything an orchestrator needs to check it.
# <agent> is grok (Grok Build, `grok -p`; Cursor's agent CLI is now Grok Build), codex (OpenAI Codex, `codex exec`,
# signed in with ChatGPT) or gemini (Google's Antigravity CLI, `agy -p`, which replaced the Gemini CLI).
#   - makes <repo>/.worktrees/<agent>-<name> on a fresh branch <agent>/<name> from $GROK_BASE, else the repo's own
#     `git config grok.base` (e.g. origin/integration), else the remote's default branch (origin/HEAD), else origin/main
#   - runs the agent there headless, sandboxed to that worktree, with no approval prompts it could not answer and no
#     commits; how much each CLI can enforce differs (see the README's agent table)
#   - repairs the worktree's .git link afterwards if the run pointed it anywhere else
#   - writes ~/.local/state/grok-tasks/<name>/{brief.md,meta,pid,pidstart,events.ndjson,stderr.log,exit,diffstat}; `exit` is
#     the completion sentinel. (The folder keeps its first name so tasks from earlier versions stay on the board.)
# Efficiency: one task per fresh run (never a long resume chain), tight briefs, low max-turns.
set -u
agent=$1; repo=$2; name=$3; brief=$4; turns=${5:-}; model=${6:-}
case $agent in
  grok) [ -n "$turns" ] || turns=${GROK_MAX_TURNS:-150}; [ -n "$model" ] || model=${GROK_MODEL:-grok-4.7}; cli=grok ;;
  codex) cli=codex ;;
  gemini) cli=agy ;;
  *) echo "unknown agent: $agent (grok, codex or gemini)" >&2; exit 2 ;;
esac
state="$HOME/.local/state/grok-tasks/$name"
wt="$repo/.worktrees/$agent-$name"
branch="$agent/$name"
mkdir -p "$state"
# The Claude session that started the task reviews it; a follow-up keeps the first owner.
owner=${GROK_OWNER:-${CLAUDE_CODE_SESSION_ID:-}}
[ -n "$owner" ] || owner=$(sed -n 's/^owner=//p' "$state/meta" 2>/dev/null)
rm -f "$state/exit" "$state/diffstat"
cp "$brief" "$state/brief.md"
printf 'agent=%s\nrepo=%s\nworktree=%s\nbranch=%s\nmodel=%s\nmax_turns=%s\nstarted=%s\nowner=%s\n' \
  "$agent" "$repo" "$wt" "$branch" "$model" "$turns" "$(date -u +%FT%TZ)" "$owner" >"$state/meta"
# The pid with its start time: a pid alone is reused once this run is gone, and Stop must never reach a stranger.
rm -f "$state/pidstart"
echo $$ >"$state/pid"
LC_ALL=C ps -o lstart= -p $$ >"$state/pidstart" 2>/dev/null
command -v "$cli" >/dev/null 2>&1 || { echo "$cli is not installed or not on PATH" >"$state/stderr.log"; echo 127 >"$state/exit"; exit 127; }
git -C "$repo" fetch -q origin
base=${GROK_BASE:-$(git -C "$repo" config --get grok.base)}
[ -n "$base" ] || base=$(git -C "$repo" symbolic-ref -q --short refs/remotes/origin/HEAD)
[ -n "$base" ] || base=origin/main
[ -d "$wt" ] || git -C "$repo" worktree add -q "$wt" -b "$branch" "$base" || { echo 1 >"$state/exit"; exit 1; }

# The worktree's .git file must point at its admin dir in the repo; a run that rewrote it (an earlier version could not
# write that dir and pointed .git at a copy in /tmp) is put back with git's own repair before and after each run.
relink() {
  git -C "$repo" worktree repair "$wt" >/dev/null 2>&1
  now=$(git -C "$wt" rev-parse --absolute-git-dir 2>/dev/null)
  [ "$now" = "$admin" ] || echo "worktree .git does not point at $admin (now: ${now:-unreadable})" >>"$state/stderr.log"
}
common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)
# Keep the worktrees out of the checkout's own `git status`, in this clone only (nothing tracked changes).
grep -qxF '.worktrees/' "$common/info/exclude" 2>/dev/null || { mkdir -p "$common/info"; printf '\n.worktrees/\n' >>"$common/info/exclude"; }
git -C "$repo" worktree repair "$wt" >/dev/null 2>&1
admin=$(git -C "$wt" rev-parse --absolute-git-dir 2>/dev/null)
case $admin in
  "$common"/worktrees/*) ;;
  *) echo "no git admin dir for $wt (got: ${admin:-nothing})" >"$state/stderr.log"; echo 1 >"$state/exit"; exit 1 ;;
esac
case $admin in *"'"*) echo "admin dir path has a quote: $admin" >"$state/stderr.log"; echo 1 >"$state/exit"; exit 1 ;; esac

# Grok only: a per-task sandbox profile in Grok's sandbox.toml, the workspace profile plus this worktree's admin dir.
# Profiles take literal paths only, so each task adds its own block (under a lock, other tasks edit the same file) and
# removes it when the run ends. Grok reads the profile once at start.
sbx="${GROK_HOME:-$HOME/.grok}/sandbox.toml"
profile="grok-task-$name"
edit_profile() {
  [ "$agent" = grok ] || return 0
  n=0
  until mkdir "$sbx.grok-bridge.lock" 2>/dev/null; do
    # A lock older than 30 s was left by a killed run: edits take milliseconds.
    n=$((n + 1)); [ "$n" -gt 30 ] && rmdir "$sbx.grok-bridge.lock" 2>/dev/null
    sleep 1
  done
  touch "$sbx"
  awk -v b="# grok-bridge $profile begin" -v e="# grok-bridge $profile end" \
    '$0 == b {skip = 1} !skip {print} $0 == e {skip = 0}' "$sbx" >"$sbx.grok-bridge.tmp"
  [ "$1" = add ] && printf '%s\n[profiles.%s]\nextends = "workspace"\nread_write = [%s]\n%s\n' \
    "# grok-bridge $profile begin" "$profile" "'$admin'" "# grok-bridge $profile end" >>"$sbx.grok-bridge.tmp"
  mv "$sbx.grok-bridge.tmp" "$sbx"
  rmdir "$sbx.grok-bridge.lock"
}
trap 'edit_profile remove; relink' EXIT
trap 'exit 143' TERM INT HUP
edit_profile add

rules="Work only inside $wt. Do not commit, push, open PRs, or touch other worktrees. Never edit or replace the worktree's .git file or copy its git dir elsewhere: its admin dir $admin is writable, and the branch and base are set for you; if git refuses something or the base looks wrong, stop and say so. Never read .env files, tokens or credentials. Never deploy or restart anything. When done, end with a short summary: files changed, checks run and their results, anything left undone."
case $agent in
  grok)
    grok -p "$(cat "$brief")" -m "$model" --cwd "$wt" --sandbox "$profile" --permission-mode bypassPermissions \
      --deny 'Bash(git commit*)' --deny 'Bash(git push*)' --deny 'Bash(git reset*)' --deny 'Bash(git checkout*)' \
      --deny 'Bash(git switch*)' --deny 'Bash(git rebase*)' \
      --deny 'Bash(gh *)' --deny 'Bash(ssh *)' --deny 'Bash(scp *)' --deny 'Bash(rsync *)' --deny 'Bash(curl *)' \
      --deny 'Bash(rm -rf*)' --deny 'Bash(*deploy*)' --deny 'Bash(doppler *)' --deny 'Read(**/.env*)' \
      --rules "$rules" --max-turns "$turns" --no-subagents --output-format streaming-json \
      >"$state/events.ndjson" 2>"$state/stderr.log" </dev/null &
    ;;
  codex)
    # workspace-write: writes only to the worktree, /tmp and the added admin dir, with the network off, so nothing
    # can be pushed. exec never asks for approval. Codex has no per-command deny list or turn limit; the rules ride
    # in the prompt and the watchdog below ends a hung run.
    set -- exec --json --cd "$wt" --sandbox workspace-write --add-dir "$admin" --skip-git-repo-check
    [ -n "$model" ] && set -- "$@" --model "$model"
    codex "$@" "$rules

$(cat "$brief")" >"$state/events.ndjson" 2>"$state/stderr.log" </dev/null &
    ;;
  gemini)
    # agy has no working-directory flag: it runs from the worktree. Its default headless mode approves what it can
    # and soft-denies the rest (the run goes on); --sandbox runs its terminal commands in the OS sandbox. No turn
    # limit; the watchdog below ends a hung run.
    set -- -p "$rules

$(cat "$brief")" --output-format stream-json --sandbox
    [ -n "$model" ] && set -- "$@" --model "$model"
    (cd "$wt" && exec agy "$@") >"$state/events.ndjson" 2>"$state/stderr.log" </dev/null &
    ;;
esac
apid=$!
# Watchdog: a run that has written nothing for GROK_IDLE_LIMIT seconds (default 30 min) is hung, often right after its
# final summary; stop it so its result gets reviewed instead of waiting forever.
limit=${GROK_IDLE_LIMIT:-1800}
while kill -0 "$apid" 2>/dev/null; do
  sleep 20
  mt=$(stat -f %m "$state/events.ndjson" 2>/dev/null || stat -c %Y "$state/events.ndjson" 2>/dev/null || date +%s)
  if [ $(( $(date +%s) - mt )) -gt "$limit" ]; then
    echo "watchdog: no output for over ${limit}s, stopped" >>"$state/stderr.log"
    # The CLI's shells and tools go with it. Started by the plugin, this script leads their process group, so the
    # group is told to end while this script sits it out; run another way, only the CLI and its children are.
    if [ "$(ps -o pgid= -p $$ | tr -d ' ')" = "$$" ]; then
      trap '' TERM; kill -TERM 0 2>/dev/null; sleep 5; trap 'exit 143' TERM
    else
      pkill -TERM -P "$apid" 2>/dev/null; kill "$apid" 2>/dev/null; sleep 5
    fi
    pkill -KILL -P "$apid" 2>/dev/null
    kill -9 "$apid" 2>/dev/null
  fi
done
wait "$apid"
code=$?
relink
echo "$code" >"$state/exit"
git -C "$wt" status --short >"$state/diffstat"
git -C "$wt" diff --stat HEAD >>"$state/diffstat"
echo "$agent task $name exit $(cat "$state/exit"); state $state"
