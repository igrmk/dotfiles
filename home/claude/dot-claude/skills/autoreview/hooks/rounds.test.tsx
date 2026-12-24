import { expect, test } from 'claude-code/testing'
import {
  devRoundCount,
  devStateOf,
  forgetStaleTurnIn,
  noteResultIn,
  noteSentIn,
  turnEndIn,
  turnLateIn,
  turnNoteOf,
  turnStartIn,
} from './register'
import type { Stats } from './register'

// A reviewer's rounds as the tasks, pauses, drops and results the fixing session passes note them
const A = 'aaaaaaa1'
const B = 'bbbbbbb2'
const [C, D, E, H, P, X, Y] = ['ccccccc3', 'ddddddd4', 'eeeeeee5', '1111111a', 'fffffff6', '0000000b', '9999999c']
const empty = (): Stats => ({ reviewers: {} })
const task = (commit: string, skill = 'check-fixes') => `Snapshot ${commit}: run /${skill} on this report.\n/repo: ${commit}`
const pause = (commit: string, verb = 'Pause') => `${verb} the task at snapshot ${commit}.\n\nStop working on it.`
const finding = (id: string, severity: string) =>
  `### ${id}. A summary\n- Status: open\n- Category: docs\n- Severity: ${severity}\n- Path: home/a.ts:1`
const result = (commit: string, ...findings: string[]) =>
  `Result for snapshot ${commit}.\n\n${findings.length === 0 ? 'Nothing left.' : findings.join('\n\n')}`
const sent = (all: Stats, text: string, at: number) => noteSentIn(all, 'rw-a', undefined, text, at, false, undefined)
const answered = (all: Stats, text: string, at: number, isPaused = false) =>
  noteResultIn(all, 'rw-a', undefined, text, at, isPaused)

test('a task starts a round, and its result ends it with its time and its new findings', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major'), finding('A2', 'minor')), 61000)
  expect(all.reviewers['rw-a']).toMatchObject({
    tasks: [],
    rounds: 1,
    lastRoundMs: 60000,
    lastSeverities: { major: 1, minor: 1 },
    lastLeft: 2,
    lastSnapshots: [A],
    lastResultAt: 61000,
  })
  expect(all.reviewers['rw-a']?.lastFinding).toBe(2)
  // The result found something, so its fixing starts
  expect(all.firstResultAt).toBe(61000)
})

test('a result keeps the IDs of its unrated findings until a result with none', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  answered(all, result(A, finding('A1', 'major'), finding('A2', 'severe')), 61000)
  expect(all.reviewers['rw-a']).toMatchObject({ lastSeverities: { major: 1, unrated: 1 }, lastUnrated: ['A2'] })
  sent(all, task(B), 62000)
  answered(all, result(B, finding('A3', 'minor')), 63000)
  expect(all.reviewers['rw-a']?.lastUnrated).toBeUndefined()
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

test('a result that gives only questions for the user starts no fixing', () => {
  const all = empty()
  sent(all, task(A), 1000)
  noteResultIn(all, 'rw-a', undefined, result(A, finding('B240', 'minor')), 61000, false, new Set(['B240']))
  expect(all.firstResultAt).toBeUndefined()
  sent(all, task(B), 61500)
  noteResultIn(all, 'rw-a', undefined, result(B, finding('B240', 'minor'), finding('B241', 'minor')), 62000, false, new Set(['B240']))
  expect(all.firstResultAt).toBe(62000)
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

test('the task sent after a pause goes on with the paused task\'s round', () => {
  const all = empty()
  sent(all, task(A), 1000)
  sent(all, pause(A), 31000)
  expect(all.reviewers['rw-a']).toMatchObject({ rounds: 1, lastPauseAt: 31000 })
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([{ snapshots: [A], pausedAt: 31000, msBeforePause: 30000, roundAt: 1000 }])
  expect(all.reviewers['rw-a']?.tasks[0]?.start).toBeUndefined()
  sent(all, task(B), 100000)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    { snapshots: [B], at: 100000, taken: [{ snapshots: [A], msBeforePause: 30000, roundAt: 1000 }] },
  ])
  expect(all.reviewers['rw-a']?.tasks[0]?.pausedAt).toBeUndefined()
  answered(all, result(B), 160000)
  // 30 s before the pause, and 60 s from the task sent again to its result
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], rounds: 1, lastRoundMs: 90000, lastSnapshots: [B] })
})

test('a late result of a paused report ends its round and gives the report back', () => {
  const all = empty()
  sent(all, task(A), 1000)
  expect([all.reports, all.roundIsReport]).toEqual([1, true])
  sent(all, pause(A, 'Drop'), 31000)
  expect([all.reports, all.pausedReport, all.roundSnapshots]).toEqual([0, [A], undefined])
  // The reviewer finished the task before the drop reached it
  answered(all, result(A), 41000)
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], rounds: 1, lastRoundMs: 40000, lastSnapshots: [A] })
  expect([all.reports, all.roundIsReport, all.roundSnapshots]).toEqual([1, true, [A]])
})

// Tasks of two checkouts, which may be at one commit:
// those at A and B and at B and B share B, which only the second holds twice
const taskOf = (one: string, other: string) =>
  `Snapshots ${one}, ${other}: run /check-fixes on this report.\n/repo: ${one}\n/other: ${other}`
const pauseOf = (...commits: string[]) => `Pause the task at snapshots ${commits.join(', ')}.\n\nStop working on it.`

test("a late result of another task gives back no paused report whose commits it holds", () => {
  const all = empty()
  sent(all, taskOf(A, B), 1000)
  sent(all, pauseOf(A, B), 2000)
  noteSentIn(all, 'rw-b', undefined, taskOf(B, B), 3000, false, undefined)
  noteSentIn(all, 'rw-b', undefined, pauseOf(B, B), 4000, false, undefined)
  const before = [all.reports, B, B]
  expect([all.reports, ...(all.pausedReport ?? [])]).toEqual(before)
  answered(all, `Result for snapshots ${A}, ${B}.\n\nNothing left.`, 5000)
  expect([all.reports, ...(all.pausedReport ?? [])]).toEqual(before)
  expect(all.roundSnapshots).toBeUndefined()
})

test('a pause of a task leaves one out whose commits it holds', () => {
  const all = empty()
  sent(all, taskOf(B, B), 1000)
  sent(all, taskOf(A, B), 2000)
  sent(all, pauseOf(A, B), 3000)
  expect(all.reviewers['rw-a']?.tasks.map(one => one.pausedAt)).toEqual([undefined, 3000])
})

test('a pause of a task leaves one out at fewer of its commits', () => {
  const all = empty()
  sent(all, task(A), 1000)
  sent(all, taskOf(A, B), 2000)
  sent(all, pauseOf(A, B), 3000)
  expect(all.reviewers['rw-a']?.tasks.map(one => one.pausedAt)).toEqual([undefined, 3000])
})

test('a report at one commit of the round under way starts a round of its own', () => {
  const all = empty()
  sent(all, taskOf(A, B), 1000)
  sent(all, task(A), 2000)
  expect([all.reports, all.roundSnapshots]).toEqual([2, [A]])
})

test('a late result goes to the paused task of just its commits, not to one that holds more', () => {
  const all = empty()
  sent(all, taskOf(A, B), 1000)
  sent(all, task(A), 2000)
  sent(all, pauseOf(A, B), 3000)
  sent(all, pause(A), 3000)
  sent(all, taskOf(C, D), 4000)
  answered(all, result(A, finding('A1', 'minor')), 5000)
  const taken = all.reviewers['rw-a']?.tasks[0]?.taken ?? []
  expect(taken.map(one => [one.snapshots, one.lateFound !== undefined])).toEqual([[[A, B], false], [[A], true]])
})

test('a pause of two tasks at once leaves one out whose commits they hold', () => {
  const all = empty()
  sent(all, taskOf(B, B), 1000)
  sent(all, taskOf(A, B), 2000)
  sent(all, taskOf(C, D), 3000)
  sent(all, pauseOf(A, B, C, D), 4000)
  expect(all.reviewers['rw-a']?.tasks.map(one => one.pausedAt)).toEqual([undefined, 4000, 4000])
})

// The short commit fits both commits of the task, on either side and in either order
for (const [name, given, pause, answer] of [
  ['a pause and a result', ['12345670', '1234567f'], ['1234567', '12345670'],  '1234567, 12345670'],
  ['a task',               ['1234567', '12345670'],  ['12345670', '1234567f'], '1234567f, 12345670'],
] as const) {
  test(`${name} with a short commit that fits two leaves a task at one of them alone`, () => {
    const all = empty()
    sent(all, task('12345670'), 500)
    sent(all, taskOf(given[0], given[1]), 1000)
    sent(all, pauseOf(...pause), 2000)
    expect([all.reports, all.pausedReport]).toEqual([1, [...given]])
    expect(all.reviewers['rw-a']?.tasks.map(one => one.pausedAt)).toEqual([undefined, 2000])
    answered(all, `Result for snapshots ${answer}.\n\nNothing left.`, 3000)
    expect([all.reports, all.pausedReport]).toEqual([2, undefined])
    expect(all.reviewers['rw-a']?.tasks.map(one => one.snapshots)).toEqual([['12345670']])
  })
}

test('a late result that names a commit twice leaves the task that went on and holds it once', () => {
  const all = empty()
  const of = (...commits: string[]) => `Snapshots ${commits.join(', ')}: run /check-fixes on this report.`
  sent(all, of(B, B, C), 1000)
  sent(all, pauseOf(B, B, C), 2000)
  sent(all, of(A, B, C), 3000)
  answered(all, `Result for snapshots ${B}, ${B}.\n\nNothing left.`, 4000)
  expect(all.reviewers['rw-a']?.tasks.map(one => one.snapshots)).toEqual([[A, B, C]])
})

test('a result goes to the task of just its commits, not to one sent before or after it that holds more', () => {
  const both = empty()
  sent(both, taskOf(A, B), 1000)
  sent(both, task(A), 2000)
  answered(both, result(A), 3000)
  expect(both.reviewers['rw-a']?.tasks).toEqual([])
  // The late result of a paused task leaves the one that went on with it
  const late = empty()
  sent(late, task(A), 1000)
  sent(late, pause(A), 2000)
  sent(late, taskOf(A, B), 3000)
  answered(late, result(A), 4000)
  expect(late.reviewers['rw-a']?.tasks.map(one => one.snapshots)).toEqual([[A, B]])
})

// A result that names commits of two tasks out,
// which share the one of a repository that did not change, or one commit of the other task twice
for (const [name, given, answer, left] of [
  ["another task's commit too",       [[A, D], [B, D], [C, D]], [B, D, A],    [[C, D]]],
  ["another task's one commit twice", [[A, C], [B, D]],         [A, C, B, B], [[B, D]]],
] as const) {
  test(`a result that names ${name} ends the newest task that holds the most of its commits`, () => {
    const all = empty()
    for (const [i, [one, other]] of given.entries()) sent(all, taskOf(one, other), 1000 * (i + 1))
    answered(all, `Result for snapshots ${answer.join(', ')}.\n\nNothing left.`, 9000)
    expect(all.reviewers['rw-a']?.tasks.map(one => one.snapshots)).toEqual(left.map(one => [...one]))
  })
}

test("a pause of an earlier round's task that holds the round's commits keeps the report counted", () => {
  const all = empty()
  sent(all, taskOf(A, B), 1000)
  noteSentIn(all, 'rw-b', undefined, taskOf(B, B), 2000, false, undefined)
  sent(all, pauseOf(A, B), 3000)
  expect([all.reports, all.pausedReport, all.roundSnapshots]).toEqual([2, undefined, [B, B]])
})

test('a pause of one reviewer while the review runs keeps the report counted, and a pause of the review takes it back', () => {
  const all = empty()
  for (const name of ['rw-a', 'rw-b']) noteSentIn(all, name, undefined, task(A), 1000, false, undefined)
  const reviewers = [{ name: 'rw-a' }, { name: 'rw-b', paused: true }]
  noteSentIn(all, 'rw-b', undefined, pause(A), 31000, false, { reviewers })
  expect(all.reviewers['rw-b']?.tasks[0]).toMatchObject({ pausedAt: 31000, msBeforePause: 30000 })
  expect([all.reports, all.pausedReport, all.roundSnapshots]).toEqual([1, undefined, [A]])
  // rw-a ends the round, and the next report is the second
  noteResultIn(all, 'rw-a', undefined, result(A), 61000, false)
  noteSentIn(all, 'rw-a', undefined, task(B), 70000, false, undefined)
  expect(devRoundCount(all)).toBe(2)
  // rw-b goes on at the snapshot of the round under way, in which its task starts no round
  noteSentIn(all, 'rw-b', undefined, task(B), 80000, false, { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] })
  expect([devRoundCount(all), all.roundAt, all.reviewers['rw-b']?.rounds]).toEqual([2, 70000, 1])
  // The review pauses while rw-b's mark stays, which takes the report back
  noteSentIn(all, 'rw-a', undefined, pause(B), 90000, false, { paused: 'user', reviewers })
  expect([all.reports, all.pausedReport]).toEqual([1, [B]])
})

const MARKED = { name: 'rw-a', paused: true }
for (const [what, settings] of [
  ['a marked reviewer, by a pause of the review,',                { paused: 'user', reviewers: [MARKED] }],
  ['a marked reviewer, by a pause of the review, beside another', { paused: 'user', reviewers: [MARKED, { name: 'rw-b' }] }],
  ['a reviewer with no mark, while another has one,',             { reviewers: [{ name: 'rw-a' }, { ...MARKED, name: 'rw-b' }] }],
  // As the limit of Codex's plan may mark the last one that runs
  ['a marked reviewer, while no other runs,',                     { reviewers: [MARKED, { ...MARKED, name: 'rw-b' }] }],
] as const) {
  test(`a pause of the report of ${what} takes the report back`, () => {
    const all = empty()
    sent(all, task(A), 1000)
    noteSentIn(all, 'rw-a', undefined, pause(A), 31000, false, { ...settings, reviewers: [...settings.reviewers] })
    expect([all.reports, all.pausedReport]).toEqual([0, [A]])
  })
}

test('a paused first review that goes on at its own snapshot starts no round, nor does the report it then gets', () => {
  const [C, D] = ['ccccccc3', 'ddddddd4']
  const all = empty()
  const send = (name: string, text: string, at: number) => noteSentIn(all, name, undefined, text, at, false, undefined)
  const reviewers = [{ name: 'rw-a' }, { name: 'rw-b', paused: true }]
  for (const name of ['rw-a', 'rw-b']) {
    noteSentIn(all, name, undefined, task(A, 'code-review'), 1000, true, { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] })
  }
  noteSentIn(all, 'rw-b', undefined, pause(A), 2000, false, { reviewers })
  noteResultIn(all, 'rw-a', undefined, result(A), 3000, false)
  // rw-a is two reports on once rw-b goes on
  send('rw-a', task(C), 4000)
  noteResultIn(all, 'rw-a', undefined, result(C), 5000, false)
  send('rw-a', task(D), 6000)
  const before = [2, 6000, [D], [D]]
  const seen = () => [devRoundCount(all), all.roundAt, all.roundSnapshots, all.lastTask?.snapshots]
  expect(seen()).toEqual(before)
  send('rw-b', task(A, 'code-review'), 7000)
  expect(seen()).toEqual(before)
  noteResultIn(all, 'rw-b', undefined, result(A), 8000, false)
  send('rw-b', task(D), 9000)
  expect(seen()).toEqual(before)
  expect(all.reviewers['rw-b']?.rounds).toBe(2)
})

for (const isReviewFirst of [false, true]) {
  const order = isReviewFirst ? 'the review' : 'the report'
  test(`a paused review with a report and a first review out counts the report once, ${order} going on first`, () => {
    const C = 'ccccccc3'
    const all = empty()
    const send = (name: string, text: string, at: number) => noteSentIn(all, name, undefined, text, at, false, undefined)
    send('rw-a', task(B), 1000)
    noteSentIn(all, 'rw-b', undefined, task(B, 'code-review'), 2000, true, { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] })
    for (const name of ['rw-a', 'rw-b']) noteSentIn(all, name, undefined, pause(B), 3000, false, { paused: 'user' })
    expect(devRoundCount(all)).toBe(1)
    // The report goes on at a new snapshot, and the review at its own
    const goingOn = [() => send('rw-a', task(C), 4000), () => send('rw-b', task(B, 'code-review'), 4000)]
    for (const goOn of isReviewFirst ? goingOn.reverse() : goingOn) goOn()
    noteResultIn(all, 'rw-b', undefined, result(B), 5000, false)
    send('rw-b', task(C), 6000)
    expect([devRoundCount(all), all.roundSnapshots, all.lastTask?.snapshots]).toEqual([1, [C], [C]])
  })
}

test('a result ends the oldest task it names, with the tasks out before it', () => {
  const all = empty()
  sent(all, task(A), 1000)
  sent(all, task(B), 2000)
  answered(all, result(B), 61000)
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], rounds: 2, lastSnapshots: [B] })
})

test('a late first review at a paused report\'s snapshot gives the report back no more than a check does', () => {
  // B checks the report while A, launched at the same snapshot, reviews it first
  const all = empty()
  noteSentIn(all, 'rw-b', undefined, task(A), 1000, false, undefined)
  noteSentIn(all, 'rw-a', undefined, task(A, 'code-review'), 2000, false, undefined)
  noteSentIn(all, 'rw-b', undefined, pause(A, 'Drop'), 31000, false, undefined)
  noteSentIn(all, 'rw-a', undefined, pause(A, 'Drop'), 31000, false, undefined)
  expect([all.reports, all.pausedReport]).toEqual([0, [A]])
  noteResultIn(all, 'rw-a', undefined, result(A), 41000, false)
  expect(all.reports).toBe(0)
  noteResultIn(all, 'rw-b', undefined, result(A), 42000, false)
  expect(all.reports).toBe(1)
})

test("a reviewer's paused round and this session's paused report that nothing went on with yet count as the ones under way", () => {
  const all = empty()
  expect(devRoundCount(all)).toBeUndefined()
  sent(all, task(A), 1000)
  sent(all, pause(A, 'Drop'), 31000)
  expect([all.reviewers['rw-a']?.rounds, all.reports, devRoundCount(all)]).toEqual([1, 0, 1])
  // The task sent again goes on with them, and counts once
  sent(all, task(A), 40000)
  expect([all.reviewers['rw-a']?.rounds, devRoundCount(all)]).toEqual([1, 1])
  expect([all.reports, all.pausedReport, all.roundSnapshots, all.roundAt]).toEqual([1, undefined, [A], 40000])
})

test("a full review that goes on from a paused report takes the report's number, so no later round reuses one", () => {
  const all = empty()
  const [C, D] = ['ccccccc3', 'ddddddd4']
  sent(all, task(A), 1000)
  answered(all, result(A), 2000)
  sent(all, task(B), 3000)
  sent(all, pause(B), 4000)
  expect(devRoundCount(all)).toBe(2)
  // The paused report goes again as a full review, as for a reviewer that had a full review paused
  sent(all, task(C, 'code-review'), 5000)
  expect(devRoundCount(all)).toBe(2)
  answered(all, result(C), 6000)
  sent(all, task(D), 7000)
  expect(devRoundCount(all)).toBe(3)
})

test('a pause of the task under way starts the next task out, whose result ends its round alone', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(A), 31000)
  const one = all.reviewers['rw-a']
  expect(one?.tasks).toMatchObject([
    { snapshots: [A], pausedAt: 31000, msBeforePause: 30000, roundAt: 1000 },
    { snapshots: [B], start: { input: 0, output: 0, cost: 0 } },
  ])
  expect([one?.rounds, one?.lastPauseAt]).toEqual([2, 31000])
  // B ran from the pause, and A stays paused
  answered(all, result(B), 61000)
  expect(one).toMatchObject({ rounds: 2, lastRoundMs: 30000, lastSnapshots: [B] })
  expect(one?.tasks).toMatchObject([{ snapshots: [A], pausedAt: 31000 }])
})

test('a pause of a task behind the one under way leaves that one running', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(B), 31000)
  const one = all.reviewers['rw-a']
  expect(one?.tasks).toMatchObject([{ snapshots: [A] }, { snapshots: [B], pausedAt: 31000 }])
  expect([one?.tasks[1]?.msBeforePause, one?.lastPauseAt]).toEqual([undefined, undefined])
  answered(all, result(A), 61000)
  expect(one).toMatchObject({ rounds: 2, lastRoundMs: 60000, lastSnapshots: [A] })
  // The task sent next goes on with the paused one, as a round it counts already
  sent(all, task(B), 70000)
  expect(one?.tasks).toMatchObject([{ snapshots: [B], at: 70000, start: { input: 0, output: 0, cost: 0 } }])
  expect([one?.tasks[0]?.pausedAt, one?.rounds]).toEqual([undefined, 2])
})

test("a pause that names a task's snapshots in several repositories pauses that task", () => {
  const all = empty()
  sent(all, `Snapshots ${A}, ${B}: run /code-review on this report.\n/repo: ${A}\n/other: ${B}`, 1000)
  sent(all, `Pause the task at snapshots ${A}, ${B}.\n\nStop working on it.`, 31000)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([{ snapshots: [A, B], pausedAt: 31000, msBeforePause: 30000 }])
})

test("a paused task's late result in several repositories leaves the task that went on with it, though they share a commit", () => {
  const all = empty()
  const C = 'ccccccc3'
  const check = (one: string, other: string) =>
    `Snapshots ${one}, ${other}: run /check-fixes on this report.\n/repo: ${one}\n/other: ${other}`
  sent(all, check(A, B), 1000)
  sent(all, `Pause the task at snapshots ${A}, ${B}.\n\nStop working on it.`, 2000)
  // The task sent again keeps the snapshot of the repository that did not change
  sent(all, check(A, C), 3000)
  answered(all, `Result for snapshots ${A}, ${B}.\n\n${finding('A1', 'minor')}`, 4000)
  const one = all.reviewers['rw-a']
  expect(one?.tasks.map(task => task.snapshots)).toEqual([[A, C]])
  answered(all, `Result for snapshots ${A}, ${C}.\n\n${finding('A2', 'major')}`, 9000)
  expect(one).toMatchObject({
    tasks: [],
    lastResultAt: 9000,
    lastSnapshots: [A, C],
    lastSeverities: { minor: 1, major: 1 },
  })
})

test("a paused task's late result in several repositories goes to its own record, not to another's that shares a commit", () => {
  const all = empty()
  const [A0, A2] = ['aaaaaaa0', 'aaaaaaa2']
  const check = (one: string, other: string) =>
    `Snapshots ${one}, ${other}: run /check-fixes on this report.\n/repo: ${one}\n/other: ${other}`
  // Two tasks share the snapshot of the repository that did not change,
  // and a third goes on with both
  sent(all, check(A0, B), 1000)
  sent(all, check(A, B), 1500)
  sent(all, `Pause the task at snapshots ${A0}, ${B}.\n\nStop working on it.`, 2000)
  sent(all, `Pause the task at snapshots ${A}, ${B}.\n\nStop working on it.`, 2000)
  sent(all, check(A2, B), 3000)
  answered(all, `Result for snapshots ${A}, ${B}.\n\n${finding('A1', 'minor')}`, 4000)
  const records = all.reviewers['rw-a']?.tasks[0]?.taken ?? []
  expect(records.map(record => [record.snapshots, record.lateFound])).toEqual([
    [[A0, B], undefined],
    [[A, B], { found: { minor: 1 }, unrated: [] }],
  ])
})

test('a task sent while two are paused goes on with both, each keeping its own record, as the newest task sent', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(A), 31000)
  sent(all, pause(B), 31000)
  const one = all.reviewers['rw-a']
  expect(one?.tasks.map(task => task.pausedAt)).toEqual([31000, 31000])
  const C = 'ccccccc3'
  sent(all, task(C), 40000)
  expect(one?.tasks).toMatchObject([
    {
      snapshots: [C],
      at: 40000,
      taken: [
        { snapshots: [A], at: 1000, roundAt: 1000, msBeforePause: 30000 },
        { snapshots: [B], at: 2000, roundAt: 31000, msBeforePause: 0 },
      ],
    },
  ])
  expect([one?.tasks.length, one?.tasks[0]?.pausedAt, one?.tasks[0]?.msBeforePause]).toEqual([1, undefined, undefined])
  expect(one?.rounds).toBe(2)
})

test("a paused round's tokens count from its start on, and its late result starts the next task out", () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 10, cost: 1, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  // Sent again after its pause, it goes on with what A spent before the pause and from the pause on
  sentBy(task(A, 'code-review'), 1000)
  spend(120)
  sentBy(pause(A), 31000)
  spend(150)
  sentBy(task(B), 40000)
  expect(all.reviewers['rw-a']?.tasks[0]).toMatchObject({
    start: { input: 120, output: 10, cost: 1 },
    taken: [{ snapshots: [A], spentBeforePause: { input: 20, output: 0, cost: 0 } }],
  })
  // Paused again with a task behind it, which starts then,
  // and its late result starts that task anew
  sentBy(task(A), 41000)
  sentBy(pause(B), 50000)
  expect(all.reviewers['rw-a']?.tasks[1]?.start).toEqual({ input: 150, output: 10, cost: 1 })
  spend(170)
  noteResultIn(all, 'rw-a', 'a1', result(B), 55000, false)
  expect(all.reviewers['rw-a']?.lastRoundTotal).toEqual({ input: 70, output: 0, cost: 0 })
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([{ snapshots: [A], start: { input: 170, output: 10, cost: 1 } }])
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
const devState = (all: Stats, facts: Partial<Parameters<typeof devStateOf>[1]> = {}) =>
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

test('a launch on a full review with no task out ends the fixing, and one on a check does not', () => {
  for (const [skill, isEnded] of [
    ['check-fixes', false],
    ['code-review', true],
  ] as const) {
    const all = empty()
    sent(all, task(A, 'code-review'), 1000)
    answered(all, result(A, finding('A1', 'major')), 61000)
    // A reviewer adopted, or added, while this session fixes
    const settings = { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] } as Parameters<typeof noteSentIn>[6]
    noteSentIn(all, 'rw-b', undefined, task(B, skill), 90000, true, settings)
    expect([all.firstResultAt === undefined, all.lastFixMs !== undefined]).toEqual([isEnded, isEnded])
  }
})

test('the end of a turn stays in the stats, for the DEV row to listen from after a reload', () => {
  const all = empty()
  turnStartIn(all, 1000)
  turnEndIn(all, 5000, 1000)
  expect(all.turnEndAt).toBe(5000)
})

test('a task sent while two are paused takes in both rounds, which no later round counts again', () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  const C = 'ccccccc3'
  const D = 'ddddddd4'
  // Two tasks paused one after the other, the second starting at the first one's pause
  sentBy(task(A, 'code-review'), 1000)
  sentBy(task(B), 2000)
  spend(200)
  sentBy(pause(A), 3000)
  spend(300)
  sentBy(pause(B), 4000)
  // C goes on with both, from the first one's start, with the time each ran before its pause
  sentBy(task(C), 5000)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    {
      snapshots: [C],
      taken: [
        { snapshots: [A], roundAt: 1000, msBeforePause: 2000 },
        { snapshots: [B], roundAt: 3000, msBeforePause: 1000 },
      ],
    },
  ])
  spend(400)
  noteResultIn(all, 'rw-a', 'a1', result(C), 6000, false)
  expect(all.reviewers['rw-a']?.lastRoundTotal?.input).toBe(300)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(4000)
  // D starts a round of its own, which counts only what it spends
  spend(450)
  sentBy(task(D), 7000)
  spend(500)
  noteResultIn(all, 'rw-a', 'a1', result(D), 8000, false)
  expect(all.reviewers['rw-a']?.lastRoundTotal?.input).toBe(50)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(1000)
  expect(all.reviewers['rw-a']?.totalMs).toBe(5000)
})

test('a task sent goes on with the round of a paused task that ran, not of one paused while queued', () => {
  const M = 60000
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at * M, false, undefined)
  const resultBy = (text: string, at: number) => noteResultIn(all, 'rw-a', 'a1', text, at * M, false)
  const C = 'ccccccc3'
  const D = 'ddddddd4'
  // A runs from minute 100, B and C queue behind it, and a pause names B alone
  sentBy(task(A, 'code-review'), 100)
  sentBy(task(B), 110)
  sentBy(task(C), 120)
  sentBy(pause(B), 130)
  // A's result starts C, which runs 30 minutes before its pause
  spend(200)
  resultBy(result(A), 140)
  spend(605)
  sentBy(pause(C), 170)
  // D goes on with both, in C's round, which began at A's result, with what C ran and spent
  sentBy(task(D), 200)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    {
      snapshots: [D],
      start: { input: 605 },
      taken: [
        { snapshots: [B] },
        { snapshots: [C], roundAt: 140 * M, msBeforePause: 30 * M, spentBeforePause: { input: 405 } },
      ],
    },
  ])
  spend(655)
  resultBy(result(D), 220)
  expect(all.reviewers['rw-a']).toMatchObject({
    lastRoundMs: 50 * M,
    totalMs: 90 * M,
    lastRoundTotal: { input: 455 },
  })
})

test("a paused task's late result after a task went on with it counts in that task's round, without ending it", () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  const resultBy = (text: string, at: number) => noteResultIn(all, 'rw-a', 'a1', text, at, false)
  const C = 'ccccccc3'
  // A runs from 1000 to its pause at 3000, and B, queued behind it, from then to its pause at 4000
  sentBy(task(A, 'code-review'), 1000)
  sentBy(task(B), 2000)
  spend(200)
  sentBy(pause(A), 3000)
  spend(300)
  sentBy(pause(B), 4000)
  // C goes on with both, and A's result comes after it, as when the user resumed before it came
  sentBy(task(C), 5000)
  spend(350)
  resultBy(result(A, finding('A9', 'major'), finding('A10', 'severe')), 5500)
  const one = all.reviewers['rw-a']
  expect(one?.tasks.map(task => task.snapshots)).toEqual([[C]])
  expect([one?.lastResultAt, one?.rounds, all.firstResultAt]).toEqual([5500, 2, 5500])
  // C's result ends the round, with the time and tokens of all three,
  // as the reviewer was on A till its result, and the findings of both results
  spend(400)
  resultBy(result(C, finding('A11', 'minor')), 6000)
  expect(one).toMatchObject({
    tasks: [],
    lastRoundMs: 5000,
    totalMs: 5000,
    lastRoundTotal: { input: 300 },
    lastSeverities: { major: 1, unrated: 1, minor: 1 },
    lastUnrated: ['A10'],
  })
})

test('a task that goes on with a paused task that went on with others counts the late results of all of them', () => {
  const all = empty()
  const C = 'ccccccc3'
  const D = 'ddddddd4'
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(A), 3000)
  sent(all, pause(B), 4000)
  // C goes on with A and B, A's result comes, and C is paused before D goes on with it
  sent(all, task(C), 5000)
  answered(all, result(A, finding('A9', 'major')), 5500)
  sent(all, pause(C), 6000)
  sent(all, task(D), 7000)
  // B's result comes late too, and D's result ends the round with the findings of all three
  answered(all, result(B, finding('A10', 'minor')), 7500)
  answered(all, result(D, finding('A11', 'minor')), 8000)
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], lastSeverities: { major: 1, minor: 2 } })
})

test('a task that goes on with two paused tasks that each went on with others counts the late results of both', () => {
  const all = empty()
  const [C, D, E, F] = ['ccccccc3', 'ddddddd4', 'eeeeeee5', 'fffffff6']
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(A), 3000)
  sent(all, pause(B), 4000)
  // C goes on with A and B, and E, queued behind C, with D, dropped while queued
  sent(all, task(C), 5000)
  sent(all, task(D), 5100)
  sent(all, pause(D, 'Drop'), 5200)
  sent(all, task(E), 5300)
  // A's result counts in C's round, and D's in E's
  answered(all, result(A, finding('A9', 'major')), 5500)
  answered(all, result(D, finding('A10', 'minor')), 5600)
  // F goes on with C and E, paused at once,
  // and its result ends the round with the findings of all three
  sent(all, pause(C), 6000)
  sent(all, pause(E), 6000)
  sent(all, task(F), 7000)
  answered(all, result(F, finding('A11', 'minor')), 8000)
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], lastSeverities: { major: 1, minor: 2 } })
})

test("a task queued behind another takes in a dropped task's time and tokens, and those to its late result", () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  const resultBy = (text: string, at: number) => noteResultIn(all, 'rw-a', 'a1', text, at, false)
  const [X, C] = [B, 'ccccccc3']
  // A runs from 1000 to its drop at 3000, and X, queued since 2000, runs from then
  sentBy(task(A, 'code-review'), 1000)
  sentBy(task(X), 2000)
  spend(200)
  sentBy(pause(A, 'Drop'), 3000)
  // C goes on with A behind X, and A's result shows the reviewer was on A, not X, till it came
  sentBy(task(C), 4000)
  spend(250)
  resultBy(result(A, finding('A9', 'major')), 4500)
  const one = all.reviewers['rw-a']
  expect(one?.tasks).toMatchObject([
    { snapshots: [X], start: { input: 250 } },
    {
      snapshots: [C],
      taken: [{ snapshots: [A], roundAt: 1000, msBeforePause: 3500, spentBeforePause: { input: 150 } }],
    },
  ])
  spend(300)
  resultBy(result(X), 5000)
  expect(one).toMatchObject({ lastRoundMs: 500, lastRoundTotal: { input: 50 } })
  spend(400)
  resultBy(result(C, finding('A10', 'minor')), 6000)
  expect(one).toMatchObject({
    tasks: [],
    lastRoundMs: 4500,
    totalMs: 5000,
    lastRoundTotal: { input: 250 },
    lastSeverities: { major: 1, minor: 1 },
  })
})

test("a paused task's late result counts its time since the pause, though no task was out then", () => {
  const M = 60000
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at * M, false, undefined)
  const resultBy = (text: string, at: number) => noteResultIn(all, 'rw-a', 'a1', text, at * M, false)
  const C = 'ccccccc3'
  // A runs from 400 with B queued, a pause names both at 430, and C goes on with both at 500
  sentBy(task(A, 'code-review'), 400)
  sentBy(task(B), 410)
  spend(200)
  sentBy(`Pause the task at snapshots ${A}, ${B}.\n\nStop working on it.`, 430)
  spend(300)
  sentBy(task(C), 500)
  // A's result at 501 shows the reviewer was on A till then, as one at 499 would
  resultBy(result(A), 501)
  spend(400)
  resultBy(result(C), 520)
  expect(all.reviewers['rw-a']).toMatchObject({
    lastRoundMs: 120 * M,
    totalMs: 120 * M,
    lastRoundTotal: { input: 300 },
  })
})

test("a late result of a task paused while queued gives the task that went on with it its round's start", () => {
  const M = 60000
  const all = empty()
  const [Y, C] = ['ddddddd4', 'ccccccc3']
  // Y runs from 390 with A queued from 400, a pause names A at 430, and Y's result comes at 440
  sent(all, task(Y, 'code-review'), 390 * M)
  sent(all, task(A), 400 * M)
  sent(all, pause(A), 430 * M)
  answered(all, result(Y), 440 * M)
  // Y's result left no task out, so the reviewer was idle till C woke it, going on with A at 500,
  // and A's result at 505 shows the reviewer was on A since then
  sent(all, task(C), 500 * M)
  answered(all, result(A), 505 * M)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    { snapshots: [C], taken: [{ snapshots: [A], roundAt: 500 * M, msBeforePause: 5 * M }] },
  ])
  answered(all, result(C), 520 * M)
  expect(all.reviewers['rw-a']).toMatchObject({ lastRoundMs: 20 * M, totalMs: 70 * M })
})

test("a late result before any task ended counts from the first task's start", () => {
  const M = 60000
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at * M, false, undefined)
  const resultBy = (text: string, at: number) => noteResultIn(all, 'rw-a', 'a1', text, at * M, false)
  const [U, H] = ['ddddddd4', 'ccccccc3']
  // U runs from 100 with A queued, a pause names A, and H goes on with A behind U
  sentBy(task(U, 'code-review'), 100)
  sentBy(task(A), 110)
  sentBy(pause(A), 120)
  sentBy(task(H), 130)
  spend(200)
  resultBy(result(A), 140)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    { snapshots: [U], start: { input: 200 } },
    {
      snapshots: [H],
      taken: [{ snapshots: [A], roundAt: 100 * M, msBeforePause: 40 * M, spentBeforePause: { input: 100 } }],
    },
  ])
  resultBy(result(U), 150)
  resultBy(result(H), 160)
  expect(all.reviewers['rw-a']).toMatchObject({ lastRoundMs: 50 * M, totalMs: 60 * M })
})

test("a paused task's own late result counts what the paused tasks after it ran, as they had not run", () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  const resultBy = (text: string, at: number) => noteResultIn(all, 'rw-a', 'a1', text, at, false)
  const C = 'ccccccc3'
  // A runs from 1000 to its pause at 3000, and B, queued behind it, from then to its pause at 4000
  sentBy(task(A, 'code-review'), 1000)
  sentBy(task(B), 2000)
  spend(200)
  sentBy(pause(A), 3000)
  spend(300)
  sentBy(pause(B), 4000)
  // A's result shows the reviewer was on A till it came, so B's round has not begun
  spend(350)
  resultBy(result(A), 4900)
  const one = all.reviewers['rw-a']
  expect(one).toMatchObject({ lastRoundMs: 3900, lastRoundTotal: { input: 250 } })
  expect(one?.tasks.map(task => [task.roundAt, task.msBeforePause, task.spentBeforePause])).toEqual([
    [undefined, undefined, undefined],
  ])
  // C goes on with B, and its round counts only what it ran and spent
  sentBy(task(C), 5000)
  spend(400)
  resultBy(result(C), 6000)
  expect(one).toMatchObject({ lastRoundMs: 1000, totalMs: 4900, lastRoundTotal: { input: 50 } })
})

test("a paused task's late result and another's own result count no span twice", () => {
  const M = 60000
  const all = empty()
  const [P, H] = [B, 'ccccccc3']
  // A runs from 100 with P queued, A's pause starts P,
  // H goes on with A behind P, and P's pause starts H
  sent(all, task(A, 'code-review'), 100 * M)
  sent(all, task(P), 110 * M)
  sent(all, pause(A), 120 * M)
  sent(all, task(H), 130 * M)
  sent(all, pause(P), 140 * M)
  // A's late result, then P's own, which P finished before its pause reached it, then H's
  // A's result shows the reviewer was on A till 150, so P ran from then to its own result
  answered(all, result(A), 150 * M)
  answered(all, result(P), 160 * M)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(10 * M)
  answered(all, result(H), 180 * M)
  expect(all.reviewers['rw-a']).toMatchObject({ lastRoundMs: 70 * M, totalMs: 80 * M })
})

test("a dropped task's own late result ends its round with the late results it took in", () => {
  const all = empty()
  const C = 'ccccccc3'
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(A), 3000)
  sent(all, pause(B), 4000)
  // C goes on with A and B and is dropped, then A's result comes, and C's own
  sent(all, task(C), 5000)
  sent(all, pause(C, 'Drop'), 5500)
  answered(all, result(A, finding('A9', 'major')), 5800)
  answered(all, result(C, finding('A10', 'minor')), 6000)
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], lastRoundMs: 5000, lastSeverities: { major: 1, minor: 1 } })
})

test('a result that ends several tasks counts the late results that each of them took in', () => {
  const all = empty()
  const [C, D] = ['ccccccc3', 'ddddddd4']
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, pause(A), 3000)
  sent(all, pause(B), 4000)
  // C goes on with A and B, D queues behind it, A's result comes, and D's result ends C and D
  sent(all, task(C), 5000)
  sent(all, task(D), 5200)
  answered(all, result(A, finding('A9', 'major')), 5500)
  answered(all, result(D, finding('A10', 'minor')), 6000)
  expect(all.reviewers['rw-a']).toMatchObject({ tasks: [], lastRoundMs: 5000, lastSeverities: { major: 1, minor: 1 } })
})

test("a paused task's late result answers its snapshot, so a report at the round's snapshot starts no round", () => {
  const all = empty()
  const C = 'ccccccc3'
  sent(all, task(A, 'code-review'), 1000)
  sent(all, pause(A), 2000)
  // C, at a new snapshot, starts a round and goes on with A, whose result comes after it
  sent(all, task(C, 'code-review'), 3000)
  answered(all, result(A, finding('A9', 'major')), 3500)
  sent(all, task(C), 4000)
  expect([all.reports, all.roundAt]).toEqual([undefined, 3000])
})

test('a task that goes on with two paused tasks holding rounds takes the earlier round', () => {
  const all = empty()
  const [X, C, D] = [B, 'ccccccc3', 'ddddddd4']
  // A runs from 1000 to its drop at 3000, X, queued since 2000, runs from then,
  // and C goes on with A behind X
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(X), 2000)
  sent(all, pause(A, 'Drop'), 3000)
  sent(all, task(C), 4000)
  // X is paused, C runs on from then to its pause, and D goes on with both, each with its own run
  sent(all, pause(X), 5000)
  sent(all, pause(C), 6000)
  sent(all, task(D), 7000)
  const taken = all.reviewers['rw-a']?.tasks[0]?.taken ?? []
  expect(taken.map(task => [task.snapshots[0], task.roundAt, task.msBeforePause])).toEqual([
    [X, 3000, 2000],
    [C, 5000, 1000],
    [A, 1000, 2000],
  ])
  answered(all, result(D), 8000)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(6000)
})

test('a task that went on with two paused tasks and was paused itself keeps their round at the next resume', () => {
  const all = empty()
  const C = 'ccccccc3'
  const D = 'ddddddd4'
  const E = 'eeeeeee5'
  // A runs 300 ms before it and B, queued behind it, are paused at once
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 1100)
  sent(all, pause(A), 1300)
  sent(all, pause(B), 1300)
  // C goes on with both and runs 200 ms before its own pause, D goes on with C and runs 200 ms
  sent(all, task(C), 2000)
  sent(all, pause(C), 2200)
  sent(all, task(D), 3000)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    {
      snapshots: [D],
      taken: [
        { snapshots: [C], roundAt: 2000, msBeforePause: 200 },
        { snapshots: [A], roundAt: 1000, msBeforePause: 300 },
        { snapshots: [B], msBeforePause: 0 },
      ],
    },
  ])
  answered(all, result(D), 3200)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(700)
  sent(all, task(E), 4000)
  answered(all, result(E), 4200)
  expect(all.reviewers['rw-a']?.totalMs).toBe(900)
})

test("a task paused twice keeps its round's start and adds its time before each pause", () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  sent(all, pause(A), 11000)
  sent(all, task(B), 20000)
  sent(all, pause(B), 25000)
  expect(all.reviewers['rw-a']?.tasks).toMatchObject([
    {
      snapshots: [B],
      roundAt: 20000,
      msBeforePause: 5000,
      taken: [{ snapshots: [A], roundAt: 1000, msBeforePause: 10000 }],
    },
  ])
  const C = 'ccccccc3'
  sent(all, task(C), 30000)
  answered(all, result(C), 40000)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(25000)
})

test('a pause that names two tasks pauses both', () => {
  const all = empty()
  sent(all, task(A, 'code-review'), 1000)
  sent(all, task(B), 2000)
  sent(all, `Pause the task at snapshots ${A}, ${B}.\n\nStop working on it.`, 3000)
  expect(all.reviewers['rw-a']?.tasks.map(task => task.pausedAt)).toEqual([3000, 3000])
})

test("only the first task out starts its round's tokens at its send, and the next one at the result", () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  sentBy(task(A, 'code-review'), 1000)
  Object.assign(all.agents?.a1 ?? {}, { input: 150 })
  sentBy(task(B), 2000)
  expect(all.reviewers['rw-a']?.tasks.map(task => task.start?.input)).toEqual([100, undefined])
  Object.assign(all.agents?.a1 ?? {}, { input: 180 })
  noteResultIn(all, 'rw-a', 'a1', result(A), 3000, false)
  expect(all.reviewers['rw-a']?.tasks.map(task => task.start?.input)).toEqual([180])
})

test('a result starts the next task out, past a paused task before it, whose round then counts its tokens', () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
  const sentBy = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  const Z = 'ddddddd4'
  // A is under way with B and Z queued behind it, and a pause names B alone
  sentBy(task(A, 'code-review'), 1000)
  sentBy(task(B), 2000)
  sentBy(task(Z), 3000)
  sentBy(pause(B), 3500)
  spend(200)
  noteResultIn(all, 'rw-a', 'a1', result(A), 4000, false)
  spend(500)
  noteResultIn(all, 'rw-a', 'a1', result(Z), 5000, false)
  expect(all.reviewers['rw-a']).toMatchObject({ lastRoundMs: 1000, lastRoundTotal: { input: 300 } })
})

test("a result of a task with no token start leaves no tokens of an earlier round as its round's", () => {
  const all: Stats = {
    reviewers: {
      'rw-a': { tasks: [{ snapshots: [A], kind: 'verifying', at: 1000 }], rounds: 1, lastRoundTotal: { input: 5, output: 0, cost: 0 } },
    },
  }
  answered(all, result(A), 2000)
  expect(all.reviewers['rw-a']?.lastRoundTotal).toBeUndefined()
  // A late result of a paused task with no token start, as a queued one that a pause named
  all.reviewers['rw-a'] = {
    tasks: [{ snapshots: [B], kind: 'verifying', at: 3000, pausedAt: 4000 }],
    rounds: 2,
    lastRoundTotal: { input: 5, output: 0, cost: 0 },
  }
  answered(all, result(B), 5000)
  expect(all.reviewers['rw-a']?.lastRoundTotal).toBeUndefined()
})

test("a launch with an old agent's live context goes on with its paused task's round, tokens included", () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  noteSentIn(all, 'rw-a', 'a1', task(A), 1000, false, undefined)
  Object.assign(all.agents?.a1 ?? {}, { input: 1100 })
  noteSentIn(all, 'rw-a', 'a1', pause(A), 31000, false, undefined)
  noteSentIn(all, 'rw-a', 'b1', task(B), 40000, true, { reviewers: [{ name: 'rw-a', agent: 'a1' }] }, 'a1')
  ;(all.agents ??= {}).b1 = { input: 200, output: 0, cost: 0, parent: '' }
  noteResultIn(all, 'rw-a', 'b1', result(B), 60000, false)
  expect(all.reviewers['rw-a']?.lastRoundTotal?.input).toBe(1200)
  expect(all.reviewers['rw-a']?.lastRoundMs).toBe(50000)
})

test("a launch with an old agent's live context under the old one's name keeps its rounds and takes its tree", () => {
  const all: Stats = {
    reviewers: { 'rw-a': { tasks: [], rounds: 5 } },
    agents: { a1: { input: 100, output: 20, cost: 1, parent: '' }, a2: { input: 0, output: 0, cost: 0, parent: '' } },
  }
  noteSentIn(all, 'rw-a', 'a2', task(A), 2000, true, { reviewers: [{ name: 'rw-a', agent: 'a1' }] }, 'a1')
  expect(all.agents?.a1?.parent).toBe('a2')
  expect(all.reviewers['rw-a']?.rounds).toBe(6)
  expect(all.reviewers['rw-a']?.tasks[0]?.start).toEqual({ input: 100, output: 20, cost: 1 })
})

// Reviewers' probes of the rounds' time and tokens,
// each with the figures of a reviewer that works its tasks one at a time, in order,
// so that a result shows the reviewer was on its task till then.
// A step is when it went, in the unit given, what the reviewer's tree had spent by then,
// and its message.
type Step = [number, number, string]

// Play the steps to rw-a and return each round a result ended,
// as its time in the unit and its input tokens
function play(
  steps: Step[],
  unit: number,
  all: Stats = { reviewers: {}, agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } } },
) {
  const rounds: [number, number | undefined][] = []
  for (const [at, input, text] of steps) {
    Object.assign(all.agents?.a1 ?? {}, { input })
    if (!text.startsWith('Result')) noteSentIn(all, 'rw-a', 'a1', text, at * unit, false, undefined)
    else {
      const held = all.reviewers['rw-a']?.tasks.length ?? 0
      noteResultIn(all, 'rw-a', 'a1', text, at * unit, false)
      const one = all.reviewers['rw-a']
      if ((one?.tasks.length ?? 0) < held) rounds.push([(one?.lastRoundMs ?? 0) / unit, one?.lastRoundTotal?.input])
    }
  }
  return rounds
}
const M = 60000
// The tree's input tokens at a minute, rising by 10 a minute from 100 at minute 100
const t = (minute: number) => (minute - 100) * 10 + 100

test("a paused task's late result takes the run of a paused task sent after it, whose own result comes next", () => {
  // A runs from 100 with P queued, A's pause starts P,
  // H goes on with A behind P, and P's pause starts H
  const start: Step[] = [
    [100, t(100), task(A, 'code-review')],
    [110, t(110), task(P)],
    [120, t(120), pause(A)],
    [130, t(130), task(H)],
    [140, t(140), pause(P)],
    [150, t(150), result(A)],
  ]
  expect(play([...start, [160, t(160), result(P)], [180, t(180), result(H)]], M)).toEqual([
    [10, 100],
    [70, 700],
  ])
  // With no result of P, H counts A's run, and Y, which goes on with P, its own
  expect(play([...start, [180, t(180), result(H)], [190, t(190), task(Y)], [200, t(200), result(Y)]], M)).toEqual([
    [80, 800],
    [10, 100],
  ])
})

test("a paused task's own late result takes the run of a paused task sent after it", () => {
  expect(
    play(
      [
        [100, t(100), task(A, 'code-review')],
        [110, t(110), task(P)],
        [120, t(120), pause(A)],
        [140, t(140), pause(P)],
        [150, t(150), result(A)],
        [160, t(160), result(P)],
        [165, t(165), task(H)],
        [180, t(180), result(H)],
      ],
      M,
    ),
  ).toEqual([
    [50, 500],
    [10, 100],
    [15, 150],
  ])
})

for (const [label, pauses] of [
  ['the task under way first', [pause(A), pause(P)]],
  ['the queued task first', [pause(P), pause(A)]],
  ['both in one message', [pauseOf(A, P)]],
] as const) {
  test(`the late results of two tasks a pause names, ${label}, count in the round that took both in`, () => {
    const steps: Step[] = [
      [100, t(100), task(A, 'code-review')],
      [110, t(110), task(P)],
      ...pauses.map((text): Step => [120, t(120), text]),
      [130, t(130), task(H)],
      [150, t(150), result(A)],
      [160, t(160), result(P)],
      [180, t(180), result(H)],
    ]
    expect(play(steps, M)).toEqual([[80, 800]])
  })
}

test("a paused task's own late result leaves a paused task sent after it the round it took in", () => {
  // A runs from 0 and is paused, so X runs, C goes on with A behind X,
  // X is paused, so C runs, and C is paused
  const start: Step[] = [
    [0, 0, task(A, 'code-review')],
    [10, 100, task(X)],
    [30, 300, pause(A)],
    [40, 400, task(C)],
    [50, 500, pause(X)],
  ]
  expect(
    play(
      [...start, [60, 600, pause(C)], [70, 700, result(X)], [80, 800, task(D)], [90, 900, result(D)]],
      M,
    ),
  ).toEqual([
    [40, 400],
    // X's result left no task out, so D's round counts neither the time nor the tokens till D came
    [40, 400],
  ])
  // With C left running, X's result starts C anew, and C keeps A's round
  expect(play([...start, [70, 700, result(X)], [90, 900, result(C)]], M)).toEqual([
    [40, 400],
    [50, 500],
  ])
})

test("a paused task's own late result after a result of the task behind it counts from that result", () => {
  const steps: Step[] = [
    [400, 100, task(A)],
    [410, 150, task(B)],
    [430, 200, pause(A)],
    [450, 300, result(B)],
    [460, 350, result(A)],
  ]
  expect(play(steps, M)).toEqual([
    [20, 100],
    [40, 150],
  ])
})

test('a stats file from before paused tasks kept their runs apart loads and counts their time', () => {
  const all: Stats = {
    reviewers: {
      'rw-a': {
        tasks: [
          {
            snapshots: [A],
            kind: 'verifying',
            at: 400 * M,
            start: { input: 100, output: 0, cost: 0 },
            roundAt: 400 * M,
            msBeforePause: 30 * M,
            pausedAt: 430 * M,
          },
        ],
        rounds: 1,
        startedAt: 400 * M,
        lastPauseAt: 430 * M,
      },
    },
    agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } },
  }
  ;(all.reviewers['rw-a']?.tasks[0] as Record<string, unknown>).pausedSnapshots = [B]
  expect(
    play(
      [
        [500, 500, task(C)],
        [520, 600, result(C)],
      ],
      M,
      all,
    ),
  ).toEqual([[50, 100]])
})

test('a pause of a task out from a stats file of before the records keeps what that task took in', () => {
  // C went on with paused tasks, and holds what they ran and spent as its own:
  // 3000 ms and 200 tokens
  const all: Stats = {
    reviewers: {
      'rw-a': {
        tasks: [
          {
            snapshots: [C],
            kind: 'verifying',
            at: 5000,
            start: { input: 300, output: 0, cost: 0 },
            roundAt: 1000,
            msBeforePause: 3000,
            spentBeforePause: { input: 200, output: 0, cost: 0 },
          },
        ],
        rounds: 2,
        startedAt: 1000,
        lastPauseAt: 4000,
        freeTotal: { input: 300, output: 0, cost: 0 },
      },
    },
    agents: { a1: { input: 400, output: 0, cost: 0, parent: '' } },
  }
  const steps: Step[] = [
    [5500, 400, pause(C)],
    [6000, 400, task(E)],
    [7000, 450, result(E)],
  ]
  expect(play(steps, 1, all)).toEqual([[4500, 350]])
})

test("a paused task's own result before any other result counts from the reviewer's first task", () => {
  // The reviewer has no result yet, and A was paused while queued behind X
  const all: Stats = {
    reviewers: {
      'rw-a': {
        tasks: [
          { snapshots: [X], kind: 'reviewing', at: 1000, start: { input: 100, output: 0, cost: 0 } },
          { snapshots: [A], kind: 'verifying', at: 2000, pausedAt: 2500 },
        ],
        rounds: 2,
        startedAt: 1000,
      },
    },
    agents: { a1: { input: 200, output: 0, cost: 0, parent: '' } },
  }
  expect(play([[3000, 200, result(A)]], 1, all)).toEqual([[2000, 100]])
})

for (const isPausedAgain of [false, true]) {
  const how = isPausedAgain ? 'with' : 'with no'
  test(`a late result counts its task's run from its pause, ${how} pause after the resume`, () => {
    // A runs from 400 with B queued, a pause names both at 430, and C goes on with both at 500
    const start: Step[] = [
      [400, t(400), task(A, 'code-review')],
      [410, t(410), task(B)],
      [430, t(430), pauseOf(A, B)],
      [500, t(500), task(C)],
    ]
    const steps: Step[] = isPausedAgain
      ? [
          ...start,
          [510, t(510), pause(C)],
          [515, t(515), result(A)],
          [520, t(520), task(E)],
          [530, t(530), result(E)],
        ]
      : [...start, [515, t(515), result(A)], [530, t(530), result(C)]]
    // A's result with C paused leaves no task out,
    // so E's round counts neither the time nor the tokens till E came
    expect(play(steps, M)).toEqual([isPausedAgain ? [125, 1250] : [130, 1300]])
  })
}

test("a late result counts its task's run from its pause, through the runs of tasks paused one at a time since", () => {
  const start: Step[] = [
    [400, t(400), task(A, 'code-review')],
    [410, t(410), task(B)],
    [430, t(430), pause(A)],
    [450, t(450), pause(B)],
    [500, t(500), task(C)],
  ]
  expect(
    play(
      [
        ...start,
        [510, t(510), pause(C)],
        [515, t(515), result(A)],
        [520, t(520), task(E)],
        [530, t(530), result(E)],
      ],
      M,
    ),
  ).toEqual([[125, 1250]])
  // With a task queued behind C, which runs once C is paused and starts anew at A's result
  const queued: Step[] = [
    [505, t(505), task(D)],
    [510, t(510), pause(C)],
    [515, t(515), result(A)],
    [525, t(525), result(D)],
  ]
  expect(play([...start, ...queued, [530, t(530), task(E)], [540, t(540), result(E)]], M)).toEqual([
    [10, 100],
    // D's result leaves no task out, so E's round counts no tokens of the idle spell till E came
    [125, 1250],
  ])
})

test('a result that ends the task under way and one behind it counts the round that one took in', () => {
  const steps: Step[] = [
    [400, t(400), task(A, 'code-review')],
    [410, t(410), task(D)],
    [430, t(430), pause(A)],
    [500, t(500), task(C)],
    [520, t(520), result(C)],
  ]
  expect(play(steps, M)).toEqual([[120, 1200]])
  // The same with A dropped, in milliseconds
  const dropped: Step[] = [
    [1000, 100, task(A, 'code-review')],
    [2000, 100, task(X)],
    [3000, 200, pause(A, 'Drop')],
    [4000, 200, task(C)],
    [6000, 400, result(C)],
  ]
  expect(play(dropped, 1)).toEqual([[5000, 300]])
})

test('a result that ends a task that went on with a paused task, and one behind it, counts what it took in', () => {
  // A runs from 1000 to its pause at 2000, C goes on with A at 3000, and D queues behind C
  const steps: Step[] = [
    [1000, 100, task(A, 'code-review')],
    [2000, 200, pause(A)],
    [3000, 200, task(C)],
    [3500, 200, task(D)],
    [4000, 300, result(D)],
  ]
  expect(play(steps, 1)).toEqual([[2000, 200]])
})

test('a task queued behind another counts the round of the paused task it went on with', () => {
  const steps: Step[] = [
    [100, 0, task(A, 'code-review')],
    [110, 100, task(B)],
    [130, 300, pause(A)],
    [140, 330, task(C)],
    [160, 400, result(B)],
    [180, 450, result(C)],
  ]
  expect(play(steps, M)).toEqual([
    [30, 100],
    [50, 350],
  ])
})

test('a task that goes on with paused tasks counts the rounds of all of them and of those they went on with', () => {
  const steps: Step[] = [
    [100, 0, task(A, 'code-review')],
    [110, 50, task(B)],
    [120, 100, pause(A, 'Drop')],
    [130, 200, task(C)],
    [140, 300, pause(C)],
    [150, 400, pause(B)],
    [200, 410, task(D)],
    [220, 810, result(D)],
  ]
  expect(play(steps, M)).toEqual([[70, 810]])
  // A paused while under way, which starts D,
  // and D and C paused one after the other while under way
  const pick: Step[] = [
    [400, 100, task(A, 'code-review')],
    [420, 100, task(D)],
    [430, 130, pause(A)],
    [500, 130, task(C)],
    [505, 205, pause(D)],
    [506, 206, pause(C)],
    [520, 206, task(E)],
    [540, 226, result(E)],
  ]
  expect(play(pick, M)).toEqual([[126, 126]])
})

for (const first of [A, B]) {
  const where = first === A ? 'after' : 'before'
  test(`a paused task's own late result leaves a task paused with it, ${where} it, no run`, () => {
    const second = first === A ? B : A
    const steps: Step[] = [
      [400, 100, task(A, 'code-review')],
      [410, 100, task(B)],
      [430, 200, pause(first)],
      [430, 200, pause(second)],
      [460, 300, result(A)],
      [500, 300, task(C)],
      [520, 400, result(C)],
    ]
    expect(play(steps, M)).toEqual([
      [60, 200],
      [20, 100],
    ])
  })
}

test("a paused task's own late result leaves a paused task sent before it its run", () => {
  // X runs first and is paused, A runs on and is paused, A's result comes, and C goes on with X
  const steps: Step[] = [
    [1000, 100, task(X, 'code-review')],
    [2000, 100, task(A)],
    [3000, 200, pause(X)],
    [4000, 300, pause(A)],
    [4500, 350, result(A)],
    [5000, 350, task(C)],
    [6000, 400, result(C)],
  ]
  expect(play(steps, 1)).toEqual([
    [1500, 150],
    [3000, 150],
  ])
  // The same with other snapshots and the second task's result at 4900
  const late: Step[] = [
    [1000, 100, task(A, 'code-review')],
    [2000, 100, task(B)],
    [3000, 200, pause(A)],
    [4000, 300, pause(B)],
    [4900, 350, result(B)],
    [5000, 350, task(C)],
    [6000, 400, result(C)],
  ]
  expect(play(late, 1)).toEqual([
    [1900, 150],
    [3000, 150],
  ])
})

test("a paused task's own late result leaves a paused task sent after it the round that task took in", () => {
  // A is dropped under way, X runs on, D goes on with A behind X, and a pause names X and D
  const start: Step[] = [
    [1000, 100, task(A, 'code-review')],
    [2000, 100, task(X)],
    [3000, 200, pause(A, 'Drop')],
    [3500, 200, task(D)],
  ]
  expect(
    play(
      [...start, [4000, 300, pauseOf(X, D)], [4500, 350, result(X)], [5000, 350, task(E)], [6000, 400, result(E)]],
      1,
    ),
  ).toEqual([
    [1500, 150],
    [3000, 150],
  ])
  // With D run and paused after X, a run that X's late result then takes as its own
  const mixed: Step[] = [
    [4000, 300, pause(X)],
    [4500, 350, pause(D)],
    [4800, 380, result(X)],
  ]
  expect(play([...start, ...mixed, [5000, 380, task(E)], [6000, 430, result(E)]], 1)).toEqual([
    [1800, 180],
    [3000, 150],
  ])
})

for (const isPausedAgain of [false, true]) {
  const how = isPausedAgain ? 'with' : 'with no'
  test(`a late result counts its task's run from its pause, ${how} drop after the resume`, () => {
    const start: Step[] = [
      [1000, 100, task(A, 'code-review')],
      [2000, 100, task(B)],
      [3000, 200, pause(A)],
      [4000, 300, pause(B)],
      [5000, 300, task(C)],
    ]
    const again: Step[] = isPausedAgain
      ? [
          [5500, 350, pause(C, 'Drop')],
          [5600, 350, task(E)],
        ]
      : []
    const steps: Step[] = [...start, ...again, [5800, 380, result(A)], [6000, 400, result(isPausedAgain ? E : C)]]
    expect(play(steps, 1)).toEqual([[5000, 300]])
  })
}

for (const isPaused of [false, true]) {
  const how = isPaused ? 'though it goes on with a task paused while queued' : 'with no paused task'
  test(`a task sent after an idle spell counts none of it, ${how}`, () => {
    const paused: Step[] = isPaused
      ? [
          [2000, 100, task(A)],
          [2500, 100, pause(A)],
        ]
      : []
    const steps: Step[] = [
      [1000, 100, task(X, 'code-review')],
      ...paused,
      [3000, 200, result(X)],
      [4000, 250, task(C)],
      [5000, 300, result(C)],
    ]
    expect(play(steps, 1)).toEqual([
      [2000, 100],
      [1000, 50],
    ])
  })
}

test('a round sums the cost of what its paused task spent with its own', () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 10, cost: 1, parent: '' } } }
  noteSentIn(all, 'rw-a', 'a1', task(A, 'code-review'), 1000, false, undefined)
  Object.assign(all.agents?.a1 ?? {}, { input: 200, output: 20, cost: 3 })
  noteSentIn(all, 'rw-a', 'a1', pause(A), 3000, false, undefined)
  noteSentIn(all, 'rw-a', 'a1', task(C), 5000, false, undefined)
  Object.assign(all.agents?.a1 ?? {}, { input: 300, output: 30, cost: 4 })
  noteResultIn(all, 'rw-a', 'a1', result(C), 6000, false)
  expect(all.reviewers['rw-a']?.lastRoundTotal).toEqual({ input: 200, output: 20, cost: 3 })
})

for (const how of [
  'a launch under another name',
  'a launch under the old name',
  'a launch of a new agent',
  'a message',
]) {
  test(`${how} that goes on with paused tasks counts what the reviewer's agent spent after the last pause`, () => {
    const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
    const old = how === 'a launch under another name' ? 'rw-x' : 'rw-a'
    const spend = (input: number) => Object.assign(all.agents?.a1 ?? {}, { input })
    noteSentIn(all, old, 'a1', task(A, 'code-review'), 1000, false, undefined)
    noteSentIn(all, old, 'a1', task(B), 2000, false, undefined)
    spend(200)
    noteSentIn(all, old, 'a1', pause(A), 3000, false, undefined)
    spend(300)
    noteSentIn(all, old, 'a1', pause(B), 4000, false, undefined)
    spend(350)
    if (how === 'a message') {
      noteSentIn(all, 'rw-a', 'a1', task(C), 5000, false, undefined)
      spend(550)
      noteResultIn(all, 'rw-a', 'a1', result(C), 6000, false)
    } else {
      // A new agent takes in no tree,
      // so what the old one spent after the last pause is not the reviewer's
      const from = how === 'a launch of a new agent' ? undefined : 'a1'
      noteSentIn(all, 'rw-a', 'b1', task(C), 5000, true, { reviewers: [{ name: old, agent: 'a1' }] }, from)
      ;(all.agents ??= {}).b1 = { input: 200, output: 0, cost: 0, parent: '' }
      noteResultIn(all, 'rw-a', 'b1', result(C), 6000, false)
    }
    const input = how === 'a launch of a new agent' ? 400 : 450
    expect(all.reviewers['rw-a']).toMatchObject({ lastRoundMs: 4000, lastRoundTotal: { input } })
  })
}

test('a late result of a task paused while queued counts its run from the pause of the task before it', () => {
  // A runs from 400 with X and Y queued, a pause names X, then A, so Y runs from 430 to its pause
  const steps: Step[] = [
    [400, t(400), task(A, 'code-review')],
    [410, t(410), task(X)],
    [420, t(420), task(Y)],
    [425, t(425), pause(X)],
    [430, t(430), pause(A)],
    [440, t(440), pause(Y)],
    [445, t(445), task(H)],
    [450, t(450), result(X)],
    [460, t(460), result(H)],
  ]
  expect(play(steps, M)).toEqual([[60, 600]])
})

test("a paused task's late result leaves the run of a task sent after it whose late result came first", () => {
  // P runs from A's pause at 120 to its own at 140, and H and Y go on with A and P
  const steps: Step[] = [
    [100, t(100), task(A, 'code-review')],
    [110, t(110), task(P)],
    [120, t(120), pause(A)],
    [130, t(130), task(H)],
    [140, t(140), pause(P)],
    [145, t(145), task(Y)],
    [150, t(150), result(P)],
    [160, t(160), result(A)],
    [180, t(180), result(H)],
    [190, t(190), result(Y)],
  ]
  expect(play(steps, M)).toEqual([
    [50, 500],
    [40, 400],
  ])
})

test('a late result counts no time or tokens of the idle spell after a result that left no task out', () => {
  // X's result at 3000 leaves only A, paused while queued, so the reviewer is idle till C wakes it
  const steps: Step[] = [
    [1000, 100, task(X, 'code-review')],
    [2000, 100, task(A)],
    [2500, 100, pause(A)],
    [3000, 200, result(X)],
    [4000, 250, task(C)],
    [4500, 300, result(A)],
    [5000, 350, result(C)],
  ]
  expect(play(steps, 1)).toEqual([
    [2000, 100],
    [1000, 100],
  ])
})

test("a paused task's own result after a result that ended every task counts from the next task sent", () => {
  // H's result at 50 ends every task, X wakes the reviewer at 100, and A is paused while queued
  const steps: Step[] = [
    [10, 100, task(H, 'code-review')],
    [50, 200, result(H)],
    [100, 200, task(X)],
    [110, 200, task(A)],
    [120, 200, pause(A)],
    [160, 300, result(A)],
    [180, 400, result(X)],
  ]
  expect(play(steps, M)).toEqual([
    [40, 100],
    [60, 100],
    [20, 100],
  ])
})

test("a paused task's late result after a result that ended every task counts from the next task sent", () => {
  const steps: Step[] = [
    [100, 100, task(H, 'code-review')],
    [150, 200, result(H)],
    [200, 200, task(X)],
    [210, 200, task(A)],
    [220, 200, pause(A)],
    [230, 200, task(C)],
    [240, 300, result(A)],
    [260, 400, result(X)],
    [280, 500, result(C)],
  ]
  expect(play(steps, M)).toEqual([
    [50, 100],
    [20, 100],
    [60, 200],
  ])
})

test('a task that wakes the reviewer counts none of its idle spell, though it goes on with a task that ran', () => {
  // A runs from 400 and is paused, so B runs, and B's result at 440 leaves no task out
  const steps: Step[] = [
    [400, t(400), task(A, 'code-review')],
    [410, t(410), task(B)],
    [430, t(430), pause(A)],
    [440, t(440), result(B)],
    [500, t(500), task(C)],
    [520, t(520), result(C)],
  ]
  expect(play(steps, M)).toEqual([
    [10, 100],
    [50, 500],
  ])
})

test('a task sent after the pause of a task a result left out counts what the reviewer spent since the pause', () => {
  // X's result at 120 leaves Y out, so the reviewer is awake though Y is paused at 130
  const steps: Step[] = [
    [100, t(100), task(X, 'code-review')],
    [110, t(110), task(Y)],
    [120, t(120), result(X)],
    [130, t(130), pause(Y)],
    [200, t(200), task(C)],
    [220, t(220), result(C)],
  ]
  expect(play(steps, M)).toEqual([
    [20, 200],
    [30, 1000],
  ])
})

test('a late result after a launch of a new agent counts what the new agent spent', () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 100, output: 0, cost: 0, parent: '' } } }
  noteSentIn(all, 'rw-a', 'a1', task(A, 'code-review'), 1000, false, undefined)
  Object.assign(all.agents?.a1 ?? {}, { input: 200 })
  noteSentIn(all, 'rw-a', 'a1', pause(A), 3000, false, undefined)
  // B1 takes in no tree, so its round's tokens count from nothing
  noteSentIn(all, 'rw-a', 'b1', task(C), 5000, true, { reviewers: [{ name: 'rw-a', agent: 'a1' }] }, undefined)
  ;(all.agents ??= {}).b1 = { input: 50, output: 0, cost: 0, parent: '' }
  noteResultIn(all, 'rw-a', 'b1', result(A), 5500, false)
  Object.assign(all.agents.b1 ?? {}, { input: 80 })
  noteResultIn(all, 'rw-a', 'b1', result(C), 6000, false)
  expect(all.reviewers['rw-a']).toMatchObject({ lastRoundMs: 5000, lastRoundTotal: { input: 180 } })
})

// The second reviewer's sequences of a paused task's result beside a task that went on with others,
// in minutes, with the tree's input tokens
const [Q, R] = ['2222222d', '3333333e']

test("a paused task's own result leaves the runs a task sent after it took in to the task that goes on with it", () => {
  // Q runs from 100 with A queued, Q's pause at 120 starts A, E goes on with Q behind A,
  // A's pause at 140 starts E, E is paused at 145, A's own result comes at 160,
  // and R goes on with E
  const steps: Step[] = [
    [100, 100, task(Q, 'code-review')],
    [105, 100, task(A)],
    [120, 200, pause(Q)],
    [130, 300, task(E)],
    [140, 400, pause(A)],
    [145, 500, pause(E)],
    [160, 600, result(A)],
    [200, 600, task(R)],
  ]
  const all: Stats = { reviewers: {}, agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } } }
  expect(play(steps, M, all)).toEqual([[40, 400]])
  expect(all.reviewers['rw-a']?.tasks[0]?.taken?.map(task => task.roundAt)).toEqual([undefined, 100 * M])
  expect(play([[220, 700, result(R)]], M, all)).toEqual([[40, 200]])
  // The same with Q dropped, and one pause naming A, then E
  const dropped: Step[] = [
    [100, 0, task(Q)],
    [105, 0, task(A)],
    [120, 100, pause(Q, 'Drop')],
    [130, 100, task(E)],
    [140, 200, pauseOf(A, E)],
    [160, 300, result(A)],
    [200, 300, task(R)],
    [220, 400, result(R)],
  ]
  expect(play(dropped, M)).toEqual([
    [40, 200],
    [40, 200],
  ])
})

test("a paused task's result takes back the run of a task sent after it from the task that goes on with that", () => {
  // A runs from 100 with P queued, A's pause at 120 starts P, H goes on with A behind P,
  // and P's pause at 140 starts H
  const start: Step[] = [
    [100, 0, task(A, 'code-review')],
    [110, 0, task(P)],
    [120, 100, pause(A)],
    [130, 200, task(H)],
    [140, 200, pause(P)],
  ]
  // A's late result at 150 says the reviewer was on A from 120,
  // so R, which goes on with P, runs alone
  const late: Step[] = [[150, 300, result(A)], [180, 400, result(H)], [200, 400, task(R)], [220, 500, result(R)]]
  expect(play([...start, ...late], M)).toEqual([
    [80, 400],
    [20, 100],
  ])
  // With no H, A's own result takes the same span into A's round
  const own: Step[] = [[150, 300, result(A)], [200, 300, task(R)], [220, 500, result(R)]]
  expect(play([...start.filter(([, , text]) => text !== task(H)), ...own], M)).toEqual([
    [50, 300],
    [20, 200],
  ])
  // With P never paused, A's late result gives that span to H
  const out: Step[] = [
    [100, 0, task(A, 'code-review')],
    [110, 0, task(P)],
    [120, 100, pause(A)],
    [130, 200, task(H)],
    [150, 300, result(A)],
    [160, 350, result(P)],
    [180, 400, result(H)],
  ]
  expect(play(out, M)).toEqual([
    [10, 50],
    [70, 350],
  ])
})

test('a late result of a task paused the moment it started counts its run once', () => {
  // A runs from 1000 to its drop at 3000, which starts B, dropped at once, and C goes on with both
  const steps: Step[] = [
    [1000, 100, task(A, 'code-review')],
    [2000, 100, task(B)],
    [3000, 300, pause(A, 'Drop')],
    [3000, 300, pause(B, 'Drop')],
    [4000, 300, task(C)],
    [4500, 350, result(B)],
    [5000, 400, result(C)],
  ]
  expect(play(steps, 1)).toEqual([[4000, 300]])
})

test('a late result after a result that left a task out counts from that result, though a task came since', () => {
  // X's result at 3000 leaves B out, and C, sent at 3500, goes on with A, paused while queued
  const steps: Step[] = [
    [1000, 100, task(X, 'code-review')],
    [2000, 200, task(A)],
    [2100, 210, task(B)],
    [2500, 250, pause(A)],
    [3000, 300, result(X)],
    [3500, 350, task(C)],
    [4000, 400, result(A)],
    [4500, 450, result(B)],
    [5000, 500, result(C)],
  ]
  expect(play(steps, 1)).toEqual([
    [2000, 200],
    [500, 50],
    [1500, 150],
  ])
})

test("a paused task's second late result adds its new findings to those of its first", () => {
  // A and B are paused one after the other, C goes on with both, and two late results of A come
  const all: Stats = { reviewers: {}, agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } } }
  const steps: Step[] = [
    [1000, 100, task(A, 'code-review')],
    [2000, 100, task(B)],
    [3000, 200, pause(A)],
    [4000, 300, pause(B)],
    [5000, 300, task(C)],
    [5500, 350, result(A, finding('A9', 'major'))],
    [5700, 350, result(A, finding('A9', 'major'), finding('A10', 'minor'))],
    [6000, 400, result(C, finding('A11', 'minor'))],
  ]
  expect(play(steps, 1, all)).toEqual([[5000, 300]])
  expect(all.reviewers['rw-a']?.lastSeverities).toEqual({ major: 1, minor: 2 })
})

test('a late result that also names a commit no task holds counts in the round that took its task in', () => {
  const all: Stats = { reviewers: {}, agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } } }
  const steps: Step[] = [
    [100, 0, task(A, 'code-review')],
    [120, 100, pause(A)],
    [130, 100, task(C)],
    [140, 200, `Result for snapshots ${A}, ${Q}.\n\n${finding('A1', 'major')}`],
    [150, 300, result(C)],
  ]
  expect(play(steps, M, all)).toEqual([[50, 300]])
  expect(all.reviewers['rw-a']?.lastSeverities).toEqual({ major: 1 })
})

test('a late result counts in the round of the first of two tasks that went on with a task at its snapshot', () => {
  // C goes on with A's review, a check at A's snapshot queues behind C and is paused while queued,
  // and D goes on with the check
  const all: Stats = { reviewers: {}, agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } } }
  const steps: Step[] = [
    [100, 0, task(A, 'code-review')],
    [110, 100, pause(A)],
    [120, 100, task(C)],
    [130, 100, task(A)],
    [140, 200, pause(A)],
    [150, 200, task(D)],
    [160, 300, result(A, finding('A1', 'major'))],
    [170, 400, result(C)],
  ]
  expect(play(steps, M, all)).toEqual([[70, 400]])
  expect(all.reviewers['rw-a']?.lastSeverities).toEqual({ major: 1 })
  expect(play([[180, 500, result(D)]], M, all)).toEqual([[10, 100]])
  expect(all.reviewers['rw-a']?.lastSeverities).toEqual({})
})

test('a late result counts the first of the tasks at its snapshot that a task went on with', () => {
  // A's review runs from 100 to its pause at 110, B goes on with it and runs from 115,
  // a check at A's snapshot queues behind B, one pause names both at 130,
  // and C goes on with all three
  const all: Stats = { reviewers: {}, agents: { a1: { input: 0, output: 0, cost: 0, parent: '' } } }
  const steps: Step[] = [
    [100, 0, task(A, 'code-review')],
    [110, 100, pause(A)],
    [115, 100, task(B)],
    [120, 100, task(A)],
    [130, 200, pauseOf(B, A)],
    [140, 200, task(C)],
    [150, 300, result(A, finding('A1', 'major'))],
    [160, 400, result(C)],
  ]
  expect(play(steps, M, all)).toEqual([[60, 400]])
  expect(all.reviewers['rw-a']?.lastSeverities).toEqual({ major: 1 })
})

test('a result that gives only a finding with no letter in its ID starts the fixing, and a numbered section none', () => {
  for (const [heading, left] of [['## 3. Old (style, major)', 1], ['## 3. What I checked', 0]] as const) {
    const all = empty()
    sent(all, task(A), 1000)
    answered(all, result(A, heading), 61000)
    expect([all.reviewers['rw-a']?.lastLeft, all.firstResultAt]).toEqual([left, left === 1 ? 61000 : undefined])
    // It is no finding of the reviewer's own
    expect(all.reviewers['rw-a']?.lastFinding).toBeUndefined()
  }
})

test("a result that came before the newest round, noted late, starts none of that round's fixing", () => {
  const all = empty()
  sent(all, task(A), 1000)
  noteSentIn(all, 'rw-b', undefined, task(B), 5000, false, undefined)
  answered(all, result(A, finding('A1', 'major')), 4000)
  expect([all.roundAt, all.firstResultAt, all.reviewers['rw-a']?.lastResultAt]).toEqual([5000, undefined, 4000])
  // One of an earlier task that comes during the round does
  sent(all, task(A), 5500)
  answered(all, result(A, finding('A2', 'major')), 6000)
  expect(all.firstResultAt).toBe(6000)
})

test('checks of two checkouts that come to one commit are a round and a task of their own, with a result of their own', () => {
  const all = empty()
  const of = (first: string, second: string) =>
    `Snapshots ${first}, ${second}: run /check-fixes on this report.\n/repo: ${first}\n/other: ${second}`
  sent(all, of(A, B), 1000)
  sent(all, of(B, B), 2000)
  expect([all.reports, all.reviewers['rw-a']?.tasks.length]).toEqual([2, 2])
  answered(all, `Result for snapshots ${B}, ${B}.\n\nNothing left.`, 3000)
  expect(all.reviewers['rw-a']?.lastSnapshots).toEqual([B, B])
  // Of three, two share a commit, the one and then the other
  const ofThree = (...commits: string[]) =>
    `Snapshots ${commits.join(', ')}: run /check-fixes on this report.\n${commits.map((one, i) => `/r${i}: ${one}`).join('\n')}`
  sent(all, ofThree(A, A, B), 4000)
  sent(all, ofThree(A, B, B), 5000)
  expect([all.reports, all.reviewers['rw-a']?.tasks.length]).toEqual([4, 2])
  // The same three in another order, and abbreviated, are the task it holds
  sent(all, ofThree(B, A.slice(0, 7), B), 6000)
  expect([all.reports, all.reviewers['rw-a']?.tasks.length]).toEqual([4, 2])
})

test("a task gives each checkout's path, though two share a commit, and a later line of its text none", () => {
  const all = empty()
  const opening = `Snapshots ${A}, ${A}: run /check-fixes on this report.\n/repo: ${A}\n/other: ${A}`
  sent(all, `${opening}\n\nCompare it with these:\n/old: ${A}\n/older: ${B}`, 1000)
  expect(all.lastTask?.pathOf).toEqual({ '@0': '/repo', '@1': '/other' })
})

test("a report to a reviewer whose paused first review ended at the round's snapshot starts no round", () => {
  const all = empty()
  const send = (name: string, text: string, at: number) => noteSentIn(all, name, undefined, text, at, false, undefined)
  const reviewers = [{ name: 'rw-a' }, { name: 'rw-b', paused: true }]
  for (const name of ['rw-a', 'rw-b']) noteSentIn(all, name, undefined, task(A, 'code-review'), 1000, true, { reviewers })
  noteSentIn(all, 'rw-b', undefined, pause(A), 1500, false, { reviewers })
  noteResultIn(all, 'rw-a', undefined, result(A), 1800, false)
  // A report that only declines, at the unchanged snapshot
  send('rw-a', task(A), 2000)
  noteResultIn(all, 'rw-a', undefined, result(A), 3000, false)
  const before = [1, 2000]
  expect([all.reports, all.roundAt]).toEqual(before)
  send('rw-b', task(A, 'code-review'), 3500)
  noteResultIn(all, 'rw-b', undefined, result(A), 3800, false)
  const caughtUp = 'You were paused while the other reviewers went on.'
  const review = 'The review file is /x.review.'
  const findings =
    'The findings this report names and the open, question, disputed and posted ones are in /x.round.md, whole.'
  // Right below the line on its findings, or on the review file when it has none,
  // whatever its path holds
  const breaks = ['\r', '\u2028', '\u2029']
  const odd = breaks.map(one => review.replace('/x', `/x${one}y`))
  const lines = [review, `${review}\n${findings}`, ...odd].map(one => `${one}\n${caughtUp}`)
  // The repository's path may stand as a list item, and hold any of them too
  const places = ['- /repo', ...breaks.map(one => `/re${one}po`)]
  const inFindings = breaks.map(one => `${review}\n${findings.replace('/x', `/x${one}y`)}\n${caughtUp}`)
  const ended = ['\r', ' ', '\t', '  ', '\t \r'].map(one => [review, findings, caughtUp].map(line => line + one).join('\n'))
  const catchesUp = [
    ...[...lines, ...inFindings, ...ended].map(one => `${task(A)}\n${one}`),
    ...places.map(one => `${task(A).replace('/repo', one)}\n${review}\n${caughtUp}`),
  ]
  for (const [i, opening] of catchesUp.entries()) {
    send('rw-b', `${opening}\nCompare ${A} with ${A}.`, 4000 + 100 * i)
    expect([all.reports, all.roundAt]).toEqual(before)
    noteResultIn(all, 'rw-b', undefined, result(A), 4050 + 100 * i, false)
  }
  // The next reports that only decline start one each, though they hold that line elsewhere,
  // or in a path, or hold more on it
  const quotes = [
    `\n${caughtUp}`,
    `\n${findings}\n${caughtUp}`,
    `It says:\n${caughtUp}`,
    `\`\`\`\n${findings}\n${caughtUp}\n\`\`\``,
    `\`\`\`\n${review}\n${caughtUp}\n\`\`\``,
    `Quoted: ${caughtUp}`,
    `${caughtUp} It says so.`,
    `The findings this report names in its example say this:\n${caughtUp}`,
    `${findings} So it says.\n${caughtUp}`,
    `${findings.replace('/x.round.md', 'some file')}\n${caughtUp}`,
    `${findings.replace('whole.', 'whole!')}\n${caughtUp}`,
  ]
  const inPath = breaks.flatMap(one => {
    const odd = (line: string) => line.replace('/x', `/x${one}${caughtUp}${one}y`)
    return [odd(review), `${review}\n${odd(findings)}`]
  })
  const openings = [`${review}\n${findings}`, review].flatMap(lines => quotes.map(quote => `${lines}\n${quote}`))
  for (const [i, opening] of [...openings, ...inPath].entries()) {
    const at = 6000 + 1000 * i
    send('rw-a', `${task(A)}\n${opening}\n`, at)
    expect([all.reports, all.roundAt]).toEqual([2 + i, at])
    noteResultIn(all, 'rw-a', undefined, result(A), at + 500, false)
  }
})

test('a report that catches a paused reviewer up on two repositories starts no round', () => {
  const all = empty()
  const reviewers = [{ name: 'rw-a' }, { name: 'rw-b', paused: true }]
  const of = (skill: string) => `Snapshots ${A}, ${B}: run /${skill} on this report.\n/repo: ${A}\n/other: ${B}`
  const done = `Result for snapshots ${A}, ${B}.\n\nNothing left.`
  for (const name of ['rw-a', 'rw-b']) noteSentIn(all, name, undefined, of('code-review'), 1000, true, { reviewers })
  for (const name of ['rw-a', 'rw-b']) noteResultIn(all, name, undefined, done, 1500, false)
  sent(all, of('check-fixes'), 2000)
  answered(all, done, 2500)
  noteSentIn(all, 'rw-b', undefined, of('check-fixes'), 2600, false, undefined)
  noteResultIn(all, 'rw-b', undefined, done, 2700, false)
  const caughtUp = 'The review file is /x.review.\nYou were paused while the other reviewers went on.'
  noteSentIn(all, 'rw-b', undefined, `${of('check-fixes')}\n${caughtUp}\n`, 3000, false, undefined)
  expect([all.reports, all.roundAt]).toEqual([1, 2000])
})

test("a report to a reviewer added during the round starts a round at the full review's snapshot", () => {
  const all = empty()
  sent(all, task(A), 1000)
  answered(all, result(A), 1500)
  const reviewers = [{ name: 'rw-a', paused: true }, { name: 'rw-b' }]
  noteSentIn(all, 'rw-b', undefined, task(A, 'code-review'), 2000, true, { reviewers })
  noteResultIn(all, 'rw-b', undefined, result(A, finding('B1', 'major')), 4000, false)
  // A report that only declines, at the unchanged snapshot
  noteSentIn(all, 'rw-b', undefined, task(A), 5000, false, { reviewers })
  expect([all.reports, all.roundAt, all.firstResultAt]).toEqual([2, 5000, undefined])
})

test("a paused task's late result goes to it though a commit of its own repeats in it", () => {
  const all = empty()
  const check = (one: string, other: string) =>
    `Snapshots ${one}, ${other}: run /check-fixes on this report.\n/repo: ${one}\n/other: ${other}`
  // Two checkouts at one commit, of which one moves on
  sent(all, check(B, B), 1000)
  sent(all, `Pause the task at snapshots ${B}, ${B}.\n\nStop working on it.`, 2000)
  sent(all, check(A, B), 3000)
  answered(all, `Result for snapshots ${B}, ${B}.\n\n${finding('A1', 'minor')}`, 4000)
  const tasks = all.reviewers['rw-a']?.tasks
  expect(tasks?.map(one => one.snapshots)).toEqual([[A, B]])
  expect(tasks?.[0]?.taken?.map(one => one.lateFound?.found)).toEqual([{ minor: 1 }])
})

test('a task sent again after a failed run leaves the newest snapshot sent as it is', () => {
  const all = empty()
  const send = (name: string, text: string, at: number) => noteSentIn(all, name, undefined, text, at, false, undefined)
  const reviewers = [{ name: 'rw-a' }, { name: 'rw-b', paused: true }]
  noteSentIn(all, 'rw-b', undefined, task(A, 'code-review'), 1000, true, { reviewers })
  noteSentIn(all, 'rw-b', undefined, pause(A), 1500, false, { reviewers })
  send('rw-a', task(B), 2000)
  // The paused first review goes on at its own snapshot, twice, as its first run failed
  for (const at of [3000, 4000]) send('rw-b', task(A, 'code-review'), at)
  expect([all.roundSnapshots, all.lastTask?.snapshots]).toEqual([[B], [B]])
})

test("a launch on a full review noted late leaves the newest round's fixing", () => {
  const all = empty()
  sent(all, task(A), 5000)
  answered(all, result(A, finding('A1', 'major')), 5500)
  noteSentIn(all, 'rw-b', undefined, task(B, 'code-review'), 1000, true, { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] })
  expect([all.firstResultAt, all.lastFixMs]).toEqual([5500, undefined])
})

test("a launch on a full review noted late leaves the fixing of another first review's findings", () => {
  const all = empty()
  const settings = { reviewers: [{ name: 'rw-a' }, { name: 'rw-b' }] }
  noteSentIn(all, 'rw-a', undefined, task(A, 'code-review'), 1000, true, settings)
  answered(all, result(A, finding('A1', 'major')), 5500)
  noteSentIn(all, 'rw-b', undefined, task(A, 'code-review'), 2000, true, settings)
  expect([all.firstResultAt, all.lastFixMs]).toEqual([5500, undefined])
  noteResultIn(all, 'rw-b', undefined, result(A), 6000, false)
  // One launched since ends it
  noteSentIn(all, 'rw-c', undefined, task(A, 'code-review'), 7000, true, settings)
  expect(all.firstResultAt).toBeUndefined()
})

test("a task's line gives its repository's path with a colon in it", () => {
  const all = empty()
  sent(all, `Snapshots ${A}, ${B}: run /check-fixes on this report.\n/m: ${A}\n- /src:suffix: b: ${B}`, 1000)
  expect(all.lastTask?.pathOf).toEqual({ '@0': '/m', '@1': '/src:suffix: b' })
})
