import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

// The board of a review with three reviewers, this session's row,
// findings of every status, of every severity and of every category,
// and a pause at the 5-hour limit, as the Cockpit and the findings pane draw it
const now = Date.parse('2026-12-06T12:00:00Z')
const tokens = { input: 1000, output: 200, cost: 1.5 }
const reviewer = (label: string, status: string) => ({
  label, name: `rw-${label.toLowerCase()}`, status, task: 'verifying', since: now - 6e4,
  roundAt: now - 6e4, roundSince: now - 6e4, startedAt: now - 9e7, model: 'Opus 5.5', effort: 'max',
  rounds: 37, lastRoundAt: now - 1e6, roundMs: 1e5, prevRoundMs: 2e5, totalMs: 9e6,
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
    open: { A: 1 }, disputed: { B: 2 }, fixed: { A: 186, B: 152, C: 193, XIG: 3 }, accepted: { A: 1 },
    declined: { A: 6, B: 6, C: 6 }, posted: { C: 1 },
  },
  severities: { critical: { A: 1 }, major: { B: 20, C: 30 }, minor: { A: 100, XIG: 3 } },
  categories: {
    correctness: { A: 80 }, robustness: { B: 3 }, efficiency: { C: 2 }, simplification: { A: 4 },
    consistency: { C: 20 }, style: { B: 10 }, 'test-coverage': { A: 1 }, docs: { A: 90, XIG: 3 },
  },
  isPaused: true, pausedWindow: 'five_hour', weekLimit: 99, fiveHourLimit: 95,
  autoresume: { week: true, fiveHour: true },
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

const COCKPIT = { id: 'autoreview', title: 'Autoreview Cockpit' }
const FINDINGS = { id: 'autoreview-findings', title: 'Autoreview Findings' }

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
): Promise<string[]> {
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
    if (key.includes('"board"')) return { value: { value: { shape: 'board-52', value: board }, version: 1 } }
    if (key.includes('"usage"')) return { value: { value: { shape: 'usage-4', value: USAGE }, version: 1 } }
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
  const lines = (await ui.findAll({ type: 'Text' })).map(one => one.text)
  await ui.unmount()
  return lines
}

for (const columns of [82, 60]) {
  const name =
    columns === 82
      ? 'the Cockpit draws every table within 82 columns'
      : 'the Cockpit cuts the snapshots table to a pane of 60 columns'
  test(name, async (...args) => {
    const lines = await drawn(args, BOARD, COCKPIT, columns)
    expect(lines[0]).toBe('AUTOREVIEW COCKPIT (PAUSED)')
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

// Beside the other pane drawn, each draws no heading, as its tab names it,
// only the empty line after it
for (const pane of [COCKPIT, FINDINGS]) {
  test(`the ${pane === COCKPIT ? 'Cockpit' : 'findings pane'} draws no heading beside a tab`, async (...args) => {
    const lines = await drawn(args, BOARD, pane, 82, 'drawn')
    expect(lines[0]).toBe(' ')
    expect(lines[1]).toStartWith(pane === COCKPIT ? 'WINDOW' : 'FINDINGS')
  })
}

test('the Cockpit draws its heading beside an undrawn pane', async (...args) => {
  const lines = await drawn(args, BOARD, COCKPIT, 82, 'undrawn')
  expect(lines[0]).toBe('AUTOREVIEW COCKPIT (PAUSED)')
})

test('the rounds table shows no counts for a round with an unrated finding', async (...args) => {
  const unrated = { ...BOARD, reviewers: BOARD.reviewers.map(one => ({ ...one, lastSeverities: { minor: 2, unrated: 1 } })) }
  const lines = await drawn(args, unrated, COCKPIT, 82)
  expect(lines.find(line => /^A +37 /.test(line))).toMatch(/ 1\.0k +200$/)
})

// The findings pane tells a review file it has not read from one with no findings,
// names the findings that a count leaves out, and draws the board's error
test('the findings pane says when it has read no review file', async (...args) => {
  const lines = await drawn(args, { reviewers: [], snapshots: [] }, FINDINGS, 82)
  expect(lines).toEqual(['AUTOREVIEW FINDINGS', ' ', 'no review file read'])
})

test('the findings pane says when the review file has no findings', async (...args) => {
  const lines = await drawn(args, { reviewers: [], snapshots: [], statuses: {} }, FINDINGS, 82)
  expect(lines).toEqual(['AUTOREVIEW FINDINGS', ' ', 'no findings'])
})

test('the findings pane names the findings it could not count, without saying it has none', async (...args) => {
  const board = { reviewers: [], snapshots: [], statuses: {}, uncounted: ['A1 has no `- Status:` field under its heading'] }
  const lines = await drawn(args, board, FINDINGS, 82)
  expect(lines).toEqual(['AUTOREVIEW FINDINGS', ' ', 'Left out of a count: A1 has no `- Status:` field under its heading'])
})

test('the findings pane names uncounted findings and draws the error', async (...args) => {
  const failed = { ...BOARD, uncounted: ["A2 has no severity of the list in (category, severity) at the heading's end"], error: { text: 'review does not read', since: now - 6e4 } }
  const lines = await drawn(args, failed, FINDINGS, 82)
  expect(lines).toContain("Left out of a count: A2 has no severity of the list in (category, severity) at the heading's end")
  expect(lines.at(-1)).toStartWith('Error: review does not read since ')
})

// Both tables keep every column, with 0 where it has no findings, and fill 82 columns,
// as the rounds table does, with the spare columns in the label's,
// so that no gap between the columns' names passes two spaces
for (const board of [BOARD, SETTLED]) {
  const name =
    board === BOARD
      ? 'the findings pane fits findings of every status to 82 columns'
      : 'the findings pane shows every column for settled findings'
  test(name, async (...args) => {
    const lines = await drawn(args, board, FINDINGS, 82)
    expect(lines[0]).toBe('AUTOREVIEW FINDINGS')
    // Each letter's or label's row in the findings and categories tables
    for (const label of ['A', 'B', 'C', 'XIG']) {
      expect(lines.filter(line => line.startsWith(`${label} `)).length).toBe(2)
    }
    const categories = lines.find(line => line.startsWith('CATEGORY'))
    // Two spaces at most between the columns' names, and the spare columns in the label's
    expect(categories).toBe('CATEGORY    correct  robust  efficiency  simplify  consistency  style  tests  docs')
    const findings = lines.find(line => line.startsWith('FINDINGS'))
    expect(findings).toBe('FINDINGS   ┊ open  disput  fixed  accept  declin  posted ┊ crit   maj   min ┊  all')
    expect([categories?.length, findings?.length]).toEqual([82, 82])
    expect(Math.max(...lines.map(line => line.length))).toBe(82)
  })
}

test('the agents table gives each agent\'s cost beside its tokens', async (...args) => {
  const lines = await drawn(args, BOARD, COCKPIT, 82)
  expect(lines.find(line => line.startsWith('AGENT'))).toMatch(/ time +in +out +~cost +ctx$/)
  expect(lines.find(line => line.startsWith('DEV'))).toMatch(/ 1\.0k +200 +\$1\.50 +50%$/)
  expect(lines.find(line => line.startsWith('├╴A'))).toMatch(/ 1\.0k +200 +\$1\.50 +34%$/)
  expect(lines.find(line => line.startsWith('total'))).toMatch(/ 4\.0k +800 +\$6\.00$/)
  expect(lines).not.toContain("This session priced a model of no known price at another model's rates.")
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
