"""hooks/logos.ts carries the text of assets/*.svg; this keeps the two in step. Run: python3 -m unittest discover plugin/tests"""
import json, os, re, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = {'grok': 'grok', 'codex': 'openai', 'gemini': 'gemini'}


class Logos(unittest.TestCase):
    def test_module_matches_assets(self):
        src = open(os.path.join(HERE, '..', 'hooks', 'logos.ts')).read()
        for agent, f in FILES.items():
            m = re.search(rf'^  {agent}: (".*"),$', src, re.M)
            self.assertIsNotNone(m, f'no {agent} logo in logos.ts')
            svg = open(os.path.join(HERE, '..', 'assets', f + '.svg')).read().strip()
            self.assertEqual(json.loads(m.group(1)), svg, f'logos.ts {agent} differs from assets/{f}.svg')


if __name__ == '__main__':
    unittest.main()
