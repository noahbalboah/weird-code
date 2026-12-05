#!/usr/bin/env python3
"""Weir'd Code MCP server (stdio, no dependencies). Tools to start, list, watch, diff and stop coding-agent tasks
(Grok Build, Codex, Gemini). Task state lives in ~/.local/state/grok-tasks/<name>/ (written by ../bin/agent-task.sh)
and is read through ../bin/agent-watch.py, the same code the pane uses."""
import importlib.util, json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location('agent_watch', os.path.join(HERE, '..', 'bin', 'agent-watch.py'))
W = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(W)


def need(args, key):
    v = args.get(key)
    if not v:
        raise ValueError(f'missing {key}')
    return v


def task_name(args):
    name = need(args, 'name')
    if not W.is_task(name):
        raise ValueError(f'no task named {name}')
    return name


def watch(*args):
    """Run one of the watcher's actions, as the pane's buttons do; its last line is the answer."""
    r = subprocess.run([sys.executable, os.path.join(HERE, '..', 'bin', 'agent-watch.py'), *args],
                       capture_output=True, text=True)
    out = (r.stdout if r.returncode == 0 else r.stderr).strip()
    if r.returncode != 0:
        raise ValueError(out or 'failed')
    return out


def t_list(a):
    b = W.backends()
    head = 'agents: ' + ', '.join(f"{k} ({v['cli']}) " + ('ready' if v['installed'] else 'not installed')
                                  for k, v in b.items())
    rows = [f"{t['name']:<20} {t['agent']:<6} {t['state']:<8} events {t['events']:>5} idle {t['idle']}s"
            for t in map(W.task_json, W.names())]
    return '\n'.join([head, ''] + (rows or ['(no tasks)']))


def t_status(a):
    name = task_name(a)
    t = W.task_detail(name)
    words = next((x['body'] for x in reversed(t['entries']) if x['kind'] == 'text'), '')
    keep = ('name', 'agent', 'model', 'state', 'why', 'running', 'idle', 'elapsed', 'tokens', 'events', 'added',
            'removed', 'branch', 'worktree', 'pr', 'limited')
    out = {k: t[k] for k in keep}
    out['diffstat'] = t['diffstat']
    out['stderr'] = t['stderr']
    out['last_text'] = words[-int(a.get('tail_chars', 1500)):]
    return json.dumps(out, indent=1)


def t_diff(a):
    name = task_name(a)
    wt = W.meta_of(os.path.join(W.ROOT, name)).get('worktree')
    if not wt or not os.path.isdir(wt):
        return 'no worktree for ' + name
    git = lambda *args: subprocess.run(['git', '-C', wt, *args], capture_output=True, text=True, errors='replace').stdout
    limit = int(a.get('max_chars', 20000))
    stat = git('status', '--short')
    # Against HEAD, so what the agent staged is here too; then each new file whole, which `git diff` leaves out.
    diff = git('diff', 'HEAD')
    for f in git('ls-files', '--others', '--exclude-standard', '-z').split('\0'):
        if len(diff) > limit:
            break
        if f:
            diff += git('diff', '--no-index', '--', '/dev/null', f)
    return stat + '\n' + (diff[:limit] + ('\n... (truncated)' if len(diff) > limit else ''))


def t_start(a):
    name, repo, brief = need(a, 'name'), need(a, 'repo'), need(a, 'brief')
    agent = a.get('agent') or 'grok'
    if not W.NAME.match(name):
        raise ValueError('name must be lowercase letters, digits and dashes')
    model = a.get('model') or ''
    if model and not W.MODEL.match(model):
        raise ValueError('model must be a model id such as grok-4.7 or gpt-5.5')
    # No max_turns: an empty argument lets agent-task.sh apply GROK_MAX_TURNS (default 150) for Grok, as the pane and
    # the CLI do. Codex and Gemini have no turn limit to set.
    turns = str(int(a['max_turns'])) if a.get('max_turns') else ''
    watch('--start', name, repo, brief, turns, model, agent)
    label = W.AGENTS[agent]['label']
    return (f'handed {name} to {label} in {repo}/.worktrees/{agent}-{name} on branch {agent}/{name}. When the run '
            f'stops this session gets a message with the outcome: do not poll or wait on it.')


def t_setup(a):
    return W.doctor()


def t_stop(a):
    return watch('--stop', task_name(a))


def t_followup(a):
    return watch('--followup', task_name(a), need(a, 'text'))


def t_archive(a):
    return watch('--dismiss', task_name(a))


S = {'type': 'string'}
NAME = {'type': 'string', 'description': 'The task name, as given to agent_start.'}
TOOLS = {
    'agent_list': (t_list, 'List the agents (installed or not) and every task with its agent, state, event count and '
                   'idle time.', {}, []),
    'agent_setup': (t_setup, 'The setup check: git, gh and each agent CLI (installed, version, signed in, and the '
                    'models its account offers), with what to run for anything missing. Use it to walk someone '
                    'through setting the plugin up, or when a task fails to start.', {}, []),
    'agent_status': (t_status, "One task's agent, state and why, metadata, diffstat, stderr tail and the end of the "
                     "agent's own words.", {'name': NAME, 'tail_chars': {'type': 'integer'}}, ['name']),
    'agent_diff': (t_diff, "Everything uncommitted the agent left in its worktree: staged and unstaged changes and new "
                   "files in full (review this; never trust the summary).",
                   {'name': NAME, 'max_chars': {'type': 'integer'}}, ['name']),
    'agent_start': (t_start, 'Hand a bounded task to a coding agent: a new worktree <repo>/.worktrees/<agent>-<name> '
                    'on branch <agent>/<name> from the remote default branch (or $GROK_BASE), sandboxed, no commits. '
                    'The brief is the whole instruction: the agent sees none of this conversation. agent: grok (Grok '
                    'Build, also Cursor\'s CLI; the default), codex (OpenAI Codex with ChatGPT sign-in) or gemini '
                    '(Google Antigravity CLI). The session hears when it stops; do not poll.',
                    {'name': {'type': 'string', 'description': 'A lowercase slug, unique across tasks.'},
                     'repo': {'type': 'string', 'description': 'Absolute path to a git checkout with an origin remote.'},
                     'brief': S,
                     'title': {'type': 'string', 'description': 'A short human title for the chat\'s hand-off row, '
                               'such as "Native: controller window navigation". Defaults to the name.'},
                     'agent': {'type': 'string', 'enum': list(W.AGENTS), 'description': 'Default grok.'},
                     'model': {'type': 'string', 'description': "Leave unset for the agent's default."},
                     'max_turns': {'type': 'integer', 'description': 'Grok only; leave unset for the default.'}},
                    ['name', 'repo', 'brief']),
    'agent_followup': (t_followup, 'One more run of a finished task on the same worktree and agent, with a correction '
                       'added to its brief.', {'name': NAME, 'text': S}, ['name', 'text']),
    'agent_stop': (t_stop, 'Stop a running task.', {'name': NAME}, ['name']),
    'agent_archive': (t_archive, 'Archive a finished task so it leaves the board (after landing it, or deciding not '
                      'to). A task whose PR opens or merges moves on by itself; archive the rest.', {'name': NAME},
                      ['name']),
}


def reply(i, result=None, error=None):
    msg = {'jsonrpc': '2.0', 'id': i}
    msg['error' if error else 'result'] = error or result
    sys.stdout.write(json.dumps(msg) + '\n')
    sys.stdout.flush()


for line in sys.stdin:
    try:
        req = json.loads(line)
    except ValueError:
        continue
    i, m, p = req.get('id'), req.get('method'), req.get('params') or {}
    if i is None:
        continue  # notifications
    if m == 'initialize':
        reply(i, {'protocolVersion': p.get('protocolVersion', '2025-06-18'), 'capabilities': {'tools': {}},
                  'serverInfo': {'name': 'weird-code', 'version': '1.3.2'}})
    elif m == 'ping':
        reply(i, {})
    elif m == 'tools/list':
        reply(i, {'tools': [{'name': n, 'description': d,
                             'inputSchema': {'type': 'object', 'properties': props, 'required': req_}}
                            for n, (_, d, props, req_) in TOOLS.items()]})
    elif m == 'tools/call':
        fn = TOOLS.get(p.get('name'), (None,))[0]
        if not fn:
            reply(i, error={'code': -32602, 'message': 'unknown tool'})
            continue
        try:
            reply(i, {'content': [{'type': 'text', 'text': fn(p.get('arguments') or {})}]})
        except Exception as e:  # report to the caller as a tool error, keep serving
            reply(i, {'content': [{'type': 'text', 'text': f'error: {e}'}], 'isError': True})
    else:
        reply(i, error={'code': -32601, 'message': 'method not found'})
