"""Codex and Antigravity event streams read into board fields. Run: python3 -m unittest discover plugin/tests
The streams follow the shapes in each CLI's headless docs (codex exec --json; agy -p --output-format stream-json)."""
import importlib.util, json, os, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location('agent_watch', os.path.join(HERE, '..', 'bin', 'agent-watch.py'))
W = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(W)

CODEX = [
    {'type': 'thread.started', 'thread_id': '0199a213'},
    {'type': 'turn.started'},
    {'type': 'item.completed', 'item': {'id': 'item_0', 'type': 'reasoning', 'text': 'Looking at the repo'}},
    {'type': 'item.started', 'item': {'id': 'item_1', 'type': 'command_execution', 'command': 'bash -lc ls',
                                      'status': 'in_progress'}},
    {'type': 'item.completed', 'item': {'id': 'item_2', 'type': 'file_change',
                                        'changes': [{'path': '/r/.worktrees/codex-t/src/a.ts', 'kind': 'update'}]}},
    {'type': 'item.completed', 'item': {'id': 'item_3', 'type': 'agent_message',
                                        'text': 'Fixed the overflow. Checks: npm test passed.'}},
    {'type': 'turn.completed', 'usage': {'input_tokens': 24763, 'cached_input_tokens': 24448, 'output_tokens': 122}},
]
AGY = [
    {'event': 'init', 'init': {'cwd': '/r/.worktrees/gemini-t', 'tools': ['run_command']}},
    {'event': 'step_update', 'step_update': {'step_index': 1, 'state': 'DONE', 'step_type': 'tool',
                                             'tool_name': 'run_command',
                                             'tool_info': {'name': 'run_command',
                                                           'parameters': {'CommandLine': 'npm   test'}}}},
    {'event': 'step_update', 'step_update': {'step_index': 2, 'state': 'ACTIVE', 'step_type': 'agent_response',
                                             'text_delta': 'All tests '}},
    {'event': 'step_update', 'step_update': {'step_index': 2, 'state': 'DONE', 'step_type': 'agent_response',
                                             'text_delta': 'pass.'}},
    {'event': 'result', 'result': {'status': 'SUCCESS', 'response': 'All tests pass.', 'num_turns': 2,
                                   'usage': {'input_tokens': 1000, 'output_tokens': 50, 'total_tokens': 1050}}},
]


def stream(events):
    f = tempfile.NamedTemporaryFile('w', suffix='.ndjson', delete=False)
    f.write(''.join(json.dumps(e) + '\n' for e in events) + 'not json\n')
    f.close()
    return f.name


class Tasks(unittest.TestCase):
    def setUp(self):
        self.was, W.ROOT = W.ROOT, tempfile.mkdtemp()

    def tearDown(self):
        W.ROOT = self.was

    def folder(self, name, files=()):
        d = os.path.join(W.ROOT, name)
        os.makedirs(d)
        for f, text in files:
            open(os.path.join(d, f), 'w').write(text)
        return d

    def test_only_task_folders_are_tasks(self):
        self.folder('real', [('meta', 'agent=grok\n')])
        self.folder('starting', [('brief.in.md', 'do it')])
        self.folder('chats')
        os.makedirs(os.path.join(W.ROOT, 'chats', 'locks'))
        open(os.path.join(W.ROOT, '.DS_Store'), 'w').close()
        self.assertEqual(sorted(W.names()), ['real', 'starting'])
        self.assertIn('not a name a task can take', W.check_start('chats', 'grok', '/nowhere'))

    def test_a_reused_pid_is_not_the_run(self):
        me = str(os.getpid())
        d = self.folder('t', [('meta', 'agent=grok\n'), ('pid', me)])
        self.assertTrue(W.alive(d))  # tasks from before start times were recorded
        open(os.path.join(d, 'pidstart'), 'w').write(W.started_at(me) + '\n')
        self.assertTrue(W.alive(d))
        open(os.path.join(d, 'pidstart'), 'w').write('Mon Jan  1 00:00:00 2001\n')
        self.assertFalse(W.alive(d))
        self.assertEqual(W.started_at(2 ** 22 + 12345), '')

    def test_limited_needs_more_than_digits(self):
        for said in ('error: rate limit reached', 'http 429', 'status: 402', 'usage limit hit', 'quota exceeded'):
            self.assertTrue(W.LIMITED.search(said), said)
        for said in ('src/a.rs:429: unused variable', 'wrote 402 lines', 'pid 14290'):
            self.assertFalse(W.LIMITED.search(said), said)

    def test_doctor_names_what_is_missing(self):
        was = os.environ['PATH']
        os.environ['PATH'] = tempfile.mkdtemp()
        try:
            out = W.doctor()
        finally:
            os.environ['PATH'] = was
        for line in ('git: not installed', 'Grok: not installed', '`codex login`', 'No agent is ready yet'):
            self.assertIn(line, out)


class Parsers(unittest.TestCase):
    def test_codex(self):
        events, tokens, activity, last, error = W.scan_generic('codex', stream(CODEX), '/r/.worktrees/codex-t')
        self.assertEqual((events, tokens), (8, 24885))
        self.assertEqual(activity, 'edit src/a.ts')
        self.assertEqual(last, 'Fixed the overflow. Checks: npm test passed.')
        self.assertEqual(error, '')

    def test_gemini(self):
        events, tokens, activity, last, error = W.scan_generic('gemini', stream(AGY), '/r/.worktrees/gemini-t')
        self.assertEqual(tokens, 1050)
        self.assertEqual(activity, '$ npm test')
        self.assertEqual(last, 'All tests pass.')
        self.assertEqual(error, '')

    def test_errors(self):
        codex = stream([{'type': 'turn.failed', 'error': {'message': 'You have hit your usage limit'}}])
        agy = stream([{'event': 'result', 'result': {'status': 'ERROR', 'error': 'quota exhausted', 'usage': {}}}])
        self.assertEqual(W.scan_generic('codex', codex)[4], 'You have hit your usage limit')
        self.assertEqual(W.scan_generic('gemini', agy)[4], 'ERROR: quota exhausted')

    def test_old_tasks_are_grok(self):
        d = tempfile.mkdtemp()
        with open(os.path.join(d, 'meta'), 'w') as f:
            f.write('repo=/r\nworktree=/r/.worktrees/grok-x\n')
        self.assertEqual(W.agent_of(d), 'grok')
        self.assertEqual(W.branch_of(d, 'x'), 'grok/x')


if __name__ == '__main__':
    unittest.main()
