"""The in-place chat runner (bin/agent-chat.py). Run: python3 -m unittest discover plugin/tests
The run-loop tests put a fake `grok` on PATH and point HOME at a temp folder, so no real CLI or state is touched."""
import importlib.util, json, os, stat, subprocess, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
CHAT_PY = os.path.join(HERE, '..', 'bin', 'agent-chat.py')
_spec = importlib.util.spec_from_file_location('agent_chat', CHAT_PY)
C = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(C)

SID = 'f7188f36-cd71-400a-844a-9497b87ebc21'
# A fake grok: says a line, writes a file, ends with its session id. Refuses a --resume of the id "gone".
FAKE_GROK = r'''#!/usr/bin/env python3
import json, sys
a = sys.argv[1:]
if '--resume' in a and a[a.index('--resume') + 1] == 'gone':
    sys.stderr.write('no such session\n'); sys.exit(1)
out = lambda o: (sys.stdout.write(json.dumps(o) + '\n'), sys.stdout.flush())
out({'type': 'thought', 'data': 'thinking'})
out({'type': 'text', 'data': 'resumed' if '--resume' in a else 'fresh'})
out({'type': 'tool_call', 'toolName': 'write', 'rawInput': {'file_path': a[a.index('--cwd') + 1] + '/made.txt'}})
open(a[a.index('--cwd') + 1] + '/made.txt', 'w').write('one\ntwo\n')
out({'type': 'end', 'sessionId': 'sess-1', 'usage': {'input_tokens': 100, 'output_tokens': 20}})
'''


class Argv(unittest.TestCase):
    def test_grok(self):
        a = C.argv_for('grok', '/r', 'do it', model='grok-4.7', effort='high')
        self.assertEqual(a[:3], ['grok', '-p', 'do it'])
        for flag, value in (('--cwd', '/r'), ('--sandbox', 'workspace'), ('--permission-mode', 'bypassPermissions'),
                            ('-m', 'grok-4.7'), ('--effort', 'high'), ('--output-format', 'streaming-json')):
            self.assertEqual(a[a.index(flag) + 1], value)
        denied = [a[i + 1] for i, x in enumerate(a) if x == '--deny']
        self.assertIn('Read(**/.env*)', denied)
        self.assertIn('Bash(git commit*)', denied)
        self.assertIn('Bash(git push*)', denied)
        self.assertNotIn('--resume', a)
        r = C.argv_for('grok', '/r', 'more', conv='sess-1', read_only=True)
        self.assertEqual(r[-2:], ['--resume', 'sess-1'])
        self.assertEqual(r[r.index('--permission-mode') + 1], 'plan')
        self.assertIn('Read(**/.env*)', r)

    def test_codex(self):
        a = C.argv_for('codex', '/r', 'do it', model='gpt-6.2-sol', effort='high')
        self.assertEqual(a[:2], ['codex', 'exec'])
        self.assertIn('sandbox_mode="workspace-write"', a)
        self.assertIn('model_reasoning_effort="high"', a)
        self.assertEqual(a[a.index('-m') + 1], 'gpt-6.2-sol')
        self.assertTrue(a[-1].endswith('\n\ndo it'))
        self.assertIn('Never read .env files', a[-1])
        r = C.argv_for('codex', '/r', 'more', conv='th-1', read_only=True)
        self.assertEqual(r[:4], ['codex', 'exec', 'resume', 'th-1'])
        self.assertIn('sandbox_mode="read-only"', r)

    def test_gemini(self):
        a = C.argv_for('gemini', '/r', 'do it', effort='low')
        self.assertEqual(a[:2], ['agy', '-p'])
        self.assertIn('--sandbox', a)
        self.assertEqual(a[a.index('--effort') + 1], 'low')
        self.assertNotIn('--conversation', a)
        r = C.argv_for('gemini', '/r', 'more', conv='c-1', read_only=True)
        self.assertEqual(r[-2:], ['--conversation', 'c-1'])
        self.assertEqual(r[r.index('--mode') + 1], 'plan')


class Events(unittest.TestCase):
    def test_grok(self):
        self.assertEqual(C.events('grok', {'type': 'text', 'data': 'hi'}), [{'kind': 'text', 'body': 'hi'}])
        self.assertEqual(C.events('grok', {'type': 'tool_call', 'toolName': 'run_terminal_command',
                                           'rawInput': {'command': 'npm   test'}}),
                         [{'kind': 'tool', 'body': '$ npm test'}])
        self.assertEqual(C.events('grok', {'type': 'end', 'usage': {'input_tokens': 5, 'output_tokens': 2}}),
                         [{'kind': 'usage', 'tokens': 7}])
        self.assertEqual(C.events('grok', {'type': 'tool_call_update'}), [])

    def test_codex_and_gemini(self):
        self.assertEqual(C.events('codex', {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'ok'}}),
                         [{'kind': 'text', 'body': '\nok'}])
        self.assertEqual(C.events('gemini', {'event': 'step_update',
                                             'step_update': {'step_type': 'agent_response', 'text_delta': 'ok'}}),
                         [{'kind': 'text', 'body': 'ok'}])
        self.assertEqual(C.events('codex', {'type': 'turn.failed', 'error': {'message': 'usage limit'}}),
                         [{'kind': 'error', 'body': 'usage limit'}])
        self.assertEqual(C.events('gemini', {'event': 'step_update', 'step_update': 'not a dict'}), [])

    def test_conversation_ids(self):
        self.assertEqual(C.conversation_of('grok', {'type': 'end', 'sessionId': 's'}), 's')
        self.assertEqual(C.conversation_of('codex', {'type': 'thread.started', 'thread_id': 't'}), 't')
        self.assertEqual(C.conversation_of('gemini', {'event': 'init', 'conversation_id': 'c'}), 'c')
        self.assertIsNone(C.conversation_of('grok', {'type': 'text', 'data': 'x'}))


class Changed(unittest.TestCase):
    def test_changed(self):
        before = {'a.ts': (1, 0), 'same.ts': (4, 4)}
        after = {'a.ts': (4, 1), 'same.ts': (4, 4), 'new.txt': (2, 0)}
        self.assertEqual(C.changed(before, after), [{'path': 'a.ts', 'added': 3, 'removed': 1},
                                                    {'path': 'new.txt', 'added': 2, 'removed': 0}])


class Lock(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.was, C.CHATS = C.CHATS, os.path.join(self.tmp, 'chats')

    def tearDown(self):
        C.CHATS = self.was

    def test_free_then_held(self):
        ok, path = C.lock(self.tmp, 'grok', SID)
        self.assertTrue(ok)
        ok2, who = C.lock(self.tmp, 'codex', SID)
        self.assertFalse(ok2)
        self.assertEqual(who, 'Grok is already working here')
        os.remove(path)
        self.assertTrue(C.lock(self.tmp, 'codex', SID)[0])

    def test_dead_holder_is_replaced(self):
        ok, path = C.lock(self.tmp, 'grok', SID)
        dead = subprocess.Popen([sys.executable, '-c', 'pass'])
        dead.wait()
        json.dump({'pid': dead.pid, 'agent': 'grok', 'chat': SID}, open(path, 'w'))
        self.assertTrue(C.lock(self.tmp, 'gemini', SID)[0])

    def test_held_while_the_cli_outlives_its_runner(self):
        ok, path = C.lock(self.tmp, 'grok', SID)
        dead = subprocess.Popen([sys.executable, '-c', 'pass'])
        dead.wait()
        cli = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])
        try:
            json.dump({'pid': dead.pid, 'child': cli.pid, 'child_start': C.W.started_at(cli.pid), 'agent': 'grok'},
                      open(path, 'w'))
            self.assertEqual(C.lock(self.tmp, 'codex', SID), (False, 'Grok is already working here'))
            # The same pid with another start time is some later process, not the CLI.
            json.dump({'pid': dead.pid, 'child': cli.pid, 'child_start': 'Mon Jan  1 00:00:00 2001'}, open(path, 'w'))
            self.assertTrue(C.lock(self.tmp, 'codex', SID)[0])
        finally:
            cli.kill()
            cli.wait()


class Run(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.repo = os.path.realpath(tempfile.mkdtemp())
        self.bin = tempfile.mkdtemp()
        fake = os.path.join(self.bin, 'grok')
        open(fake, 'w').write(FAKE_GROK)
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        self.msg = os.path.join(self.home, 'm.md')
        open(self.msg, 'w').write('do it')
        self.env = {**os.environ, 'HOME': self.home, 'PATH': self.bin + os.pathsep + os.environ['PATH']}

    def go(self, *args, env=None):
        r = subprocess.run([sys.executable, CHAT_PY, *args], capture_output=True, text=True, env=env or self.env)
        return r.returncode, [json.loads(l) for l in r.stdout.splitlines() if l.strip()]

    def state(self):
        return self.go('state', 'grok', '--chat', SID)[1][0]

    def test_first_turn_then_resume(self):
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID, '--seen', 'u1', '--effort', 'high')
        self.assertEqual(code, 0)
        self.assertEqual(ev[0], {'kind': 'start', 'label': 'Grok', 'model': 'grok-4.7', 'effort': 'high', 'resumed': False})
        self.assertEqual([e['kind'] for e in ev], ['start', 'thought', 'text', 'tool', 'done'])
        self.assertEqual(ev[2]['body'], 'fresh')
        self.assertEqual(ev[3]['body'], 'write made.txt')
        self.assertEqual(ev[-1]['code'], 0)
        self.assertEqual(ev[-1]['tokens'], 120)
        self.assertEqual(self.state(), {'model': 'grok-4.7', 'effort': 'high', 'conversation': 'sess-1', 'seen': 'u1'})
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID, '--seen', 'u2')
        self.assertTrue(ev[0]['resumed'])
        self.assertEqual(ev[0]['effort'], 'high')
        self.assertEqual(ev[2]['body'], 'resumed')
        self.assertEqual(self.state()['seen'], 'u2')

    def test_lost_conversation_restarts(self):
        d = os.path.join(self.home, '.local', 'state', 'grok-tasks', 'chats', SID)
        os.makedirs(d)
        json.dump({'conversation': 'gone', 'seen': 'u1', 'model': 'grok-4.7', 'effort': ''}, open(os.path.join(d, 'grok.json'), 'w'))
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID, '--seen', 'u2')
        self.assertEqual(code, 3)
        self.assertEqual(ev[-1], {'kind': 'lost'})
        self.assertEqual(self.state(), {'model': 'grok-4.7', 'effort': ''})
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID, '--seen', 'u2')
        self.assertEqual((code, ev[0]['resumed'], ev[2]['body']), (0, False, 'fresh'))

    def test_refusals(self):
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID, '--effort', 'max')
        self.assertEqual((code, ev[0]['kind']), (2, 'error'))
        self.assertIn('low, medium, high, xhigh', ev[0]['body'])
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID,
                           env={**self.env, 'PATH': '/usr/bin:/bin'})
        self.assertEqual(code, 2)
        self.assertIn('`grok` CLI on PATH', ev[0]['body'])
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', 'x')
        self.assertEqual(code, 2)

    def test_git_repo_reports_files(self):
        git = lambda *a: subprocess.run(['git', '-C', self.repo, *a], capture_output=True, check=True)
        git('init', '-q')
        open(os.path.join(self.repo, 'a.txt'), 'w').write('hi\n')
        git('add', '.')
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
        code, ev = self.go('run', 'grok', self.repo, self.msg, '--chat', SID)
        self.assertEqual(ev[-1]['files'], [{'path': 'made.txt', 'added': 2, 'removed': 0}])


if __name__ == '__main__':
    unittest.main()
