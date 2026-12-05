#!/usr/bin/env python3
"""One agent turn in place, for the chat: `@grok fix the header` in a Claude Code session.

  agent-chat.py state <agent> --chat <session id>
  agent-chat.py run <agent> <repo> <message file, or - for stdin> --chat <session id> [--seen <uuid>] [--model M] [--effort E]
                [--read-only]

`run` starts the agent's CLI in <repo> itself (no worktree), resuming the conversation this chat already has with
that agent, and prints one JSON object per line: start, then text / thought / tool pieces as they arrive, then done.
The hooks module streams those into the chat as the turn's reply. What each CLI enforces in place: Grok takes the hard
deny list (no .env reads, no commits or pushes); Codex and Antigravity have only their own sandbox, and the rules ride
in the prompt. State lives in ~/.local/state/grok-tasks/chats/<session id>/<agent>.json."""
import argparse, hashlib, importlib.util, json, os, re, select, shutil, signal, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location('agent_watch', os.path.join(HERE, 'agent-watch.py'))
W = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(W)

CHATS = os.path.join(W.ROOT, 'chats')
CHAT = re.compile(r'^[A-Za-z0-9][A-Za-z0-9-]{7,63}$')
EFFORTS = {
    'grok': ('low', 'medium', 'high', 'xhigh'),
    'codex': ('minimal', 'low', 'medium', 'high', 'xhigh', 'max'),
    'gemini': ('low', 'medium', 'high', 'xhigh', 'max'),
}
# The same list agent-task.sh gives a worktree task.
GROK_DENY = ['Bash(git commit*)', 'Bash(git push*)', 'Bash(git reset*)', 'Bash(git checkout*)', 'Bash(git switch*)',
             'Bash(git rebase*)', 'Bash(gh *)', 'Bash(ssh *)', 'Bash(scp *)', 'Bash(rsync *)', 'Bash(curl *)',
             'Bash(rm -rf*)', 'Bash(*deploy*)', 'Bash(doppler *)', 'Read(**/.env*)']


def rules(repo):
    return (f'You are answering in a chat, working directly in {repo}. Work only inside that folder. Do not commit, '
            'push, open PRs, switch branches or reset anything: the person commits. Never read .env files, tokens or '
            'credentials. Never deploy or restart anything. When you changed something, end with a short summary: '
            'files changed, checks run and their results, anything left undone.')


def argv_for(agent, repo, message, conv='', model='', effort='', read_only=False):
    """The CLI call for one turn; `conv` is the conversation to resume, '' for a new one. Codex and Antigravity have
    no working-directory flag that a resume accepts, so the caller runs them with cwd=repo."""
    if agent == 'grok':
        a = ['grok', '-p', message, '-m', model or W.AGENTS['grok']['model'], '--cwd', repo, '--sandbox', 'workspace',
             '--permission-mode', 'plan' if read_only else 'bypassPermissions']
        for d in GROK_DENY:
            a += ['--deny', d]
        a += ['--rules', rules(repo), '--max-turns', os.environ.get('GROK_MAX_TURNS') or '150', '--no-subagents',
              '--output-format', 'streaming-json']
        if effort:
            a += ['--effort', effort]
        return a + (['--resume', conv] if conv else [])
    text = rules(repo) + '\n\n' + message
    if agent == 'codex':
        a = ['codex', 'exec'] + (['resume', conv] if conv else [])
        a += ['--json', '--skip-git-repo-check', '-c', f'sandbox_mode="{"read-only" if read_only else "workspace-write"}"']
        if model:
            a += ['-m', model]
        if effort:
            a += ['-c', f'model_reasoning_effort="{effort}"']
        return a + [text]
    a = ['agy', '-p', text, '--output-format', 'stream-json', '--sandbox']
    if read_only:
        a += ['--mode', 'plan']
    if model:
        a += ['--model', model]
    if effort:
        a += ['--effort', effort]
    return a + (['--conversation', conv] if conv else [])


def events(agent, e, repo=''):
    """One event of the CLI's stream as the pieces the chat shows: {kind: text|thought|tool|error, body}, or
    {kind: usage, tokens}."""
    if agent == 'grok':
        t = e.get('type')
        if t in ('text', 'thought') and isinstance(e.get('data'), str):
            return [{'kind': t, 'body': e['data']}]
        if t == 'tool_call':
            return [{'kind': 'tool', 'body': W.tool_summary(e, repo)}]
        if t == 'end':
            u = e.get('usage') or {}
            return [{'kind': 'usage', 'tokens': int(u.get('input_tokens', 0)) + int(u.get('output_tokens', 0))}]
        if t == 'error':
            return [{'kind': 'error', 'body': str(e.get('message') or e.get('error') or e.get('data') or 'error')}]
        return []
    try:
        kind, body, tokens = W.norm(agent, e, repo)
    except (AttributeError, TypeError):
        return []
    if kind == 'usage':
        return [{'kind': 'usage', 'tokens': tokens}]
    return [{'kind': kind, 'body': body}] if kind else []


def conversation_of(agent, e):
    """The id this event gives the agent's conversation, to resume it next turn; None for any other event."""
    if agent == 'grok':
        return e.get('sessionId') if e.get('type') == 'end' else None
    if agent == 'codex':
        return e.get('thread_id') if e.get('type') == 'thread.started' else None
    return e.get('conversation_id') if e.get('event') == 'init' else None


def root_of(repo):
    """What the in-place lock is on: the git top level, or the folder itself outside a checkout."""
    r = subprocess.run(['git', '-C', repo, 'rev-parse', '--show-toplevel'], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else os.path.realpath(repo)


def lock(repo, agent='', chat=''):
    """Take the one in-place run a repo allows: (True, lock path), or (False, who holds it). A holder whose process
    is gone is replaced."""
    d = os.path.join(CHATS, 'locks')
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, hashlib.sha1(root_of(repo).encode()).hexdigest()[:16] + '.json')
    for _ in range(2):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                held = json.load(open(path))
            except (OSError, ValueError):
                held = {}
            # Held while the runner or the CLI it started is still running: a runner killed outright leaves its CLI
            # working in the folder.
            if isinstance(held, dict) and any(W.is_process(held.get(k), held.get(k + '_start')) for k in ('pid', 'child')):
                return False, f"{W.AGENTS.get(held.get('agent'), {}).get('label', 'an agent')} is already working here"
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
            continue
        with os.fdopen(fd, 'w') as f:
            json.dump(holder(agent, chat), f)
        return True, path
    return False, 'another agent is already working here'


def holder(agent, chat, child=None):
    """What the lock file says: who holds it, as pids with their start times."""
    h = {'pid': os.getpid(), 'pid_start': W.started_at(os.getpid()), 'agent': agent, 'chat': chat}
    if child:
        h.update(child=child, child_start=W.started_at(child))
    return h


def snapshot(repo):
    """Each changed or new file's lines added and removed against HEAD: {path: (added, removed)}. {} outside git."""
    out = {}
    r = subprocess.run(['git', '-C', repo, 'diff', '--numstat', 'HEAD'], capture_output=True, text=True)
    if r.returncode != 0:
        return out
    for l in r.stdout.splitlines():
        a, rm, path = (l.split('\t') + ['', ''])[:3]
        out[path] = (int(a) if a.isdigit() else 0, int(rm) if rm.isdigit() else 0)
    new = subprocess.run(['git', '-C', repo, 'ls-files', '--others', '--exclude-standard'], capture_output=True, text=True)
    for f in new.stdout.splitlines():
        try:
            out[f] = (sum(1 for _ in open(os.path.join(repo, f), 'rb')), 0)
        except OSError:
            pass
    return out


def changed(before, after):
    """The files a turn touched, from the snapshots either side of it."""
    files = []
    for path in sorted(set(before) | set(after)):
        b, a = before.get(path, (0, 0)), after.get(path, (0, 0))
        if a != b:
            files.append({'path': path, 'added': max(0, a[0] - b[0]), 'removed': max(0, a[1] - b[1])})
    return files


def state_path(chat, agent):
    return os.path.join(CHATS, chat, agent + '.json')


def load_state(chat, agent):
    try:
        return json.load(open(state_path(chat, agent)))
    except (OSError, ValueError):
        return {}


def save_state(chat, agent, st):
    os.makedirs(os.path.dirname(state_path(chat, agent)), exist_ok=True)
    tmp = state_path(chat, agent) + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(st, f)
    os.replace(tmp, state_path(chat, agent))


def emit(obj):
    sys.stdout.write(json.dumps(obj) + '\n')
    sys.stdout.flush()


def refuse(why):
    emit({'kind': 'error', 'body': why})
    sys.exit(2)


def run(a):
    agent, repo, chat = a.agent, os.path.realpath(a.repo), a.chat
    info = W.AGENTS[agent]
    if not shutil.which(info['cli']):
        refuse(f"{info['label']} needs the `{info['cli']}` CLI on PATH, signed in.")
    if not os.path.isdir(repo):
        refuse(f'No such folder: {repo}')
    if a.model and not W.MODEL.match(a.model):
        refuse(f'Not a model id: {a.model}')
    if a.effort and a.effort not in EFFORTS[agent]:
        refuse(f"{info['label']} takes effort {', '.join(EFFORTS[agent])}; not {a.effort}.")
    try:
        message = sys.stdin.read() if a.message == '-' else open(a.message).read()
    except OSError as e:
        refuse(f'Cannot read the message: {e}')
    ok, held = lock(repo, agent, chat)
    if not ok:
        refuse(held + '. Wait for it to finish, or stop it.')

    st = load_state(chat, agent)
    conv = st.get('conversation', '')
    model = a.model or st.get('model', '') or info['model']
    effort = a.effort or st.get('effort', '')
    d = os.path.dirname(state_path(chat, agent))
    os.makedirs(d, exist_ok=True)
    before = snapshot(repo)
    started = time.time()
    emit({'kind': 'start', 'label': info['label'], 'model': model, 'effort': effort, 'resumed': bool(conv)})

    child = subprocess.Popen(argv_for(agent, repo, message, conv, model, effort, a.read_only), cwd=repo,
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=open(os.path.join(d, agent + '.stderr.log'), 'w'), start_new_session=True)
    W.dump_json(held, holder(agent, chat, child.pid))

    def end_child():
        # The CLI leads its own process group, so its shells and tools go with it.
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(child.pid, sig)
            except (ProcessLookupError, PermissionError):
                break
            try:
                child.wait(timeout=5)
                break
            except subprocess.TimeoutExpired:
                continue

    def stop(code):
        end_child()
        try:
            os.remove(held)
        except OSError:
            pass
        os._exit(code)

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, lambda *_: stop(143))

    limit = int(os.environ.get('GROK_IDLE_LIMIT') or 1800)
    # The CLI's own stream for this turn, kept for a look when a reply goes wrong; each turn replaces the last.
    raw = open(os.path.join(d, agent + '.events.ndjson'), 'w')
    tokens, said, went_quiet, buf = 0, False, False, b''
    fd = child.stdout.fileno()
    try:
        while True:
            ready, _, _ = select.select([fd], [], [], limit)
            if not ready:
                went_quiet = True
                break
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            buf += chunk
            *lines, buf = buf.split(b'\n')
            for line in lines:
                raw.write(line.decode('utf-8', 'replace') + '\n')
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(e, dict):
                    continue
                conv = conversation_of(agent, e) or conv
                for piece in events(agent, e, repo):
                    if piece['kind'] == 'usage':
                        tokens = max(tokens, piece['tokens']) if agent != 'codex' else tokens + piece['tokens']
                        continue
                    said = said or piece['kind'] in ('text', 'tool')
                    emit(piece)
            raw.flush()
    except BrokenPipeError:
        stop(141)  # the chat went away
    if went_quiet:
        emit({'kind': 'error', 'body': f"{info['label']} wrote nothing for {limit // 60} minutes and was stopped."})
        end_child()
    code = child.wait()
    try:
        os.remove(held)
    except OSError:
        pass

    if code != 0 and st.get('conversation') and not said:
        # A resume the CLI refused before doing anything: forget that conversation so the next try starts a new one
        # with a full hand-off.
        save_state(chat, agent, {k: v for k, v in st.items() if k not in ('conversation', 'seen')})
        emit({'kind': 'lost'})
        sys.exit(3)
    if code != 0 and not went_quiet:
        err = W.rd(d, agent + '.stderr.log').strip()[-600:]
        emit({'kind': 'error', 'body': f"{info['label']} exited with code {code}." + (f'\n{err}' if err else '')})
    new = {**st, 'model': model, 'effort': effort}
    if conv:
        new['conversation'] = conv
    if code == 0 and a.seen:
        new['seen'] = a.seen
    save_state(chat, agent, new)
    emit({'kind': 'done', 'code': code, 'tokens': tokens, 'seconds': int(time.time() - started),
          'files': changed(before, snapshot(repo))})


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('state')
    r = sub.add_parser('run')
    for x in (s, r):
        x.add_argument('agent', choices=list(W.AGENTS))
    r.add_argument('repo')
    r.add_argument('message')
    for x in (s, r):
        x.add_argument('--chat', required=True)
    r.add_argument('--seen', default='')
    r.add_argument('--model', default='')
    r.add_argument('--effort', default='')
    r.add_argument('--read-only', action='store_true')
    a = p.parse_args()
    if not CHAT.match(a.chat):
        refuse('bad chat id')
    if a.cmd == 'state':
        print(json.dumps(load_state(a.chat, a.agent)))
    else:
        run(a)


if __name__ == '__main__':
    main()
