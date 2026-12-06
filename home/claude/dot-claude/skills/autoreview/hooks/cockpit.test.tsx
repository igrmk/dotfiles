import { expect, test } from 'claude-code/testing'

// The Cockpit as a review shows it, with three reviewers, this session's row,
// findings of every status, of every severity and of every category,
// and a pause at the 5-hour limit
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

const CASES = [
  { columns: 82, board: BOARD, name: 'the Cockpit draws every table of every status within 82 columns' },
  { columns: 60, board: BOARD, name: 'the Cockpit cuts the snapshots table to a pane of 60 columns' },
  { columns: 82, board: SETTLED, name: 'the Cockpit draws every table of settled findings within 82 columns' },
] as const

for (const { columns, board, name } of CASES) {
  test(name, async ($, on) => {
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('clock.now', () => ({ value: now }))
    on('command.register', (_, e) => ({ value: { command: (e as { name: string }).name } }))
    on('state.get', (_, e) => {
      const key = JSON.stringify(e)
      if (key.includes('"board"')) return { value: { value: { shape: 'board-49', value: board }, version: 1 } }
      if (key.includes('"usage"')) return { value: { value: { shape: 'usage-4', value: USAGE }, version: 1 } }
      return { value: { value: undefined, version: 0 } }
    })
    const ui = await $.ui.mount({
      plugin: 'autoreview', component: 'Pane', requestId: 'autoreview', surface: 'terminal',
      props: {
        title: 'Autoreview Cockpit', isFocused: false, bodyColumns: columns, placement: 'dock',
        scroll: { offset: 0, bodyRows: 60 }, view: {},
      },
    })
    const lines = (await ui.findAll({ type: 'Text' })).map(one => one.text)
    expect(lines[0]).toBe('AUTOREVIEW COCKPIT (PAUSED)')
    for (const header of ['WINDOW', 'AGENT', 'ROUND', 'FINDINGS', 'CATEGORY', 'REPO']) {
      expect(lines.some(line => line.startsWith(header))).toBe(true)
    }
    // Each agent's row in the agents and rounds tables, and each letter's or label's under FINDINGS
    for (const label of ['A', 'B', 'C', 'DEV']) {
      expect(lines.some(line => new RegExp(`^(?:[├└]╴)?${label} `).test(line))).toBe(true)
      expect(lines.some(line => new RegExp(`^${label} +\\d+  `).test(line))).toBe(true)
    }
    for (const label of ['A', 'B', 'C', 'XIG']) {
      expect(lines.some(line => line.startsWith(`${label} `))).toBe(true)
    }
    expect(lines.some(line => line.startsWith('dotfiles'))).toBe(true)
    expect(lines.find(line => line.startsWith('ROUND'))).toBe(
      'ROUND    #  state        at               dur     prev    in   out  crit  maj  min',
    )
    expect(lines.find(line => /^A +37 /.test(line))).toMatch(/ 1\.0k +200 +1 +0 +12$/)
    expect(lines.find(line => line.startsWith('CATEGORY'))).toBe('CATEGORY  corr  rbst  efct  simp  cons  styl  test  docs')
    expect(lines.find(line => line.startsWith('FINDINGS'))).toBe(
      board === SETTLED
        ? 'FINDINGS ┊ fixd  acpt  decl ┊ crit   maj   min ┊  all'
        : 'FINDINGS ┊ open  disp  fixd  acpt  decl  post ┊ crit   maj   min ┊  all',
    )
    if (columns === 82) expect(Math.max(...lines.map(line => line.length))).toBeLessThanOrEqual(columns)
    else expect(lines.find(line => line.startsWith('dotfiles'))!.length).toBeLessThanOrEqual(columns)
    await ui.unmount()
  })
}
