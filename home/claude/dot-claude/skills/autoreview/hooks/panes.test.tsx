import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'

const COCKPIT = 'autoreview'
const FINDINGS = 'autoreview-findings'

// The engine's panes: a pane that a command opens is placed at once,
// while an open this plugin makes by itself places none, here, as for a terminal too narrow,
// and `$.ui.panes()` lists the open panes in open order, placed ones first, as its docs give them,
// and tabs follow the order panes are placed in, as this plugin takes the engine to do.
// Returns the order of the tabs, every close, and, to set,
// whether an open is a command's and whether the user closed the Cockpit by hand.
// The review the plugin recalls is the one given, else none,
// and the order it found the panes placed in, the one given, as one kept through a reload.
function panesOf(on: On, opened: string[], placed: string[], review = '', placedOrder?: string[]) {
  const closes: string[] = []
  const engine = { isAsked: true, isCockpitClosed: false }
  on('ui.open', ($, e) => {
    const { id } = e as { id: string }
    if (!opened.includes(id)) opened.push(id)
    if (engine.isAsked && !placed.includes(id)) placed.push(id)
    return placed.includes(id)
      ? { value: { isPlaced: true as const } }
      : { value: { isPlaced: false as const, reason: 'the terminal is too narrow' } }
  })
  on('ui.close', ($, e) => {
    const { id } = e as { id: string }
    closes.push(id)
    opened.splice(opened.indexOf(id), 1)
    if (placed.includes(id)) placed.splice(placed.indexOf(id), 1)
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...opened.filter(id => placed.includes(id)), ...opened.filter(id => !placed.includes(id))].map(id => ({
      id, title: id, isShown: id === placed.at(-1), isFocused: false, isPlaced: placed.includes(id),
    })),
  }))
  let isOrderKept = placedOrder !== undefined
  on('state.get', ($, e, next) => {
    const key = JSON.stringify(e)
    if (key.includes('"closed"') && engine.isCockpitClosed) {
      return { value: { value: { shape: 'closed-1', value: true }, version: 1 } }
    }
    if (key.includes('"review"') && review !== '') {
      return { value: { value: { shape: 'review-1', value: review }, version: 1 } }
    }
    if (key.includes('"placedOrder"') && isOrderKept) {
      return { value: { value: { shape: 'placed-order-1', value: placedOrder }, version: 1 } }
    }
    return next(e)
  })
  on('state.set', ($, e, next) => {
    if (JSON.stringify(e).includes('"placedOrder"')) isOrderKept = false
    return next(e)
  })
  on('command.register', (_, e) => ({ value: { command: (e as { name: string }).name } }))
  return { tabs: placed, closes, engine }
}

const run = (command: string) => ({ command, args: '', origin: { kind: 'composer' } }) as never

// Start the session, and draw the band above the prompt as the terminal draws it
// in the fullscreen renderer, the only one the plugin opens the panes in by itself
async function start($: Parameters<TestBody>[0]): Promise<void> {
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const band = await $.ui.mount({
    plugin: 'autoreview', surface: 'terminal', component: 'AbovePrompt',
    props: {
      hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 200,
      scroll: { offset: 0, bodyRows: 10 }, view: {},
    },
    viewport: { columns: 200, rows: 50, isFullscreen: true },
  })
  await band.unmount()
}

test("the Cockpit's tab comes first once its command places it after the findings pane", async ($, on) => {
  // The Cockpit opened first but waits for a wider terminal, while the findings pane is placed
  const { tabs, closes } = panesOf(on, [COCKPIT, FINDINGS], [FINDINGS])
  await $.command.run(run('autoreview-cockpit'))
  expect(tabs).toEqual([COCKPIT, FINDINGS])
  expect(closes).toEqual([FINDINGS])
})

test('the findings pane stays open once its command places it after the Cockpit', async ($, on) => {
  // The findings pane opened first, and the Cockpit was placed by its command since
  const { tabs, closes } = panesOf(on, [FINDINGS, COCKPIT], [COCKPIT])
  await $.command.run(run('autoreview-findings'))
  expect(tabs).toEqual([COCKPIT, FINDINGS])
  expect(closes).toEqual([])
})

// The files of a review that the polls find, and the rest of an engine they run against
function reviewed(on: On) {
  const files = new Map([
    ['/repo/.claude/reviews/x.settings.json', JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] })],
    ['/repo/.claude/reviews/x.review', '# Review\n'],
  ])
  on('fs.stat', ($, e) => {
    const text = files.get(e.path)
    return text === undefined
      ? { deny: `stat ${e.path} failed: ENOENT` }
      : { value: { kind: 'file' as const, size: text.length, mtimeMs: 1, isLink: false } }
  })
  on('fs.read', ($, e) => {
    const text = files.get(e.path)
    return text === undefined ? { deny: `read ${e.path} failed: ENOENT` } : { value: text }
  })
  on('fs.write', () => ({ value: undefined }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('ui.log', () => ({ value: undefined }))
  on('env.get', () => ({ value: '/home/u' }))
  on('session.start', () => ({ cwd: '/repo' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('agent.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 's' }))
}

test("the Cockpit's tab comes first once its command finds it placed after the findings pane", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * 60000 })
  // Both opened, the Cockpit first, while the terminal is too narrow for the Cockpit alone
  const opened = [COCKPIT, FINDINGS]
  const { tabs, closes, engine } = panesOf(on, opened, [FINDINGS], '/repo/.claude/reviews/x.review')
  reviewed(on)
  engine.isAsked = false
  await start($)
  await clock.advance(60000)
  // The terminal widens, and the engine places the Cockpit after the findings pane
  tabs.push(COCKPIT)
  await clock.advance(60000)
  engine.isAsked = true
  await $.command.run(run('autoreview-cockpit'))
  expect(tabs).toEqual([COCKPIT, FINDINGS])
  expect(closes).toEqual([FINDINGS])
  // Once the findings pane comes second, the next command leaves it there
  await $.command.run(run('autoreview-findings'))
  expect(closes).toEqual([FINDINGS])
})

test("the findings pane waits while the Cockpit waits to be placed, so that the Cockpit's tab comes first", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * 60000 })
  // Both opened, the Cockpit first, while the terminal is too narrow for either
  const opened = [COCKPIT, FINDINGS]
  const { tabs, closes, engine } = panesOf(on, opened, [], '/repo/.claude/reviews/x.review')
  reviewed(on)
  engine.isAsked = false
  await start($)
  await clock.advance(60000)
  expect(opened).toEqual([COCKPIT])
  // The terminal widens past where both are placed, and the engine places the Cockpit,
  // after which the findings pane opens
  tabs.push(COCKPIT)
  await clock.advance(60000)
  expect(opened).toEqual([COCKPIT, FINDINGS])
  tabs.push(FINDINGS)
  engine.isAsked = true
  await $.command.run(run('autoreview-cockpit'))
  expect(tabs).toEqual([COCKPIT, FINDINGS])
  expect(closes).toEqual([FINDINGS])
})

test('both panes open at the first look on a wide terminal, the Cockpit first', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * 60000 })
  const opened: string[] = []
  const { tabs } = panesOf(on, opened, [], '/repo/.claude/reviews/x.review')
  reviewed(on)
  await start($)
  await clock.advance(1000)
  expect(tabs).toEqual([COCKPIT, FINDINGS])
})

test('the findings pane opens while the user has the Cockpit closed by hand', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * 60000 })
  const opened: string[] = []
  const { engine } = panesOf(on, opened, [], '/repo/.claude/reviews/x.review')
  engine.isCockpitClosed = true
  reviewed(on)
  await start($)
  await clock.advance(60000)
  expect(opened).toEqual([FINDINGS])
})

test("the Cockpit's tab comes first by the order found before a reload of the plugin", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * 60000 })
  // Both opened, the Cockpit first, and placed after the findings pane, as found before the reload
  const opened = [COCKPIT, FINDINGS]
  const { tabs, closes, engine } = panesOf(on, opened, [FINDINGS, COCKPIT], '/repo/.claude/reviews/x.review', [
    FINDINGS,
    COCKPIT,
  ])
  reviewed(on)
  engine.isAsked = false
  await start($)
  await clock.advance(60000)
  engine.isAsked = true
  await $.command.run(run('autoreview-cockpit'))
  expect(tabs).toEqual([COCKPIT, FINDINGS])
  expect(closes).toEqual([FINDINGS])
})

test('panes placed again come after the others', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * 60000 })
  const opened = [COCKPIT, FINDINGS]
  const { tabs, closes, engine } = panesOf(on, opened, [COCKPIT, FINDINGS], '/repo/.claude/reviews/x.review')
  reviewed(on)
  engine.isAsked = false
  await start($)
  await clock.advance(60000)
  // The terminal narrows past where either is placed, which closes the findings pane,
  // and widens again, which places the Cockpit, after which the findings pane opens
  tabs.length = 0
  await clock.advance(60000)
  tabs.push(COCKPIT)
  await clock.advance(60000)
  tabs.push(FINDINGS)
  engine.isAsked = true
  await $.command.run(run('autoreview-cockpit'))
  expect(tabs).toEqual([COCKPIT, FINDINGS])
  expect(closes).toEqual([FINDINGS])
})
