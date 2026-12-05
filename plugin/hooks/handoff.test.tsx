import { expect, test } from 'claude-code/testing'

const TOOL = 'mcp__plugin_weird-code_agents__agent_start'
const call = (tool: string, input: unknown) =>
  ({
    plugin: 'weird-code',
    component: 'ToolUse',
    props: { tool_use_id: 'toolu_1', tool, input, isRunning: false, isErrored: false, isInterrupted: false },
  }) as const

const TASK = {
  name: 'fix-overflow', agent: 'codex', label: 'Codex', model: '', branch: 'codex/fix-overflow', state: 'running',
  running: true, tokens: 0, events: 3, idle: 1, started: 0, elapsed: 75, activity: '$ npm test', last: '', files: 0,
  added: 0, removed: 0, hit_limit: false, exit_code: null, ended: 0, why: '', claimed: false, limited: false, pr: {},
  repo: '/r', dismissed: false, owner: '', worktree: '/r/.worktrees/codex-fix-overflow',
}

test('an agent_start call gets a hand-off card that follows the task, on every surface', async ($, on) => {
  // Seeds the board; every other value is the kit's own.
  on('state.get', (_, e, next) => (e.key === 'board' ? { value: { value: [TASK], version: 1 } } : next(e)))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const input = { name: 'fix-overflow', title: 'Fix the overflow', agent: 'codex', repo: '/r', brief: 'b' }
    const ui = await $.ui.mount({ ...call(TOOL, input), surface })
    expect((await ui.find({ type: 'Text', text: /Fix the overflow/ }))?.text).toBe('Fix the overflow')
    expect((await ui.find({ type: 'Text', text: /Running/ }))?.text).toMatch(/Running$/)
    expect((await ui.find({ type: 'Button', key: 'handoff-go-fix-overflow' }))?.text).toBe('1m 15s  ›')
    expect(await ui.find({ type: 'Button', key: 'handoff-fix-overflow' })).toBeTruthy()
    await ui.unmount()
  }
})

test('a hand-off whose task is not on the board yet says it is starting, titled by its name', async $ => {
  const ui = await $.ui.mount({ ...call(TOOL, { name: 'new-task', agent: 'gemini' }), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /new-task/ }))?.text).toBe('new-task')
  expect((await ui.find({ type: 'Text', text: /Starting/ }))?.text).toBe('Starting')
  await ui.unmount()
})

test('other tool calls and failed hand-offs keep the engine row alone', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  for (const props of [call('Bash', { command: 'ls' }), { ...call(TOOL, { name: 'x' }), props: { ...call(TOOL, { name: 'x' }).props, isErrored: true } }]) {
    const ui = await $.ui.mount({ ...props, surface: 'desktop' })
    expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    expect(await ui.find({ type: 'Button', key: 'handoff-x' })).toBeFalsy()
    await ui.unmount()
  }
})

test('the hand-off row shows the agent logo where the surface draws SVG', async ($, on) => {
  const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>OpenAI</title><path d="M0 0h24v24H0z"/></svg>'
  on('state.get', (_, e, next) =>
    e.key === 'board'
      ? { value: { value: [TASK], version: 1 } }
      : e.key === 'logos'
        ? { value: { value: { codex: LOGO }, version: 1 } }
        : next(e),
  )
  const ui = await $.ui.mount({ ...call(TOOL, { name: 'fix-overflow', agent: 'codex' }), surface: 'desktop' })
  const logo = await ui.find({ type: 'Svg', alt: 'Codex' })
  expect(logo).toBeTruthy()
  await ui.unmount()
})
