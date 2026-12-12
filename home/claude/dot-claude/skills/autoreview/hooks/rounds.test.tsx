import { expect, test } from 'claude-code/testing'
import {
  beforeIn,
  devRoundCount,
  devStateOf,
  forgetStaleTurnIn,
  noteResultIn,
  noteSentIn,
  reviewerRoundCount,
  turnEndIn,
  turnLateIn,
  turnNoteOf,
  turnStartIn,
  withBefore,
} from './register'
import type { Rounds } from './register'

// A reviewer's rounds as the tasks, withdrawals and results the fixing session passes note them
const A = 'aaaaaaa1'
const B = 'bbbbbbb2'
const empty = (): Rounds => ({ reviewers: {}, highest: {} })
const task = (commit: string, skill = 'check-fixes') => `Snapshot ${commit}: run /${skill} on this report.\n/repo: ${commit}`
const withdrawal = (commit: string) => `Withdraw snapshot ${commit}.\n\nDrop the task.`
const finding = (id: string, severity: string) =>
  `### ${id}. A summary\n- Status: open\n- Category: docs\n- Severity: ${severity}\n- Path: home/a.ts:1`
const result = (commit: string, ...findings: string[]) =>
  `Result for snapshot ${commit}.\n\n${findings.length === 0 ? 'Nothing left.' : findings.join('\n\n')}`
const sent = (all: Rounds, text: string, at: number) => noteSentIn(all, 'rw-a', undefined, text, at, false, undefined)
const answered = (all: Rounds, text: string, at: number, isPaused = false) =>
  noteResultIn(all, 'rw-a', undefined, text, at, isPaused)

test('a task starts a round, and its result ends it with its time and its new findings', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major'), finding('A2', 'minor')), 61000)
  expect(all.reviewers['rw-a']).toMatchObject({
    pending: [],
    rounds: 1,
    lastRoundMs: 60000,
    lastSeverities: { major: 1, minor: 1 },
    lastLeft: 2,
    lastSnapshots: [A],
    freedAt: 61000,
  })
  expect(all.highest).toEqual({ A: 2 })
  // The result found something, so its fixing starts
  expect(all.firstResultAt).toBe(61000)
})

test('a result that finds nothing, or comes while the review is paused, starts no fixing', () => {
  for (const [text, isPaused] of [
    [result(A), false],
    [result(A, finding('A1', 'major')), true],
  ] as const) {
    const all = empty()
    sent(all, task(A), 1000)
    answered(all, text, 61000, isPaused)
    expect(all.firstResultAt).toBeUndefined()
  }
})

test('the fixing counts only this session\'s turns since the round\'s first finding', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  // A turn that starts before the first finding counts from that finding
  turnStartIn(all, 50000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnEndIn(all, 71000, 50000)
  expect(all.fixedMs).toBe(10000)
  // The time between turns counts nowhere
  turnStartIn(all, 200000)
  turnEndIn(all, 230000, 200000)
  expect(all.fixedMs).toBe(40000)
  // The next round's start ends the fixing, with the turn under way up to then
  turnStartIn(all, 290000)
  sent(all, task(B), 300000)
  expect([all.lastFixMs, all.firstResultAt, all.fixedMs]).toEqual([50000, undefined, undefined])
  expect([all.reports, all.roundSnapshots]).toEqual([1, [B]])
  // Its turn's end adds nothing to the fixing that ended
  turnEndIn(all, 310000, 290000)
  expect(all.fixedMs).toBeUndefined()
})

test('a turn queued after another counts the other\'s fixing up to its own start', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  // The queued turn starts before the first turn's end is noted
  turnStartIn(all, 130000)
  turnEndIn(all, 150000, 130000)
  expect(all.fixedMs).toBe(50000)
})

test('the task sent after a withdrawal goes on with the withdrawn task\'s round', () => {
  const all = empty()
  sent(all, task(A), 1000)
  sent(all, withdrawal(A), 31000)
  expect(all.reviewers['rw-a']).toMatchObject({ pending: [], rounds: 0, withdrawnAt: 31000 })
  sent(all, task(B), 100000)
  expect(all.reviewers['rw-a']?.pending[0]).toMatchObject({ snapshots: [B], carriedMs: 30000, roundAt: 1000 })
  answered(all, result(B), 160000)
  // 30 s before the withdrawal, and 60 s from the task sent again to its result
  expect(all.reviewers['rw-a']).toMatchObject({ rounds: 1, lastRoundMs: 90000, lastSnapshots: [B] })
})

test('a late result of a withdrawn report ends its round and gives the report back', () => {
  const all = empty()
  sent(all, task(A), 1000)
  expect([all.reports, all.roundIsReport]).toEqual([1, true])
  sent(all, withdrawal(A), 31000)
  expect([all.reports, all.withdrawnReport, all.roundSnapshots]).toEqual([0, [A], undefined])
  // The reviewer finished the task before the withdrawal reached it
  answered(all, result(A), 41000)
  expect(all.reviewers['rw-a']).toMatchObject({ rounds: 1, lastRoundMs: 40000, lastSnapshots: [A] })
  expect(all.reviewers['rw-a']?.carried).toBeUndefined()
  expect([all.reports, all.roundIsReport, all.roundSnapshots]).toEqual([1, true, [A]])
})

test('a result ends the oldest task it names, with the tasks out before it', () => {
  const all = empty()
  sent(all, task(A), 1000)
  sent(all, task(B), 2000)
  answered(all, result(B), 61000)
  expect(all.reviewers['rw-a']).toMatchObject({ pending: [], rounds: 2, lastSnapshots: [B] })
})

test('a late first review at a withdrawn report\'s snapshot gives the report back no more than a check does', () => {
  // B checks the report while A, launched at the same snapshot, reviews it first
  const all = empty()
  noteSentIn(all, 'rw-b', undefined, task(A), 1000, false, undefined)
  noteSentIn(all, 'rw-a', undefined, task(A, 'code-review'), 2000, false, undefined)
  noteSentIn(all, 'rw-b', undefined, withdrawal(A), 31000, false, undefined)
  noteSentIn(all, 'rw-a', undefined, withdrawal(A), 31000, false, undefined)
  expect([all.reports, all.withdrawnReport]).toEqual([0, [A]])
  noteResultIn(all, 'rw-a', undefined, result(A), 41000, false)
  expect(all.reports).toBe(0)
  noteResultIn(all, 'rw-b', undefined, result(A), 42000, false)
  expect(all.reports).toBe(1)
})

test('a withdrawn round and report that nothing went on with yet count as the ones under way', () => {
  const all = empty()
  expect(devRoundCount(all)).toBeUndefined()
  sent(all, task(A), 1000)
  sent(all, withdrawal(A), 31000)
  expect([all.reviewers['rw-a']?.rounds, reviewerRoundCount(all.reviewers['rw-a'])]).toEqual([0, 1])
  expect([all.reports, devRoundCount(all)]).toEqual([0, 1])
  // The task sent again goes on with them, and counts once
  sent(all, task(A), 40000)
  expect([reviewerRoundCount(all.reviewers['rw-a']), devRoundCount(all)]).toEqual([1, 1])
})

test('a fixing that ends keeps the one before it as the previous', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 61000)
  turnEndIn(all, 81000, 61000)
  sent(all, task(B), 90000)
  answered(all, result(B, finding('A2', 'minor')), 120000)
  turnStartIn(all, 120000)
  turnEndIn(all, 150000, 120000)
  sent(all, task(A), 160000)
  expect([all.lastFixMs, all.prevFixMs]).toEqual([30000, 20000])
})

// What DEV's row says, at no task out and no result yet unless given
const devState = (all: Rounds, facts: Partial<Parameters<typeof devStateOf>[1]> = {}) =>
  devStateOf(all, { isTaskOut: false, sentAt: 0, oldestOutAt: Infinity, listenedAt: 0, ...facts })

test('DEV fixes during its turns once the round found something, and listens between them', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  expect(devState(all, { isTaskOut: true, sentAt: 1000, oldestOutAt: 1000 })).toEqual({ state: 'listening', since: 1000 })
  // A turn that starts before the first finding fixes from that finding
  turnStartIn(all, 50000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  expect(devState(all)).toEqual({ state: 'fixing', since: 61000, fixSince: 61000, fixMs: 0 })
  turnEndIn(all, 71000, 50000)
  expect(devState(all, { turnEndedAt: 71000 })).toEqual({ state: 'listening', since: 71000, fixMs: 10000 })
  turnStartIn(all, 200000)
  expect(devState(all)).toEqual({ state: 'fixing', since: 200000, fixSince: 200000, fixMs: 10000 })
  // The next round ends the fixing, after which DEV listens from its last turn's end
  sent(all, task(B), 210000)
  turnEndIn(all, 220000, 200000)
  expect(devState(all, { isTaskOut: true, sentAt: 210000, oldestOutAt: 210000 })).toEqual({
    state: 'listening',
    since: 210000,
  })
  // With a task out, from the later of the round's first task and the oldest task out
  expect(devState(all, { isTaskOut: true, sentAt: 210000, oldestOutAt: 205000 })).toEqual({
    state: 'listening',
    since: 210000,
  })
  expect(devState(all, { isTaskOut: true, sentAt: 210000, oldestOutAt: 215000 })).toEqual({
    state: 'listening',
    since: 215000,
  })
  expect(devState(all, { listenedAt: 220000 })).toEqual({ state: 'listening', since: 220000 })
  expect(devState(all)).toEqual({ state: 'listening' })
})

test('a turn that an earlier process left counts no fixing', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  // This process noted the turn, so it stays
  expect(forgetStaleTurnIn(all, 100000)).toBe(false)
  // A later process noted none, so the turn whose end never came is forgotten
  expect(forgetStaleTurnIn(all, 0)).toBe(true)
  turnStartIn(all, 4 * 3600000)
  turnEndIn(all, 4 * 3600000 + 60000, 4 * 3600000)
  expect(all.fixedMs).toBe(60000)
})

test('a turn that starts before the review is known counts from its own start', () => {
  // A turn an earlier process left, then a restart whose first turn the poll finds already running
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  const restartAt = 9 * 3600000
  // The turn's end, of a turn not noted, forgets the turn this process did not note
  turnEndIn(all, restartAt + 60000, restartAt, 0)
  expect(all.fixedMs).toBe(60000)
})

test('a turn noted late, once the review is known, shows as fixing and counts with a turn queued after it', () => {
  // A turn an earlier process left,
  // then a restart whose first turn starts before the review is known
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  const restartAt = 9 * 3600000
  turnLateIn(all, 0, restartAt)
  expect(devState(all)).toEqual({ state: 'fixing', since: restartAt, fixSince: restartAt, fixMs: 0 })
  // A turn queued after it starts before its end is noted
  turnStartIn(all, restartAt + 300000)
  turnEndIn(all, restartAt + 600000, restartAt + 300000)
  expect(all.fixedMs).toBe(600000)
})

test('the poll forgets a stale turn start between turns, notes late a turn not noted, and keeps a noted one', () => {
  expect([turnNoteOf(false, false), turnNoteOf(false, true)]).toEqual(['forget', 'forget'])
  expect([turnNoteOf(true, false), turnNoteOf(true, true)]).toEqual(['late', 'keep'])
})

test('the end of a noted turn keeps its start', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  turnEndIn(all, 160000, 100000)
  expect(all.fixedMs).toBe(60000)
})

test('the end of a noted turn after a queued turn\'s start counts no time twice', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  // A turn queued after it starts before its end is noted, and then that end comes
  turnStartIn(all, 130000)
  turnEndIn(all, 125000, 100000)
  // The queued turn runs on from its own start
  expect([all.fixedMs, all.turnAt]).toEqual([30000, 130000])
})

test('the end of a noted turn as late as a queued turn\'s start leaves that start', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  // A turn queued after it starts in the same millisecond as its end
  turnStartIn(all, 125000)
  turnEndIn(all, 125000, 100000)
  expect([all.fixedMs, all.turnAt]).toEqual([25000, 125000])
})

test('a turn that ends as it starts counts nothing and leaves no start', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major')), 61000)
  turnStartIn(all, 100000)
  turnEndIn(all, 100000, 100000)
  expect([all.fixedMs, all.turnAt]).toEqual([0, undefined])
})

test('an adopted reviewer\'s row shows its rounds from before until it has its own', () => {
  const before = {
    rounds: 5, ms: 6881395, input: 100, output: 20, cost: 1.5,
    lastMs: 59376, lastAt: 1000000, prevMs: 53366, lastSeverities: {},
  }
  const none = { input: 0, output: 0, cost: 0 }
  type Facts = Parameters<typeof withBefore>[0]
  // Before a round of its own: its last round's time, when it ended, and the one before it
  expect(withBefore({ rounds: 0, totals: none }, before)).toEqual({
    rounds: 5, hasRoundsBefore: true, totalMs: 6881395, totals: { input: 100, output: 20, cost: 1.5 },
    roundMs: 59376, prevRoundMs: 53366, lastRoundAt: 1000000, lastSeverities: {},
  })
  // After its first round: its own, with the last round from before as the one before it
  const first = withBefore<Facts>({ rounds: 1, totals: none, roundMs: 1000, lastRoundAt: 2000000 }, before)
  expect([first.rounds, first.roundMs, first.prevRoundMs, first.lastRoundAt]).toEqual([6, 1000, 59376, 2000000])
  // After its second: its own two
  const second = withBefore<Facts>({ rounds: 2, totals: none, roundMs: 1000, prevRoundMs: 3000 }, before)
  expect([second.roundMs, second.prevRoundMs]).toEqual([1000, 3000])
  expect(withBefore({ rounds: 1, totals: none }, undefined)).toEqual({ rounds: 1, totals: none })
})

test('a launch on a full review with no task out ends the fixing, and one on a check does not', () => {
  for (const [skill, isEnded] of [
    ['check-fixes', false],
    ['code-review', true],
  ] as const) {
    const all = empty()
    sent(all, task(A, 'code-review'), 1000)
    answered(all, result(A, finding('A1', 'major')), 61000)
    // A reviewer adopted, or added, while this session fixes
    const state = { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] } as Parameters<typeof noteSentIn>[6]
    noteSentIn(all, 'rw-b', undefined, task(B, skill), 90000, true, state)
    expect([all.firstResultAt === undefined, all.lastFixMs !== undefined]).toEqual([isEnded, isEnded])
  }
})

test('a state file\'s before gives its last round\'s end and the round before, as numbers only', () => {
  const read = beforeIn({ rounds: 5, ms: 6881395, lastMs: 59376, lastAt: 1000000, prevMs: 53366 })
  expect([read?.lastMs, read?.lastAt, read?.prevMs]).toEqual([59376, 1000000, 53366])
  const odd = beforeIn({ rounds: 5, ms: 1, lastAt: '1000000', prevMs: null })
  expect([odd?.lastAt, odd?.prevMs]).toEqual([undefined, undefined])
})
