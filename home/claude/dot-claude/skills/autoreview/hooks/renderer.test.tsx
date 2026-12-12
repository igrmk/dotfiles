import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'

import { keepPanesUp } from './register'

// The band above the prompt as the terminal draws it in the fullscreen renderer or the classic one,
// which tells the plugin the renderer, or as another surface draws it
async function drawBand(
  [$]: Parameters<TestBody>,
  isFullscreen: boolean,
  surface: 'terminal' | 'mobile' = 'terminal',
): Promise<void> {
  const band = await $.ui.mount({
    plugin: 'autoreview', surface, component: 'AbovePrompt',
    props: {
      hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 200,
      scroll: { offset: 0, bodyRows: 10 }, view: {},
    },
    viewport: { columns: 200, rows: 50, isFullscreen },
  })
  await band.unmount()
}

type Engine = Parameters<TestBody>[0]

// A launch of reviewer A, whose first task lacks what its worktree needs,
// so that one the renderer lets through stops there
const launch = { prompt: 'Snapshot', description: 'rw-a', subagentType: 'autoreview:reviewer' } as Parameters<
  Engine['agent']['spawn']
>[0]
const FULLSCREEN_ONLY = /work only in Claude Code's fullscreen renderer/

test('outside the fullscreen renderer, every launch of the first refused one\'s turn is refused, and no later one', async (...args) => {
  const [$, on] = args
  on('agent.list', () => ({ value: [] }))
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  await $.turn.start({ text: 'add', turnId: 't1' })
  await drawBand(args, false)
  expect((await $.agent.spawn(launch)).deny).toMatch(FULLSCREEN_ONLY)
  expect((await $.agent.spawn({ ...launch, description: 'rw-b' })).deny).toMatch(FULLSCREEN_ONLY)
  await $.turn.start({ text: 'stay', turnId: 't2' })
  expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
})

test('outside the fullscreen renderer, a launch once the user answers a question in the refused turn is not refused for it', async (...args) => {
  const [$, on] = args
  // A clock, without which the subagent's question tests nothing,
  // as the plugin's tool.call hook that notes an agent's tools then fails in noteActive for it,
  // and the engine skips the AskUserQuestion hook
  mock.clock(on, { now: 540 * 60000 })
  on('agent.list', () => ({ value: [] }))
  on('turn.start', (_, e) => ({ turnId: (e as { turnId: string }).turnId }))
  on('session.state', ($, e) => ({ status: e.status }))
  // The user dismisses q0, a hook refuses q3, and the user answers any other
  on('tool.call', (_, e) =>
    e.tool_use_id === 'q0'
      ? { result: 'dismissed', isError: true }
      : e.tool_use_id === 'q3'
        ? { deny: 'refused' }
        : { result: 'answered' },
  )
  await $.turn.start({ text: 'add', turnId: 't1' })
  await drawBand(args, false)
  // A question answered before the first refusal, as one on the review's target, lifts nothing
  await $.tool.call({ tool: 'AskUserQuestion', input: { questions: [] }, tool_use_id: 'qt' } as never)
  expect((await $.agent.spawn(launch)).deny).toMatch(FULLSCREEN_ONLY)
  // A wait in the turn answers nothing about the renderer, an MCP server's input request included
  for (const waitingFor of ['permission prompt', 'sandbox request', 'dialog open', 'input needed'] as const) {
    await $.session.state({ status: 'waiting', waitingFor })
    await $.session.state({ status: 'busy' })
    expect((await $.agent.spawn(launch)).deny).toMatch(FULLSCREEN_ONLY)
  }
  // A question the user dismisses, one a hook refuses, or a subagent's, as a fork's,
  // answers nothing about the renderer either
  for (const call of [{ tool_use_id: 'q0' }, { tool_use_id: 'q3' }, { tool_use_id: 'q4', agentId: 'sub1' }]) {
    await $.tool.call({ tool: 'AskUserQuestion', input: { questions: [] }, ...call } as never)
    expect((await $.agent.spawn(launch)).deny).toMatch(FULLSCREEN_ONLY)
  }
  // The user answers the question whether to switch first, and picks staying
  await $.tool.call({ tool: 'AskUserQuestion', input: { questions: [] }, tool_use_id: 'q1' } as never)
  expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
  await $.turn.start({ text: 'go on', turnId: 't2' })
  expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
})

test('a launch before any drawing tells the renderer is not refused for it', async ($, on) => {
  on('agent.list', () => ({ value: [] }))
  expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
})

test('another surface\'s band leaves the renderer as the terminal told it', async (...args) => {
  const [$, on] = args
  on('agent.list', () => ({ value: [] }))
  await drawBand(args, true)
  await drawBand(args, false, 'mobile')
  expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
})

// A pane command from another surface, which tells a renderer other than the terminal's drawing
for (const isFullscreen of [false, true]) {
  test(`a pane command that tells the ${isFullscreen ? 'fullscreen' : 'classic'} renderer goes by the terminal's ${isFullscreen ? 'classic' : 'fullscreen'} one, and leaves it`, async (...args) => {
    const [$, on] = args
    const opened: string[] = []
    on('ui.open', (_, e) => {
      opened.push((e as { id: string }).id)
      return { value: { isPlaced: true } }
    })
    on('agent.list', () => ({ value: [] }))
    on('ui.panes', () => ({ value: [] }))
    await drawBand(args, !isFullscreen)
    const run = { command: 'autoreview-findings', presentation: { isFullscreen, columns: 80 } }
    const { text } = await $.command.run(run as Parameters<Engine['command']['run']>[0])
    if (isFullscreen) expect(text).toMatch(FULLSCREEN_ONLY)
    else expect(text).not.toMatch(FULLSCREEN_ONLY)
    expect(opened.length > 0).toBe(!isFullscreen)
    expect((await $.agent.spawn(launch)).deny).toMatch(isFullscreen ? FULLSCREEN_ONLY : /first task lacks/)
  })
}

test('in the fullscreen renderer, the first launch is not refused for it', async (...args) => {
  const [$, on] = args
  on('agent.list', () => ({ value: [] }))
  await drawBand(args, true)
  expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
})

// A launch beside an agent at work, which Claude Code's /tui counts as running
for (const status of ['running', 'pending', 'waiting']) {
  test(`a launch beside a ${status} agent is not refused for the renderer, nor uses up the refusal`, async (...args) => {
    const [$, on] = args
    let agents = [{ id: 'a1', status } as AgentInfo]
    on('agent.list', () => ({ value: agents }))
    await drawBand(args, false)
    expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
    agents = []
    expect((await $.agent.spawn(launch)).deny).toMatch(FULLSCREEN_ONLY)
  })
}

// The panes a pane command opens, and what it answers,
// in the fullscreen renderer or the classic one
for (const isFullscreen of [false, true]) {
  test(`in the ${isFullscreen ? 'fullscreen' : 'classic'} renderer, the pane commands ${isFullscreen ? 'open the panes' : 'say they work only in fullscreen'}`, async (...args) => {
    const [$, on] = args
    const opened: string[] = []
    on('ui.open', (_, e) => {
      opened.push((e as { id: string }).id)
      return { value: { isPlaced: true } }
    })
    on('ui.panes', () => ({ value: [] }))
    await drawBand(args, isFullscreen)
    for (const command of ['autoreview-cockpit', 'autoreview-findings']) {
      const { text } = await $.command.run({ command } as Parameters<Engine['command']['run']>[0])
      if (isFullscreen) expect(text).not.toMatch(FULLSCREEN_ONLY)
      else expect(text).toMatch(FULLSCREEN_ONLY)
    }
    expect(opened.length > 0).toBe(isFullscreen)
  })
}

// A pane command that tells its renderer, as Claude Code's do, before any drawing told one
for (const isFullscreen of [false, true]) {
  test(`a pane command that tells the ${isFullscreen ? 'fullscreen' : 'classic'} renderer before any drawing goes by it`, async (...args) => {
    const [$, on] = args
    const opened: string[] = []
    on('ui.open', (_, e) => {
      opened.push((e as { id: string }).id)
      return { value: { isPlaced: true } }
    })
    on('ui.panes', () => ({ value: [] }))
    on('agent.list', () => ({ value: [] }))
    const run = { command: 'autoreview-cockpit', presentation: { isFullscreen, columns: 200 } }
    const { text } = await $.command.run(run as Parameters<Engine['command']['run']>[0])
    if (isFullscreen) expect(text).not.toMatch(FULLSCREEN_ONLY)
    else expect(text).toMatch(FULLSCREEN_ONLY)
    expect(opened.length > 0).toBe(isFullscreen)
    // What the command tells leaves the renderer untold for a launch
    expect((await $.agent.spawn(launch)).deny).toMatch(/first task lacks/)
  })
}

// The panes the plugin opens once the terminal's band tells the fullscreen renderer,
// with a review known or none
for (const isKnown of [true, false]) {
  test(`the terminal's band telling the fullscreen renderer ${isKnown ? 'opens the panes of a known review' : 'opens no pane with no review known'}`, async (...args) => {
    const [$, on] = args
    const opened: string[] = []
    on('ui.open', (_, e) => {
      opened.push((e as { id: string }).id)
      return { value: { isPlaced: true } }
    })
    on('ui.panes', () => ({ value: [] }))
    on('state.get', (_, e, next) => {
      if (isKnown && JSON.stringify(e).includes('"review"')) {
        return { value: { value: { shape: 'review-1', value: '/repo/.claude/reviews/x.review' }, version: 1 } }
      }
      return next(e)
    })
    await drawBand(args, true)
    expect(opened).toEqual(isKnown ? ['autoreview', 'autoreview-findings'] : [])
  })
}

// The panes the plugin opens by itself in the fullscreen renderer, the classic one,
// or one no drawing told yet, over panes and a state of the test's own, with none open
for (const isFullscreen of [false, true, undefined]) {
  test(`the plugin opens the panes by itself ${isFullscreen === true ? 'in the fullscreen renderer' : isFullscreen === false ? 'not in the classic renderer' : 'not before a drawing tells the renderer'}`, async () => {
    const opened: string[] = []
    const $ = {
      ui: {
        panes: async () => [],
        open: async ({ id }: { id: string }) => {
          opened.push(id)
          return { isPlaced: true }
        },
      },
      state: { get: async () => ({ value: undefined, version: 0 }) },
    } as unknown as Parameters<typeof keepPanesUp>[0]
    await keepPanesUp($, isFullscreen)
    expect(opened).toEqual(isFullscreen === true ? ['autoreview', 'autoreview-findings'] : [])
  })
}
