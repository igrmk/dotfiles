import { expect, test } from 'claude-code/testing'

// The Cockpit as a review shows it, with three reviewers, this session's row,
// findings of every status but Dropped, and a pause at the 5-hour limit
const now = Date.parse('2026-12-06T12:00:00Z')
const tokens = { input: 1000, output: 200, cost: 1.5 }
const reviewer = (label: string, status: string) => ({
  label, name: `rw-${label.toLowerCase()}`, status, task: 'verifying', since: now - 6e4,
  roundAt: now - 6e4, roundSince: now - 6e4, startedAt: now - 9e7, model: 'Opus 5.5', effort: 'max',
  rounds: 37, lastRoundAt: now - 1e6, roundMs: 1e5, prevRoundMs: 2e5, totalMs: 9e6,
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

for (const columns of [73, 60]) {
  test(`the Cockpit draws every table within ${columns} columns`, async ($, on) => {
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('clock.now', () => ({ value: now }))
    on('command.register', (_, e) => ({ value: { command: (e as { name: string }).name } }))
    on('state.get', (_, e) => {
      const key = JSON.stringify(e)
      if (key.includes('"board"')) return { value: { value: { shape: 'board-46', value: BOARD }, version: 1 } }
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
    for (const header of ['WINDOW', 'AGENT', 'ROUND', 'FINDINGS', 'REPO']) {
      expect(lines.some(line => line.startsWith(header))).toBe(true)
    }
    for (const label of ['A', 'B', 'C', 'DEV', 'XIG']) {
      expect(lines.filter(line => line.startsWith(`${label} `)).length).toBeGreaterThan(0)
    }
    expect(lines.some(line => line.startsWith('dotfiles'))).toBe(true)
    if (columns === 73) expect(Math.max(...lines.map(line => line.length))).toBeLessThanOrEqual(columns)
    else expect(lines.find(line => line.startsWith('dotfiles'))!.length).toBeLessThanOrEqual(columns)
    await ui.unmount()
  })
}
