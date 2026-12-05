"""The task runner and the MCP server against a real git checkout, with a fake `grok` on PATH and HOME in a temp
folder. Run: python3 -m unittest discover plugin/tests"""
import json, os, stat, subprocess, sys, tempfile, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
TASK = os.path.join(HERE, '..', 'bin', 'agent-task.sh')
MCP = os.path.join(HERE, '..', 'server', 'agent_mcp.py')
# A fake grok: changes a tracked file, stages a second, adds a new one, then (asked to hang) starts a child and waits.
FAKE_GROK = r'''#!/usr/bin/env python3
import json, os, subprocess, sys, time
a = sys.argv[1:]
wt = a[a.index('--cwd') + 1]
open(wt + '/tracked.txt', 'a').write('changed\n')
open(wt + '/staged.txt', 'w').write('staged\n')
subprocess.run(['git', '-C', wt, 'add', 'staged.txt'])
open(wt + '/new file.txt', 'w').write('brand new\n')
print(json.dumps({'type': 'text', 'data': 'done'}), flush=True)
if 'hang' in a[a.index('-p') + 1]:
    child = subprocess.Popen(['sleep', '300'])
    open(os.environ['HOME'] + '/child.pid', 'w').write(str(child.pid))
    time.sleep(300)
'''


def write(path, text):
    with open(path, 'w') as f:
        f.write(text)


def read(path):
    with open(path) as f:
        return f.read()


def gone(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    # A killed child nobody waits for stays as a zombie until its parent goes.
    return 'Z' in subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True).stdout


class Task(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        bin_ = os.path.join(self.home, 'bin')
        os.makedirs(bin_)
        fake = os.path.join(bin_, 'grok')
        write(fake, FAKE_GROK)
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IXUSR)
        self.env = {**os.environ, 'HOME': self.home, 'PATH': bin_ + os.pathsep + os.environ['PATH'],
                    'GROK_HOME': os.path.join(self.home, '.grok'), 'GIT_CONFIG_GLOBAL': os.devnull}
        os.makedirs(self.env['GROK_HOME'])
        git = lambda cwd, *args: subprocess.run(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', *args],
                                                check=True, capture_output=True, env=self.env)
        origin = os.path.join(self.home, 'origin.git')
        subprocess.run(['git', 'init', '-q', '--bare', '-b', 'main', origin], check=True, env=self.env)
        self.repo = os.path.join(self.home, 'repo')
        subprocess.run(['git', 'clone', '-q', origin, self.repo], check=True, capture_output=True, env=self.env)
        write(os.path.join(self.repo, 'tracked.txt'), 'first\n')
        git(self.repo, 'add', '.')
        git(self.repo, 'commit', '-q', '-m', 'first')
        git(self.repo, 'push', '-q', 'origin', 'HEAD:main')
        self.brief = os.path.join(self.home, 'brief.md')
        self.state = os.path.join(self.home, '.local', 'state', 'grok-tasks')

    def start(self, name, brief, **env):
        write(self.brief, brief)
        return subprocess.Popen(['sh', TASK, 'grok', self.repo, name, self.brief], env={**self.env, **env},
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)

    def call(self, tool, **args):
        req = [{'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': tool, 'arguments': args}}]
        r = subprocess.run([sys.executable, MCP], input=''.join(json.dumps(x) + '\n' for x in req), text=True,
                           capture_output=True, env=self.env)
        return json.loads(r.stdout)['result']

    def test_run_leaves_a_whole_diff_and_a_clean_checkout(self):
        self.assertEqual(self.start('whole', 'do it').wait(timeout=60), 0)
        d = os.path.join(self.state, 'whole')
        self.assertEqual(read(os.path.join(d, 'exit')).strip(), '0')
        # The pid is recorded with its start time, and the runner's own diffstat counts the staged file.
        self.assertRegex(read(os.path.join(d, 'pidstart')), r'\d{4}')
        self.assertRegex(read(os.path.join(d, 'diffstat')), r'(?m)^ staged\.txt +\| 1 \+$')
        # The worktree stays out of the checkout's own status.
        status = subprocess.run(['git', '-C', self.repo, 'status', '--short'], capture_output=True, text=True, env=self.env)
        self.assertEqual(status.stdout, '')
        diff = self.call('agent_diff', name='whole')['content'][0]['text']
        for part in ('+changed', '+staged', '+brand new', 'new file.txt'):
            self.assertIn(part, diff)
        # A folder in the state root that is not a task is not one to the tools either.
        os.makedirs(os.path.join(self.state, 'chats', 'locks'))
        self.assertTrue(self.call('agent_status', name='chats').get('isError'))
        listed = self.call('agent_list')['content'][0]['text']
        self.assertIn('whole', listed)
        self.assertNotIn('chats', listed)

    def test_watchdog_ends_the_agent_and_its_children(self):
        p = self.start('hung', 'hang', GROK_IDLE_LIMIT='1')
        p.wait(timeout=90)
        # The agent ended on the watchdog's signal, and the run was recorded as it is for any other exit.
        self.assertEqual(read(os.path.join(self.state, 'hung', 'exit')).strip(), '143')
        child = int(read(os.path.join(self.home, 'child.pid')))
        deadline = time.time() + 5
        while not gone(child) and time.time() < deadline:
            time.sleep(0.2)
        self.assertTrue(gone(child), 'the agent\'s child outlived the watchdog')
        self.assertIn('watchdog', read(os.path.join(self.state, 'hung', 'stderr.log')))


if __name__ == '__main__':
    unittest.main()
