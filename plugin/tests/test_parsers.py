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
