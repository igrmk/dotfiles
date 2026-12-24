import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { openingOf } from './register'

// The board of a review with three reviewers, this session's row,
// findings of every status, of every severity and of every category,
// and a pause at the 5-hour limit, as the Cockpit and the findings pane draw it
// Noon in the machine's own time zone, so that the times the panes draw read alike in every zone
const now = new Date(2026, 11, 6, 12).getTime()
const tokens = { input: 1000, output: 200, cost: 1.5 }
const reviewer = (label: string, status: string) => ({
  label, name: `rw-${label.toLowerCase()}`, status, task: 'verifying', since: now - 6e4,
  roundAt: now - 6e4, roundSince: now - 6e4, startedAt: now - 9e7, model: 'Opus 5.5', effort: 'max',
  rounds: 37, lastResultAt: now - 1e6, roundMs: 1e5, prevRoundMs: 2e5, totalMs: 9e6,
  lastSeverities: { critical: 1, minor: 12 },
  tokens, roundTokens: tokens, subagents: 1, context: { percent: 34 },
})
const BOARD = {
  reviewers: [reviewer('A', 'busy'), reviewer('B', 'idle'), reviewer('C', 'failed')],
  developer: {
    model: 'Opus 5.5', effort: 'xhigh', startedAt: now - 9e7, totalMs: 5e6, tokens,
    context: { percent: 50 }, subagents: 0, rounds: 37, state: 'listening', since: now - 6e4,
    lastFixMs: 1e5, prevFixMs: 2e5,
  },
  snapshots: [{
    repo: 'dotfiles', branch: 'a-very-long-branch-name-that-the-pane-has-to-cut-to-its-width',
    commit: 'c95922fdbba111b8', hasNewChanges: true,
  }],
  statuses: {
    open: { A: 1 }, question: { B: 1 }, disputed: { B: 2 }, fixed: { A: 186, B: 152, C: 193, XIG: 3 }, accepted: { A: 1 },
    declined: { A: 6, B: 6, C: 6 }, posted: { C: 1 },
  },
  severities: { critical: { A: 1 }, major: { B: 20, C: 30 }, minor: { A: 100, XIG: 3 } },
  categories: {
    correctness: { A: 80 }, security: { B: 2 }, robustness: { B: 3 }, efficiency: { C: 2 }, simplification: { A: 4 },
    consistency: { C: 20 }, style: { B: 10 }, 'test-coverage': { A: 1 }, docs: { A: 90, XIG: 3 },
  },
  isPaused: true, pausedWindow: 'five_hour', weekLimit: 99, fiveHourLimit: 95,
  autoresume: { week: true, fiveHour: true, codex: true },
}
const USAGE = {
  at: now,
  windows: [
    { kind: 'five_hour', percentUsed: 94.6, resetsAt: now + 4e6 },
    { kind: 'seven_day', percentUsed: 60, resetsAt: now + 4e8 },
  ],
}

// The same with only the statuses of a review that has fixed, accepted or declined its findings
const SETTLED = {
  ...BOARD,
  statuses: { fixed: BOARD.statuses.fixed, accepted: BOARD.statuses.accepted, declined: BOARD.statuses.declined },
}

const COCKPIT = { id: 'autoreview', title: 'A-rev Cockpit' }
const FINDINGS = { id: 'autoreview-findings', title: 'A-rev Findings' }

// The lines a pane draws for a board in a dock of so many columns,
// alone or with the other pane open beside it, drawn as a tab or waiting undrawn,
// in tokens or in dollars
async function drawn(
  [$, on]: Parameters<TestBody>,
  board: object,
  pane: { id: string; title: string },
  columns: number,
  other?: 'drawn' | 'undrawn',
  unit: 'tokens' | 'dollars' = 'tokens',
  usageNow: object = USAGE,
): Promise<string[]> {
  return (await drawnTexts([$, on], board, pane, columns, other, unit, usageNow)).map(one => one.text)
}

// The same lines, each with its color and whether it is bold and dim,
// with when each reviewer was nudged, by its name
async function drawnTexts(
  [$, on]: Parameters<TestBody>,
  board: object,
  pane: { id: string; title: string },
  columns: number,
  other?: 'drawn' | 'undrawn',
  unit: 'tokens' | 'dollars' = 'tokens',
  usageNow: object = USAGE,
  nudges: Record<string, number> = {},
  codexWeek: object | null = null,
): Promise<{ text: string; color: unknown; isBold: boolean; isDim: boolean }[]> {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const panes = [
    { ...pane, isShown: true, isFocused: false, isPlaced: true },
    ...(other === undefined
      ? []
      : [{ ...(pane === COCKPIT ? FINDINGS : COCKPIT), isShown: false, isFocused: false, isPlaced: other === 'drawn' }]),
  ]
  on('ui.panes', () => ({ value: panes }))
  on('clock.now', () => ({ value: now }))
  on('command.register', (_, e) => ({ value: { command: (e as { name: string }).name } }))
  on('state.get', (_, e) => {
    const key = JSON.stringify(e)
    if (key.includes('"board"')) return { value: { value: { shape: 'board-64', value: board }, version: 1 } }
    if (key.includes('"usage"')) return { value: { value: { shape: 'usage-5', value: usageNow }, version: 1 } }
    if (key.includes('"codexUsage"')) return { value: { value: { shape: 'codex-usage-2', value: codexWeek }, version: 1 } }
    if (key.includes('"nudged"')) return { value: { value: { shape: 'nudged-1', value: nudges }, version: 1 } }
    if (key.includes('"unit"')) return { value: { value: { shape: 'unit-1', value: unit }, version: 1 } }
    return { value: { value: undefined, version: 0 } }
  })
  const ui = await $.ui.mount({
    plugin: 'autoreview', component: 'Pane', requestId: pane.id, surface: 'terminal',
    props: {
      title: pane.title, isFocused: false, bodyColumns: columns, placement: 'dock',
      scroll: { offset: 0, bodyRows: 60 }, view: {},
    },
  })
  // A Text drawn within another's line, as a dim part of it, is no line of its own,
  // though findAll lists it after the Text that holds it
  const found = await ui.findAll({ type: 'Text' })
  const lines: { text: string; color: unknown; isBold: boolean; isDim: boolean }[] = []
  for (let i = 0; i < found.length; i += 1 + textsIn(found[i]?.children ?? [])) {
    const { color, bold, dimColor } = found[i]?.props ?? {}
    lines.push({ text: found[i]?.text ?? '', color, isBold: bold === true, isDim: dimColor === true })
  }
  await ui.unmount()
  return lines
}

// How many Texts an element's children hold, at any depth
function textsIn(children: unknown[]): number {
  return children.reduce<number>((sum, child) => {
    if (typeof child !== 'object' || child === null) return sum
    const one = child as { type?: string; children?: unknown[] }
    return sum + (one.type === 'Text' ? 1 : 0) + textsIn(one.children ?? [])
  }, 0)
}

for (const columns of [82, 60]) {
  const name =
    columns === 82
      ? 'the Cockpit draws every table within 82 columns'
      : 'the Cockpit cuts the snapshots table to a pane of 60 columns'
  test(name, async (...args) => {
    const lines = await drawn(args, BOARD, COCKPIT, columns)
    for (const header of ['WINDOW', 'AGENT', 'ROUND', 'REPO']) {
      expect(lines.some(line => line.startsWith(header))).toBe(true)
    }
    expect(lines.some(line => line.startsWith('FINDINGS') || line.startsWith('CATEGORY'))).toBe(false)
    // Each agent's row among its own table's rows, between its header and rule and the empty line
    const rowsOf = (header: string) => {
      const start = lines.findIndex(line => line.startsWith(header)) + 2
      return lines.slice(start, lines.indexOf(' ', start))
    }
    for (const label of ['A', 'B', 'C', 'DEV']) {
      expect(rowsOf('AGENT').some(line => new RegExp(`^(?:[├└]╴)?${label} +Opus`).test(line))).toBe(true)
      expect(rowsOf('ROUND').some(line => new RegExp(`^${label} +37 `).test(line))).toBe(true)
    }
    expect(lines.some(line => line.startsWith('dotfiles'))).toBe(true)
    // The rounds table's header, every gap narrowed to one space in the narrower pane
    expect(lines.find(line => line.startsWith('ROUND'))).toBe(
      columns === 82
        ? 'ROUND    #  state        at               dur     prev    in   out  crit  maj  min'
        : 'ROUND   # state       at              dur    prev   in  out crit maj min',
    )
    expect(lines.find(line => /^A +37 /.test(line))).toMatch(/ 1\.0k +200 +1 +0 +12$/)
    if (columns === 82) expect(Math.max(...lines.map(line => line.length))).toBeLessThanOrEqual(columns)
    else expect(lines.find(line => line.startsWith('dotfiles'))!.length).toBeLessThanOrEqual(columns)
  })
}

// Each pane draws no heading, alone, beside the other pane drawn, or beside it undrawn,
// as it cannot tell whether another plugin's pane has the tabs drawn, only an empty top line
for (const pane of [COCKPIT, FINDINGS]) {
  for (const other of [undefined, 'drawn', 'undrawn'] as const) {
    test(`the ${pane === COCKPIT ? 'Cockpit' : 'findings pane'} draws no heading ${other === undefined ? 'alone' : `beside the other pane ${other}`}`, async (...args) => {
      const lines = await drawn(args, BOARD, pane, 82, other)
      expect(lines[0]).toBe(' ')
      expect(lines[1]).toStartWith(pane === COCKPIT ? 'WINDOW' : 'FINDINGS')
    })
  }
}

// The usage rows' states, bold and yellow where they say that the review is paused,
// and gray elsewhere:
// BOARD's 5-hour window is at 94.6% and its week at 60%, but for the reading given
const atLimit = { kind: 'five_hour', percentUsed: 94, resetsAt: now + 4e6 }
for (const [name, board, fiveHour, week, reading] of [
  ['paused at a window\'s limit', { fiveHourLimit: 94 }, 'paused', 'active'],
  ['paused at a window\'s limit raised since', { fiveHourLimit: 99 }, 'paused', 'active'],
  ['paused by the user', { pausedWindow: undefined, fiveHourLimit: 94, weekLimit: undefined }, 'user pause', 'user pause'],
  ['resumed at a window\'s limit', { isPaused: false, pausedWindow: undefined, fiveHourLimit: 94 }, 'exceeded', 'active'],
  ['with no limit', { isPaused: false, pausedWindow: undefined, fiveHourLimit: undefined, weekLimit: undefined }, '', ''],
  ['right at a limit', { isPaused: false, pausedWindow: undefined, fiveHourLimit: 94 }, 'exceeded', 'active', atLimit],
  [
    'at a limit of a window that started anew since',
    { isPaused: false, pausedWindow: undefined, fiveHourLimit: 94 }, 'active', 'active', { ...atLimit, resetsAt: now - 1 },
  ],
] as [string, object, string, string, object?][]) {
  test(`the Cockpit gives the windows' states of a review ${name}`, async (...args) => {
    const usageNow = reading === undefined ? USAGE : { at: now, windows: [reading, USAGE.windows[1]] }
    const lines = await drawnTexts(args, { ...BOARD, ...board }, COCKPIT, 82, undefined, 'tokens', usageNow)
    expect(lines[1]?.text).toBe('WINDOW  state       used  resets       pause at  autoresume')
    // The window padded to 6 and the state padded to 10, with gaps of 2
    const rows = lines.slice(3, 5).map(({ text, color, isBold, isDim }) => [
      text.slice(0, 8).trim(), text.slice(8, 18).trim(), color, isBold, isDim,
    ])
    const styleOf = (state: string) =>
      state.endsWith('pause') || state === 'paused' ? ['warning', true, false] : [undefined, false, true]
    expect(rows).toEqual([['5h', fiveHour, ...styleOf(fiveHour)], ['week', week, ...styleOf(week)]])
    expect(lines.map(line => line.text)).not.toContain('review paused')
  })
}

// The row of the plan that Codex runs on, under Claude's windows, each row with its plan,
// or alone before their first reading, with no limit, and at 0% once its week has started anew,
// and with a limit, its state, which is `paused` while the limit holds a Codex reviewer paused
const RUNNING = { isPaused: false, pausedWindow: undefined }
const USER_PAUSE = { isPaused: true, pausedWindow: undefined }
const LIMITED = { ...RUNNING, codexLimit: 12 }
const UNDER = { ...RUNNING, codexLimit: 66 }
const PAUSED = { ...reviewer('G', 'idle'), isCodex: true, isPaused: true }
const BY_USER = { reviewers: [reviewer('A', 'busy'), PAUSED] }
const HELD = { reviewers: [reviewer('A', 'busy'), { ...PAUSED, isAtLimit: true }] }
const NO_RESUME = { autoresume: { week: true, fiveHour: true, codex: false } }
const UNLIMITED = { ...RUNNING, weekLimit: undefined, fiveHourLimit: undefined }
const UNREAD = { at: 0, windows: [] }
for (const [name, board, resetsAt, usageNow, claudes, row] of [
  ['while the review runs',                      RUNNING,                      now + 4e8, USAGE,  2, /^week +Codex +12% +\d\d-\d\d \d\d:\d\d *$/],
  ['while the user has the review paused',       USER_PAUSE,                   now + 4e8, USAGE,  2, /^week +Codex +user pause +12% +\d\d-/],
  ['once its week started anew',                 RUNNING,                      now - 1,   USAGE,  2, /^week +Codex +0% *$/],
  ['before any other reading',                   RUNNING,                      now + 4e8, UNREAD, 2, /^week +Codex +12% /],
  ['alone, with no limit',                       UNLIMITED,                    now + 4e8, UNREAD, 0, /^week +Codex +12% /],
  ['under its limit',                            UNDER,                        now + 4e8, USAGE,  2, /^week +Codex +active +12% +\S+ \S+ +66% +on *$/],
  ['at its limit',                               { ...LIMITED, ...NO_RESUME }, now + 4e8, USAGE,  2, /^week +Codex +exceeded +12% +\S+ \S+ +12% +off *$/],
  ['at its limit, once its week started anew',   LIMITED,                      now - 1,   USAGE,  2, /^week +Codex +active +0% +12% +on *$/],
  ['paused at its limit',                        { ...LIMITED, ...HELD },      now + 4e8, USAGE,  2, /^week +Codex +paused +12% /],
  ['paused at its limit, raised since',          { ...UNDER, ...HELD },        now + 4e8, USAGE,  2, /^week +Codex +paused /],
  ['paused at its limit in a pause of the user', { ...USER_PAUSE, ...HELD },   now + 4e8, USAGE,  2, /^week +Codex +paused /],
  ['with its reviewer paused by the user',       { ...UNDER, ...BY_USER },     now + 4e8, USAGE,  2, /^week +Codex +active /],
] as [string, object, number, object, number, RegExp][]) {
  test(`the Cockpit shows the weekly usage of Codex's plan ${name}`, async (...args) => {
    const reviewers = [reviewer('A', 'busy'), { ...reviewer('G', 'idle'), isCodex: true }]
    const drawnWith = (week: object | null) =>
      drawnTexts(args, { ...BOARD, reviewers, ...board }, COCKPIT, 82, undefined, 'tokens', usageNow, {}, week)
    const lines = (await drawnWith({ percentUsed: 12, resetsAt })).map(line => line.text)
    expect(lines[1]).toBe('WINDOW  plan    state       used  resets       pause at  autoresume')
    const rows = lines.slice(3, lines.indexOf(' ', 3))
    const plans = ['5h Claude', 'week Claude'].slice(0, claudes)
    expect(rows.map(line => line.split(/ +/).slice(0, 2).join(' '))).toEqual([...plans, 'week Codex'])
    expect(rows.at(-1)).toMatch(row)
  })
}

// The row of a pause at Codex's limit is bold and yellow, as a paused window's,
// and does not stand for a pause of the review, which has a line of its own where no row tells it
for (const [name, isPaused, says] of [['while the review runs', false, 0], ['while the user has the review paused', true, 1]] as const) {
  test(`the Cockpit tells a pause at Codex's limit alone ${name}`, async (...args) => {
    const board = { ...BOARD, ...UNLIMITED, ...HELD, codexLimit: 12, isPaused }
    const week = { percentUsed: 12, resetsAt: now + 4e8 }
    const lines = await drawnTexts(args, board, COCKPIT, 82, undefined, 'tokens', UNREAD, {}, week)
    expect(lines.find(line => /^week +Codex/.test(line.text))).toMatchObject({ color: 'warning', isBold: true, isDim: false })
    expect(lines.filter(line => line.text === 'review paused')).toHaveLength(says)
  })
}

// No row of that plan, though it has a limit, also before any reading of Claude's,
// and the plans of the other rows only beside a Codex reviewer
for (const [name, isCodex, week, usageNow] of [
  ['until it is read', true, null, USAGE],
  ['until any is read', true, null, UNREAD],
  ['while the review has no Codex reviewer', false, { percentUsed: 12, resetsAt: now + 4e8 }, USAGE],
  ['before any reading, with no Codex reviewer', false, null, UNREAD],
] as const) {
  test(`the Cockpit shows no usage of Codex's plan ${name}`, async (...args) => {
    const board = { ...BOARD, codexLimit: 66, reviewers: [{ ...reviewer('G', 'idle'), isCodex }] }
    const lines = await drawnTexts(args, board, COCKPIT, 82, undefined, 'tokens', usageNow, {}, week)
    expect(lines.filter(line => line.text.startsWith('week'))).toHaveLength(1)
    expect(lines[1]?.text.split(/ +/).includes('plan')).toBe(isCodex)
    expect(lines.some(line => /^week +Claude/.test(line.text))).toBe(isCodex)
  })
}

// A Codex reviewer on its first run, one on a later round,
// and one of Claude's before its first step
for (const [unit, agents, rounds] of [
  ['tokens',  [['—', '—', '—', '—'], ['5.0k', '700', '—', '—'], ['0', '0']], [['—', '—'], ['—', '—'], ['0', '0']]],
  ['dollars', [['—', '—'],           ['—', '—'],                []],         [['—'],      ['—'],      []]],
] as const) {
  test(`a Codex reviewer's rows hold a dash for what Codex has not told, in ${unit}`, async (...args) => {
    const none = { input: 0, output: 0 }
    const bare = { tokens: none, roundTokens: none, context: undefined, lastSeverities: undefined }
    const reviewers = [
      { ...reviewer('G', 'busy'), ...bare, isCodex: true },
      { ...reviewer('H', 'busy'), ...bare, isCodex: true, tokens: { input: 5000, output: 700 } },
      { ...reviewer('I', 'busy'), ...bare },
    ]
    const lines = await drawn(args, { ...BOARD, developer: undefined, reviewers }, COCKPIT, 82, undefined, unit)
    // What each row holds after its last time, as `2h 30m`
    const cellsOf = (from: string) => {
      const at = lines.findIndex(line => line.startsWith(from)) + 2
      const rests = lines.slice(at, at + 3).map(line => line.split(/\d[dhms](?: |$)/).at(-1) ?? '')
      return rests.map(rest => rest.split(/ +/).filter(Boolean))
    }
    expect(cellsOf('AGENT')).toEqual(agents)
    expect(cellsOf('ROUND')).toEqual(rounds)
  })
}

// Two Codex reviewers' rounds, the second with none told yet,
// alone or beside a new Claude reviewer.
// The total shows the same as the first one's row.
// So does that one's row in the agents table, before the dash of its context.
for (const [name, unit, roundTokens, cells] of [
  ['the zero of a run that read all its input from the cache', 'tokens',  { input: 0, output: 70 },   '0 +70'],
  ['the zero of a run that gave no output',                    'tokens',  { input: 1200, output: 0 }, '1.2k +0'],
  ['dashes while no run has told any',                         'tokens',  { input: 0, output: 0 },    '— +—'],
  ['a dash for the cost, which Codex never tells',             'dollars', { input: 0, output: 70 },   '—'],
] as const) {
  for (const claudes of [0, 1]) {
    test(`the rounds of Codex reviewers and ${claudes} of Claude and their total show ${name}`, async (...args) => {
      const bare = { context: undefined, lastSeverities: undefined }
      const { label, name: agent, startedAt, model, effort } = reviewer('I', 'idle')
      const fresh = { label, name: agent, startedAt, model, effort, status: 'idle', rounds: 0, subagents: 0 }
      const reviewers = [
        { ...reviewer('G', 'idle'), ...bare, isCodex: true, tokens: roundTokens, roundTokens },
        { ...reviewer('H', 'idle'), ...bare, isCodex: true, roundTokens: { input: 0, output: 0 } },
        ...[{ ...fresh, tokens: { input: 0, output: 0 } }].slice(0, claudes),
      ]
      const lines = await drawn(args, { ...BOARD, developer: undefined, reviewers }, COCKPIT, 82, undefined, unit)
      const [agents = 0, rounds = 0] = ['AGENT', 'ROUND'].map(name => lines.findIndex(line => line.startsWith(name)))
      expect(lines[agents + 2]).toMatch(new RegExp(` ${cells} .*—$`))
      expect(lines[rounds + 2]).toMatch(new RegExp(` ${cells}$`))
      expect(lines[rounds + 4 + claudes]).toMatch(new RegExp(`^total.* ${cells}$`))
    })
  }
}

test("a Codex reviewer's zero of an earlier round shows as a whole, while its new round shows dashes", async (...args) => {
  const tokens = { tokens: { input: 0, output: 70 }, roundTokens: { input: 0, output: 0 } }
  const reviewers = [{ ...reviewer('G', 'idle'), context: undefined, lastSeverities: undefined, isCodex: true, ...tokens }]
  const lines = await drawn(args, { ...BOARD, developer: undefined, reviewers }, COCKPIT, 82, undefined, 'tokens')
  const [agents = 0, rounds = 0] = ['AGENT', 'ROUND'].map(name => lines.findIndex(line => line.startsWith(name)))
  expect(lines[agents + 2]).toMatch(/ 0 +70 .*—$/)
  expect(lines[rounds + 2]).toMatch(/ — +—$/)
})

// A pause that no usage row says, as with no reading and no limit, or at a window that has no row
for (const [name, board, usageNow] of [
  ['with no usage row', { pausedWindow: undefined, weekLimit: undefined, fiveHourLimit: undefined }, { at: 0, windows: [] }],
  ['at a window with no row', {}, { at: now, windows: [{ kind: 'seven_day', percentUsed: 60, resetsAt: now + 4e8 }] }],
] as const) {
  test(`the Cockpit says in a line of its own that a review is paused ${name}`, async (...args) => {
    const lines = await drawnTexts(args, { ...BOARD, ...board }, COCKPIT, 82, undefined, 'tokens', usageNow)
    const at = lines.findIndex(line => line.text.startsWith('AGENT')) - 2
    expect(lines[at]).toMatchObject({ text: 'review paused', color: 'warning' })
  })
}

test('the rounds table shows a reviewer the user paused as paused, once it is idle with no task out', async (...args) => {
  const idle = { task: undefined, since: undefined, roundAt: undefined, roundSince: undefined }
  const reviewers = [
    { ...reviewer('A', 'busy'), isPaused: true },
    { ...reviewer('B', 'busy'), ...idle, isPaused: true },
    { ...reviewer('C', 'idle'), ...idle, isPaused: true, pausedAt: now - 6e4 },
    { ...reviewer('D', 'idle'), ...idle, isPaused: true },
    { ...reviewer('E', 'idle'), ...idle },
    { ...reviewer('F', 'failed'), ...idle, isPaused: true },
  ]
  const lines = await drawnTexts(args, { ...BOARD, reviewers, isPaused: false, pausedWindow: undefined }, COCKPIT, 82)
  const at = lines.findIndex(line => line.text.startsWith('ROUND'))
  const statesOf = (label: string) =>
    lines.slice(at).flatMap(({ text, color }) => {
      const [, state] = text.match(new RegExp(`^${label} +37 +([a-z]+) `)) ?? []
      return state === undefined ? [] : [state, color]
    })
  // Yellow where paused, as a window's row is
  expect(['A', 'B', 'C', 'D', 'E', 'F'].map(statesOf)).toEqual([
    ['verifying', undefined], ['finishing', undefined], ['paused', 'warning'], ['paused', 'warning'], ['finished', undefined],
    ['failed', 'error'],
  ])
})

test("the rounds table gives a talk's or a finishing's own time, and the last round's before it", async (...args) => {
  // Also with the time of a paused round, which is not its last one
  const free = { task: undefined, roundAt: undefined, roundSince: undefined, since: now - 15e5, lastRoundMs: 7e5 }
  const reviewers = [
    { ...reviewer('A', 'busy'), since: now - 3e4 },
    { ...reviewer('B', 'busy'), ...free, isTalking: true },
    { ...reviewer('C', 'busy'), ...free },
    { ...reviewer('D', 'idle'), ...free, since: undefined },
  ]
  const lines = await drawn(args, { ...BOARD, reviewers, isPaused: false, pausedWindow: undefined }, COCKPIT, 82)
  const rounds = lines.slice(lines.findIndex(line => line.startsWith('ROUND')))
  expect(['A', 'B', 'C', 'D'].map(label => rounds.find(line => line.startsWith(`${label} `)))).toEqual([
    expect.stringMatching(/^A +37 +verifying +\S+ +1m 00s +3m 20s /),
    expect.stringMatching(/^B +37 +talking +\S+ +25m 00s +11m 40s /),
    expect.stringMatching(/^C +37 +finishing +\S+ +25m 00s +11m 40s /),
    expect.stringMatching(/^D +37 +finished +\S+ +1m 40s +3m 20s /),
  ])
})

test('the rounds table shows a nudged reviewer as nudging, but for one the user paused', async (...args) => {
  const reviewers = [reviewer('A', 'busy'), { ...reviewer('B', 'busy'), isPaused: true }]
  const nudges = { 'rw-a': now - 6e4, 'rw-b': now - 6e4 }
  const board = { ...BOARD, reviewers, isPaused: false, pausedWindow: undefined }
  const lines = await drawnTexts(args, board, COCKPIT, 82, undefined, 'tokens', USAGE, nudges)
  const rounds = lines.slice(lines.findIndex(line => line.text.startsWith('ROUND'))).map(line => line.text)
  expect(rounds.find(line => line.startsWith('A '))).toMatch(/^A +37 +nudging /)
  expect(rounds.find(line => line.startsWith('B '))).toMatch(/^B +37 +verifying /)
})

for (const isPaused of [false, true]) {
  test(`the agents table tells the reviewers the user paused from the rest ${isPaused ? 'of a paused review' : 'while the review runs'}`, async (...args) => {
    const reviewers = [reviewer('A', 'idle'), { ...reviewer('B', 'idle'), isPaused: true }, reviewer('C', 'idle')]
    const lines = await drawnTexts(args, { ...BOARD, reviewers, isPaused, pausedWindow: undefined }, COCKPIT, 82)
    const at = lines.findIndex(line => line.text.startsWith('AGENT'))
    const rows = lines.slice(at + 2, at + 6).map(line => [line.text.slice(0, 3), line.color])
    expect(rows).toEqual([['DEV', undefined], ['├╴A', undefined], ['├╴B', 'warning'], ['└╴C', undefined]])
  })
}

test('the rounds table shows no counts for a round with an unrated finding', async (...args) => {
  const unrated = { ...BOARD, reviewers: BOARD.reviewers.map(one => ({ ...one, lastSeverities: { minor: 2, unrated: 1 } })) }
  const lines = await drawn(args, unrated, COCKPIT, 82)
  expect(lines.find(line => /^A +37 /.test(line))).toMatch(/ 1\.0k +200$/)
})

// The rounds table totals the reviewers' round tokens, or their costs,
// and their last results' new findings, summed over the rows that show counts,
// and left blank while none does
const roundsTotal = (lines: string[]) =>
  lines.slice(lines.findIndex(line => line.startsWith('ROUND'))).find(line => line.startsWith('total'))

test('the rounds table totals the reviewers\' round tokens and new findings', async (...args) => {
  expect(roundsTotal(await drawn(args, BOARD, COCKPIT, 82))).toMatch(/^total[ ·]+ 3\.0k +600 +3 +0 +36$/)
})

test('in dollars, the rounds table totals the reviewers\' round costs and new findings', async (...args) => {
  const lines = await drawn(args, BOARD, COCKPIT, 82, undefined, 'dollars')
  expect(roundsTotal(lines)).toMatch(/^total[ ·]+ \$4\.50 +3 +0 +36$/)
})

test('the rounds table totals the new findings of the rows that show counts', async (...args) => {
  // A's last result has an unrated finding, so its row shows no counts, and B's and C's are summed
  const unrated = {
    ...BOARD,
    reviewers: BOARD.reviewers.map((one, i) => (i === 0 ? { ...one, lastSeverities: { minor: 2, unrated: 1 } } : one)),
  }
  expect(roundsTotal(await drawn(args, unrated, COCKPIT, 82))).toMatch(/^total[ ·]+ 3\.0k +600 +2 +0 +24$/)
})

// The findings pane tells a review file it has not read from one with no findings,
// names the findings that a count leaves out, and draws the board's error
test('the findings pane says when it has read no review file', async (...args) => {
  const lines = await drawn(args, { reviewers: [], snapshots: [] }, FINDINGS, 82)
  expect(lines).toEqual([' ', 'no review file read'])
})

test('the findings pane says when the review file has no findings yet', async (...args) => {
  const lines = await drawn(args, { reviewers: [], snapshots: [], statuses: {} }, FINDINGS, 82)
  expect(lines).toEqual([' ', 'no findings yet'])
})

test('the findings pane names the findings it could not count, without saying it has none', async (...args) => {
  const board = { reviewers: [], snapshots: [], statuses: {}, uncounted: ['A1 has no `- Status:` field under the heading'] }
  const lines = await drawn(args, board, FINDINGS, 82)
  expect(lines).toEqual([' ', 'Left out of a count: A1 has no `- Status:` field under the heading'])
})

// The headings that name no finding, named after the uncounted findings,
// and below the tables after an empty line
const UNNAMED = '`### Notes` names no finding, so set-fields edits nothing in the review file'
const UNCOUNTED = 'Left out of a count: A2 has no `- Severity:` field of the list'
for (const [name, board, tail] of [
  [
    'the findings pane names the headings that name no finding, without saying it has none',
    { reviewers: [], snapshots: [], statuses: {}, unnamed: UNNAMED },
    [' ', UNNAMED],
  ],
  [
    'the findings pane names the headings that name no finding below its tables',
    { ...BOARD, unnamed: UNNAMED },
    [' ', UNNAMED],
  ],
  [
    'the findings pane names the headings that name no finding after the uncounted findings',
    { ...BOARD, uncounted: ['A2 has no `- Severity:` field of the list'], unnamed: UNNAMED },
    [UNCOUNTED, UNNAMED],
  ],
] as const) {
  test(name, async (...args) => {
    const lines = await drawnTexts(args, board, FINDINGS, 82)
    const colored = tail.map(text => ({ text, color: text === ' ' ? undefined : 'warning' }))
    expect(lines.slice(-tail.length).map(({ text, color }) => ({ text, color }))).toEqual(colored)
  })
}

test('the findings pane names uncounted findings and draws the error', async (...args) => {
  const failed = { ...BOARD, uncounted: ['A2 has no `- Severity:` field of the list'], error: { text: 'review does not read', since: now - 6e4 } }
  const lines = await drawn(args, failed, FINDINGS, 82)
  expect(lines).toContain('Left out of a count: A2 has no `- Severity:` field of the list')
  expect(lines.at(-1)).toStartWith('Error: review does not read since ')
})

// Both tables keep every column, with 0 where it has no findings, and fill 82 columns,
// as the rounds table does, with the spare columns in the label's,
// and the posted column shows once a finding is Posted or for a review of an MR
const POSTED = 'FINDINGS ┊ open  quest  disput  fixed accept declin posted ┊ crit  maj  min ┊  all'
const UNPOSTED = 'FINDINGS    ┊ open  quest  disput  fixed  accept  declin ┊ crit   maj   min ┊  all'
for (const [name, board, heading] of [
  ['the findings pane fits findings of every status to 82 columns', BOARD, POSTED],
  ['the findings pane shows every column but posted for settled findings', SETTLED, UNPOSTED],
  ['the findings pane shows the posted column for a review of an MR', { ...SETTLED, isHumanReview: true }, POSTED],
] as const) {
  test(name, async (...args) => {
    const lines = await drawn(args, board, FINDINGS, 82)
    expect(lines[0]).toBe(' ')
    // Each letter's or label's row in the findings and categories tables
    for (const label of ['A', 'B', 'C', 'XIG']) {
      expect(lines.filter(line => line.startsWith(`${label} `)).length).toBe(2)
    }
    const categories = lines.find(line => line.startsWith('CATEGORY'))
    // Two spaces at most between the columns' names, and the spare columns in the label's
    expect(categories).toBe('CATEGORY   correct  secure  robust  efficient  simple  consist  style  tests  docs')
    const findings = lines.find(line => line.startsWith('FINDINGS'))
    expect(findings).toBe(heading)
    expect([categories?.length, findings?.length]).toEqual([82, 82])
    expect(Math.max(...lines.map(line => line.length))).toBe(82)
  })
}

for (const unit of ['tokens', 'dollars'] as const) {
  test(`in ${unit}, the Cockpit draws a model name of 11 characters within 82 columns`, async (...args) => {
    const wide = {
      ...BOARD,
      reviewers: BOARD.reviewers.map(one => ({ ...one, model: 'Sonnet 5.10' })),
      developer: { ...BOARD.developer, model: 'Sonnet 5.10' },
    }
    const lines = await drawn(args, wide, COCKPIT, 82, undefined, unit)
    expect(lines.find(line => line.startsWith('DEV'))).toContain('Sonnet 5.10')
    expect(Math.max(...lines.map(line => line.length))).toBeLessThanOrEqual(82)
  })
}

// The DEV row of the rounds table
const roundsDev = (lines: string[]) => lines.slice(lines.findIndex(line => line.startsWith('ROUND'))).find(line => line.startsWith('DEV'))

for (const [state, developer] of [
  ['listening', { state: 'listening', since: now - 6e4, fixMs: 3e5, lastFixMs: 1e5 }],
  ['fixing', { state: 'fixing', since: now - 6e4, fixSince: now - 6e4, fixMs: 2.4e5, lastFixMs: 1e5 }],
] as const) {
  test(`DEV's row gives the fixing under way so far while ${state}, then the last fixing`, async (...args) => {
    const lines = await drawn(args, { ...BOARD, developer: { ...BOARD.developer, ...developer } }, COCKPIT, 82)
    expect(roundsDev(lines)).toMatch(new RegExp(`^DEV +37 +${state} +11:59 +5m 00s +1m 40s`))
  })
}

// A new reviewer, and one with rounds whose last result's time is not known,
// as one adopted with rounds ended before
for (const [state, rounds] of [
  ['ready', 0],
  ['finished', 3],
] as const) {
  test(`a reviewer with no task out and no last result's time shows as ${state} after ${rounds} rounds`, async (...args) => {
    const { task: _task, lastResultAt: _at, roundAt: _roundAt, roundSince: _since, ...rest } = BOARD.reviewers[1]!
    const reviewers = [BOARD.reviewers[0], { ...rest, status: 'idle', rounds }, BOARD.reviewers[2]]
    const lines = await drawn(args, { ...BOARD, reviewers }, COCKPIT, 82)
    const row = lines.slice(lines.findIndex(line => line.startsWith('ROUND'))).find(line => line.startsWith('B '))
    expect(row).toMatch(new RegExp(`^B +${rounds} +${state} `))
  })
}

test('a failed reviewer with no task out shows as failed, and one that ended a round as finished then', async (...args) => {
  const { task: _task, roundAt: _roundAt, roundSince: _since, ...rest } = BOARD.reviewers[1]!
  const reviewers = [
    BOARD.reviewers[0],
    { ...rest, status: 'idle' },
    { ...rest, label: 'C', name: 'rw-c', status: 'failed' },
  ]
  const lines = await drawn(args, { ...BOARD, reviewers }, COCKPIT, 82)
  const rounds = lines.slice(lines.findIndex(line => line.startsWith('ROUND')))
  expect(rounds.find(line => line.startsWith('B '))).toMatch(/^B +37 +finished +11:43 /)
  expect(rounds.find(line => line.startsWith('C '))).toMatch(/^C +37 +failed /)
})

test('the agents table gives each agent\'s cost beside its tokens', async (...args) => {
  const lines = await drawn(args, BOARD, COCKPIT, 82)
  expect(lines.find(line => line.startsWith('AGENT'))).toMatch(/ time +in +out +~cost +ctx$/)
  expect(lines.find(line => line.startsWith('DEV'))).toMatch(/ 1\.0k +200 +\$1\.50 +50%$/)
  expect(lines.find(line => line.startsWith('├╴A'))).toMatch(/ 1\.0k +200 +\$1\.50 +34%$/)
  expect(lines.find(line => line.startsWith('total'))).toMatch(/ 4\.0k +800 +\$6\.00$/)
  expect(lines).not.toContain("This session priced a model of no known price at another model's rates.")
})

test('the agents table marks an estimated context with a tilde', async (...args) => {
  // As before this session's first response since a compaction
  const developer = { ...BOARD.developer, context: { tokens: 26000, percent: 13, isEstimate: true } }
  const lines = await drawn(args, { ...BOARD, developer }, COCKPIT, 82)
  expect(lines.find(line => line.startsWith('DEV'))).toMatch(/ \$1\.50 +~13%$/)
})

// The same with no costs, as where the host keeps no cost ledger
const free = { input: 1000, output: 200 }
const UNPRICED = {
  ...BOARD,
  reviewers: BOARD.reviewers.map(one => ({ ...one, tokens: free, roundTokens: free })),
  developer: { ...BOARD.developer, tokens: free },
  hasNoCost: true,
}
for (const unit of ['tokens', 'dollars'] as const) {
  test(`in ${unit}, the Cockpit leaves the costs empty where the host keeps no cost ledger`, async (...args) => {
    const lines = await drawn(args, UNPRICED, COCKPIT, 82, undefined, unit)
    const from = lines.findIndex(line => line.startsWith('AGENT'))
    const to = lines.findIndex(line => line.startsWith('total'))
    expect(lines.slice(from, to + 1).some(line => line.includes('$'))).toBe(false)
    expect(lines[to + 1]).toBe("Claude Code does not give this session's costs.")
  })
}

test('the Cockpit notes a model of no known price under the agents table', async (...args) => {
  const lines = await drawn(args, { ...BOARD, hasUnknownPrice: true }, COCKPIT, 82)
  const at = lines.indexOf("This session priced a model of no known price at another model's rates.")
  expect(lines[at - 1]).toMatch(/^total /)
})

test('in dollars, the agents table gives costs alone and the rounds table fills 82 columns', async (...args) => {
  const lines = await drawn(args, BOARD, COCKPIT, 82, undefined, 'dollars')
  expect(lines.find(line => line.startsWith('AGENT'))).toMatch(/ time +~cost +ctx$/)
  expect(lines.find(line => line.startsWith('DEV'))).toMatch(/ \$1\.50 +50%$/)
  expect(lines.find(line => line.startsWith('├╴A'))).toMatch(/ \$1\.50 +34%$/)
  expect(lines.find(line => line.startsWith('total'))).toMatch(/ \$6\.00$/)
  expect(lines.find(line => line.startsWith('ROUND'))).toMatch(/ ~cost +crit +maj +min$/)
  expect(lines.find(line => line.startsWith('ROUND'))?.length).toBe(82)
  expect(lines.find(line => /^A +37 /.test(line))?.length).toBe(82)
})

test('the rounds table shows counts for a round whose unrated count is 0', async (...args) => {
  const rated = { ...BOARD, reviewers: BOARD.reviewers.map(one => ({ ...one, lastSeverities: { minor: 2, unrated: 0 } })) }
  const lines = await drawn(args, rated, COCKPIT, 82)
  expect(lines.find(line => /^A +37 /.test(line))).toMatch(/ +0 +0 +2$/)
})

test('a total row leads from its label to its first figure with a dot every three columns', async (...args) => {
  const lines = await drawn(args, BOARD, COCKPIT, 82)
  expect(roundsTotal(lines)).toMatch(/^total  ·(  ·)* {2,4}3\.0k/)
})

// The same with a single reviewer, whose findings carry its letter alone
const SINGLE = {
  ...BOARD,
  reviewers: [BOARD.reviewers[0]],
  statuses: { fixed: { A: 3 } }, severities: { minor: { A: 3 } }, categories: { docs: { A: 3 } },
}

test('with one reviewer, the Cockpit totals the agents but not the rounds', async (...args) => {
  // The agents table sums DEV's row and A's, and the rounds table A's alone
  const lines = await drawn(args, SINGLE, COCKPIT, 82)
  expect(lines.some(line => line.startsWith('ROUND'))).toBe(true)
  expect(lines.filter(line => line.startsWith('total'))).toHaveLength(1)
  expect(roundsTotal(lines)).toBeUndefined()
})

test('with one agent, the Cockpit draws no total row', async (...args) => {
  const lines = await drawn(args, { ...SINGLE, developer: undefined }, COCKPIT, 82)
  expect(lines.some(line => line.startsWith('total'))).toBe(false)
})

test('the findings pane draws no total row under one letter', async (...args) => {
  expect((await drawn(args, SINGLE, FINDINGS, 82)).some(line => line.startsWith('total'))).toBe(false)
})

test('the findings pane draws its total rows with no leader', async (...args) => {
  const totals = (await drawn(args, BOARD, FINDINGS, 82)).filter(line => line.startsWith('total'))
  expect(totals).toHaveLength(2)
  expect(totals.some(line => line.includes('·'))).toBe(false)
})

test('the Cockpit gives the folder to open the review file from and its path there', async (...args) => {
  const reviewFile = { dir: '/home/me/dotfiles', file: '.claude/reviews/work.review' }
  const lines = await drawn(args, { ...BOARD, reviewFile }, COCKPIT, 82)
  expect(lines.slice(-2)).toEqual(['DIR   /home/me/dotfiles', 'FILE  .claude/reviews/work.review'])
})

test('openingOf opens the review file from the work\'s checkout, else from its .claude folder\'s', () => {
  const path = '/home/me/dotfiles/.claude/reviews/work.review'
  expect(openingOf(path, ['/home/me/dotfiles'])).toEqual({ dir: '/home/me/dotfiles', file: '.claude/reviews/work.review' })
  // A worktree of the work, which the file is not in
  const worktree = '/home/me/dotfiles/.claude/worktrees/work'
  expect(openingOf(path, [worktree])).toEqual({ dir: worktree, file: path })
  // Several repositories, no task yet, and a checkout that is gone
  for (const checkouts of [['/home/me/a', '/home/me/b'], [], [undefined]]) {
    expect(openingOf(path, checkouts)).toEqual({ dir: '/home/me/dotfiles', file: '.claude/reviews/work.review' })
  }
  // A file in no .claude folder
  expect(openingOf('/home/me/notes/work.review', [])).toEqual({ dir: '/home/me/notes', file: 'work.review' })
})

// The usage rows of a plan that reports a weekly window alone, with both limits set,
// as a bare `/autoreview pause <N>` sets them, before any reading and after one
for (const isRead of [false, true]) {
  test(`the Cockpit shows the 5-hour limit of a plan with no such window ${isRead ? 'not once a reading came' : 'before any reading'}`, async (...args) => {
    const weekly = { at: now, windows: [{ kind: 'seven_day', percentUsed: 60, resetsAt: now + 4e8 }] }
    const board = { ...BOARD, isPaused: false, pausedWindow: undefined, weekLimit: 87, fiveHourLimit: 87 }
    const lines = await drawn(args, board, COCKPIT, 82, undefined, 'tokens', isRead ? weekly : { at: 0, windows: [] })
    const rows = lines.slice(lines.findIndex(line => line.startsWith('WINDOW')) + 1, lines.findIndex(line => line.startsWith('AGENT')))
    expect(rows.some(line => line.startsWith('week'))).toBe(true)
    expect(rows.some(line => line.startsWith('5h'))).toBe(!isRead)
  })
}
