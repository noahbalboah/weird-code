#!/usr/bin/env python3
"""End-to-end check of `@agent` in the chat, by hand: it runs the real CLIs and a real headless Claude Code session.

  python3 plugin/tests/e2e_chat.py <agent> <git checkout to work in>

Two turns in one session: the agent makes a file, then is asked what it wrote, which it can only answer from its own
resumed conversation. Then a stop test: a long turn is killed and no agent process may be left. Prints PASS or FAIL
per check. Claude is never called (the turns cost $0)."""
import json, os, signal, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.join(HERE, '..')
CLI = {'grok': 'grok', 'codex': 'codex', 'gemini': 'agy'}


def turn(repo, prompt, session=''):
    """One headless turn: (session id, the recorded reply's text, cost)."""
    argv = ['claude', '-p', prompt, '--plugin-dir', PLUGIN, '--model', 'haiku', '--output-format', 'stream-json', '--verbose']
    if session:
        argv += ['--resume', session]
    out = subprocess.run(argv, cwd=repo, capture_output=True, text=True).stdout
    sid, said, cost = session, '', None
    for line in out.splitlines():
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if m.get('type') == 'system' and m.get('subtype') == 'init':
            sid = m.get('session_id', sid)
        elif m.get('type') == 'assistant':
            said += ''.join(b.get('text', '') for b in m['message'].get('content', []))
        elif m.get('type') == 'result':
            cost = m.get('total_cost_usd')
    return sid, said, cost


def agents_alive(cli):
    r = subprocess.run(['pgrep', '-fl', f'(^|/){cli} '], capture_output=True, text=True).stdout
    return [l for l in r.splitlines() if 'pgrep' not in l and 'e2e_chat' not in l]


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))
    return ok


def main():
    agent, repo = sys.argv[1], os.path.realpath(sys.argv[2])
    name = f'{agent}-chat-e2e.txt'
    path = os.path.join(repo, name)
    if os.path.exists(path):
        os.remove(path)
    ok = True

    sid, said, cost = turn(repo, f'@{agent} create a file named {name} containing exactly the word alpha')
    ok &= check('first turn: reply names the agent', said.startswith(f'**{agent.capitalize()}**'), said[:200])
    ok &= check('first turn: file written', os.path.exists(path) and open(path).read().strip() == 'alpha', said[-300:])
    ok &= check('first turn: Claude not called', cost == 0, str(cost))

    _, said2, _ = turn(repo, f'@{agent} what word did you put in the file you just made? Answer with the word only.', sid)
    ok &= check('follow-up: the agent remembers', 'alpha' in said2.lower(), said2[:300])
    if os.path.exists(path):
        os.remove(path)

    before = set(agents_alive(CLI[agent]))
    p = subprocess.Popen(['claude', '-p', f'@{agent} run the shell command `sleep 120` and then say done', '--plugin-dir', PLUGIN,
                          '--model', 'haiku'], cwd=repo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(20)
    started = set(agents_alive(CLI[agent])) - before
    p.send_signal(signal.SIGINT)
    try:
        p.wait(timeout=20)
    except subprocess.TimeoutExpired:
        p.kill()
    time.sleep(8)
    left = set(agents_alive(CLI[agent])) - before
    ok &= check('stop: the agent had started', bool(started))
    ok &= check('stop: no agent process left', not left, '; '.join(left)[:300])
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
