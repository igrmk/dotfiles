import { expect, test } from 'claude-code/testing'
import { statsIn, statsOf, writeStats } from './register'

// The stats file of a review, over files of the test's own,
// each test with a review of its own name, as the stats held here outlive a test
type Engine = Parameters<typeof statsOf>[0]

function fake() {
  const files = new Map<string, { text: string; mtimeMs: number; version: number }>()
  let clock = 0
  let version = 0
  // Put a file at a new time, or at its time before, as a write within the time's resolution
  const put = (path: string, text: string, keepsTime = false) => {
    const mtimeMs = keepsTime ? (files.get(path)?.mtimeMs ?? clock) : (clock += 1)
    files.set(path, { text, mtimeMs, version: (version += 1) })
  }
  // Whether a look gives a file's version, which changes at every write, as an engine may not
  const looks = { version: false }
  // Paths whose look fails as on an I/O error, which says nothing of whether they are there,
  // those whose next look alone fails so, and those whose read fails so
  const failing = new Set<string>()
  const failOnce = new Set<string>()
  const unreadable = new Set<string>()
  // Paths that another hand deletes right before the next read of them,
  // and the offsets of the ranges whose read fails
  const vanishing = new Set<string>()
  const badRanges = new Set<number>()
  // What a move does once it moved a file to its path, a range read once it read its range,
  // and a whole read once it refused a file too large for one read
  const after = { move: (_: string) => {}, range: (_: number) => {}, refusal: (_: string) => {} }
  const missing = (path: string) => Promise.reject(new Error(`stat ${path} failed: ENOENT`))
  // A read of a missing file rejects in a form of its own, as the engine documents only a look's
  const unread = (path: string) => Promise.reject(new Error(`$.fs.read: ${path}: no such file`))
  // A read of a range, as for a file over the most one read gives, which the engine refuses whole
  const LIMIT = 4 * 1024 * 1024
  const read = (path: string, text: string, range?: { offset?: number; length?: number }) => {
    if (range === undefined && text.length > LIMIT) {
      after.refusal(path)
      return Promise.reject(new Error(`$.fs.read: ${path} refused: the file is over the ${LIMIT}-byte limit`))
    }
    const offset = range?.offset ?? 0
    if (badRanges.has(offset)) return Promise.reject(new Error(`read ${path} failed: EIO`))
    const piece = text.slice(offset, offset + (range?.length ?? text.length))
    if (range !== undefined) after.range(offset)
    return piece
  }
  // The debug log's lines, and whether a move fails, as on a full disk
  const logged: string[] = []
  const moves = { failing: false }
  const $ = {
    fs: {
      read: async (path: string, range?: { offset?: number; length?: number }) => {
        if (vanishing.delete(path)) files.delete(path)
        const file = files.get(path)
        if (unreadable.has(path)) return Promise.reject(new Error(`read ${path} failed: EIO`))
        return file === undefined ? unread(path) : read(path, file.text, range)
      },
      write: async (path: string, text: string) => void put(path, text),
      stat: async (path: string) => {
        if (failing.has(path) || failOnce.delete(path)) return Promise.reject(new Error(`stat ${path} failed: EIO`))
        const file = files.get(path)
        if (file === undefined) return missing(path)
        return { size: file.text.length, mtimeMs: file.mtimeMs, ...(looks.version && { version: file.version }) }
      },
    },
    process: {
      run: async ([command, from = '', to = '']: string[]) => {
        const file = files.get(from)
        if (moves.failing) return { exitCode: 1, stderr: 'no space left\n' }
        if (command !== 'mv' || file === undefined) return { exitCode: 1 }
        files.delete(from)
        put(to, file.text)
        after.move(to)
        return { exitCode: 0 }
      },
    },
    clock: { now: async () => clock },
    ui: { log: (line: string) => void logged.push(line) },
  } as unknown as Engine
  return { $, logged, files, put, failing, failOnce, unreadable, vanishing, badRanges, after, looks, moves }
}

// The paths of the review of a name: its review file, its settings file and its stats file
function pathsOf(name: string) {
  const review = `/repo/.claude/reviews/${name}.review`
  return {
    review,
    settings: review.replace(/\.review$/, '.settings.json'),
    stats: review.replace(/\.review$/, '.stats.json'),
  }
}

test('a failed look at the stats file keeps the stats read before, with their changes not yet written', async () => {
  const { $, put, failing } = fake()
  const { review, settings, stats } = pathsOf('look')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {} }))
  const all = await statsOf($, review)
  all.roundAt = 5
  // The look fails while the file still reads, so a read would drop the change
  failing.add(stats)
  const again = await statsOf($, review)
  expect(again).toBe(all)
  expect(again.roundAt).toBe(5)
})

test('a write after the settings file is gone makes no stats file for a review that had none', async () => {
  const { $, files, put } = fake()
  const { review, settings, stats } = pathsOf('none')
  put(settings, '{}')
  ;(await statsOf($, review)).roundAt = 1
  // The review ends before its first write, which so finds no stats file, as when it read them
  files.delete(settings)
  await writeStats($)
  expect(files.has(stats)).toBe(false)
})

test('a look that works after a failed first one keeps the stats read, so their changes are written', async () => {
  const { $, files, put, failOnce } = fake()
  const { review, settings, stats } = pathsOf('first')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {} }))
  // The first look fails while the file still reads
  failOnce.add(stats)
  const all = await statsOf($, review)
  all.roundAt = 5
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(5)
  expect((await statsOf($, review)).roundAt).toBe(5)
})

test('a failed look right after a write keeps the stats written, so the next change is written too', async () => {
  const { $, files, put, failOnce, after } = fake()
  const { review, settings, stats } = pathsOf('after')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {} }))
  const all = await statsOf($, review)
  all.roundAt = 5
  after.move = to => failOnce.add(to)
  await writeStats($)
  after.move = () => {}
  all.fixedMs = 7
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}')).toMatchObject({ roundAt: 5, fixedMs: 7 })
  expect((await statsOf($, review)).fixedMs).toBe(7)
})

test('stats made anew while the review file is unread are held unwritten, then take its count', async () => {
  const { $, files, put, unreadable } = fake()
  const { review, settings, stats } = pathsOf('count')
  put(settings, '{}')
  // An earlier review of the file numbered its rounds up to 4
  put(review, '# Review\n\n### A1. A summary\n- Status: fixed\n- Round: 4\n')
  unreadable.add(review)
  const all = await statsOf($, review)
  all.roundAt = 9
  await writeStats($)
  expect(files.has(stats)).toBe(false)
  // A report meanwhile, and another call while the review file is still unread,
  // which holds them too
  all.reports = 1
  expect(await statsOf($, review)).toBe(all)
  // Once the review file reads, the stats held count on from it and keep what they noted
  unreadable.delete(review)
  const again = await statsOf($, review)
  expect(again).toBe(all)
  expect([again.reports, again.roundAt]).toEqual([6, 9])
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}')).toMatchObject({ reports: 6, roundAt: 9 })
})

test('a failed first look at a stats file not made yet keeps the stats made anew, so their changes are written', async () => {
  const { $, files, put, failOnce } = fake()
  const { review, settings, stats } = pathsOf('new')
  put(settings, '{}')
  // A new review, whose first look at the stats file fails
  failOnce.add(stats)
  const all = await statsOf($, review)
  all.roundAt = 5
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(5)
  expect((await statsOf($, review)).roundAt).toBe(5)
})

test("once a look works after a failed one, another hand's later change of the stats file is read", async () => {
  const { $, put, failOnce } = fake()
  const { review, settings, stats } = pathsOf('hand')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 1 }))
  failOnce.add(stats)
  await statsOf($, review)
  expect((await statsOf($, review)).roundAt).toBe(1)
  // Another hand, as a backfill, changes the file
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 2 }))
  expect((await statsOf($, review)).roundAt).toBe(2)
})

test('a look that finds the stats file gone after a failed one keeps none of the stats read before', async () => {
  const { $, files, put, failOnce } = fake()
  const { review, settings, stats } = pathsOf('gone')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 1 }))
  failOnce.add(stats)
  const all = await statsOf($, review)
  // Another hand deletes the file, which a write of the stats read would make again
  files.delete(stats)
  const again = await statsOf($, review)
  expect(again).not.toBe(all)
  expect(again.roundAt).toBeUndefined()
})

test('stats made anew for a review file not made yet are written, whatever a read of it says', async () => {
  const { $, files, put } = fake()
  const { review, settings, stats } = pathsOf('unmade')
  put(settings, '{}')
  ;(await statsOf($, review)).roundAt = 3
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(3)
})

test('stats made anew count on from a review file too large for one read, which is read by ranges', async () => {
  const { $, files, put } = fake()
  const { review, settings, stats } = pathsOf('large')
  put(settings, '{}')
  // An earlier review of the file numbered its rounds up to 5, past 4 MiB of its findings
  const findings = [
    `### A1. A summary\n- Status: fixed\n- Round: 2\n- Details: ${'x'.repeat(4.5 * 1024 * 1024)}`,
    '### A2. Another\n- Status: fixed\n- Round: 5',
  ]
  put(review, `# Review\n\n${findings.join('\n\n')}\n`)
  const all = await statsOf($, review)
  expect(all.reports).toBe(6)
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').reports).toBe(6)
})

// A review file over 4 MiB whose `- Round: 9` field line starts `before` bytes before the end
// of its first range, of 1 MiB, after a finding of round 2, while that finding is open,
// and a byte later once it is fixed, as `set-fields` sets its status
function largeReview(before: number, status = 'open'): string {
  const headOf = (to: string) => `# Review\n\n### A1. A summary\n- Status: ${to}\n- Round: 2\n- Details: `
  const details = 'x'.repeat(1024 * 1024 - before - headOf('open').length - 1)
  return `${headOf(status)}${details}\n- Round: 9\n- Path: ${'y'.repeat(4 * 1024 * 1024)}\n`
}

test('stats made anew count on from a field line that the edge of a range cuts', async () => {
  const { $, put } = fake()
  const { review, settings } = pathsOf('edge')
  put(settings, '{}')
  put(review, largeReview(5))
  expect((await statsOf($, review)).reports).toBe(10)
})

test('stats made anew count on from one version of a review file that changes while read by ranges', async () => {
  const { $, put, after } = fake()
  const { review, settings } = pathsOf('torn')
  put(settings, '{}')
  // Its first range ends on the space before the 9, which a status set to fixed moves on by a byte,
  // within the time's resolution, with no version, so that its size alone tells
  put(review, largeReview(9))
  let isSet = false
  after.range = () => {
    if (!isSet) put(review, largeReview(9, 'fixed'), true)
    isSet = true
  }
  expect((await statsOf($, review)).reports).toBe(10)
})

test('stats made anew count on from one version of a review file that changes in place while read by ranges', async () => {
  // Without a version, as an engine may give none, the time tells the change, else the version does
  for (const hasVersion of [false, true]) {
    const { $, put, after, looks } = fake()
    const { review, settings } = pathsOf(`in-place${Number(hasVersion)}`)
    looks.version = hasVersion
    put(settings, '{}')
    // A status set to fixed before the edge and a byte less after it, as two edits of one write,
    // keep the file's size, and move the Round field on by a byte
    put(review, largeReview(9))
    let isSet = false
    after.range = () => {
      if (!isSet) put(review, `${largeReview(9, 'fixed').slice(0, -2)}\n`, hasVersion)
      isSet = true
    }
    expect((await statsOf($, review)).reports).toBe(10)
  }
})

test('stats made anew are held unwritten while a review file read by ranges changes at every try, then take its count', async () => {
  const { $, files, put, after } = fake()
  const { review, settings, stats } = pathsOf('churn')
  put(settings, '{}')
  // A status set to and fro after each try's first range, which tears the Round field at each try
  let status = 'open'
  put(review, largeReview(9, status))
  after.range = offset => {
    if (offset !== 0) return
    status = status === 'open' ? 'fixed' : 'open'
    put(review, largeReview(9, status))
  }
  const all = await statsOf($, review)
  expect(all.reports).toBeUndefined()
  all.roundAt = 3
  await writeStats($)
  expect(files.has(stats)).toBe(false)
  // Once the file stays as it is, the stats held count on from it and keep what they noted
  after.range = () => {}
  const again = await statsOf($, review)
  expect(again).toBe(all)
  expect(again.reports).toBe(10)
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}')).toMatchObject({ reports: 10, roundAt: 3 })
})

test('stats made anew count nothing yet from a review file read by ranges that changes at each of three tries', async () => {
  const { $, put, after } = fake()
  const { review, settings } = pathsOf('thrice')
  put(settings, '{}')
  let status = 'open'
  let changes = 0
  put(review, largeReview(9, status))
  after.range = offset => {
    if (offset !== 0 || changes === 3) return
    changes += 1
    status = status === 'open' ? 'fixed' : 'open'
    put(review, largeReview(9, status))
  }
  expect((await statsOf($, review)).reports).toBeUndefined()
  expect(changes).toBe(3)
  // The next look finds it settled
  expect((await statsOf($, review)).reports).toBe(10)
})

test('stats made anew count on from a review file read by ranges that settles at the last try', async () => {
  const { $, put, after } = fake()
  const { review, settings } = pathsOf('settles')
  put(settings, '{}')
  // A status set to and fro after the first range of each of the first two tries alone
  let status = 'open'
  let changes = 0
  put(review, largeReview(9, status))
  after.range = offset => {
    if (offset !== 0 || changes === 2) return
    changes += 1
    status = status === 'open' ? 'fixed' : 'open'
    put(review, largeReview(9, status))
  }
  expect((await statsOf($, review)).reports).toBe(10)
  expect(changes).toBe(2)
})

test('stats made anew count on from a review file that a write shrinks right after it was too large for one read', async () => {
  const { $, put, after } = fake()
  const { review, settings } = pathsOf('shrunk')
  put(settings, '{}')
  put(review, largeReview(-100))
  // A write takes the file under the most one read gives once its whole read was refused
  after.refusal = () => {
    after.refusal = () => {}
    put(review, '# Review\n\n### A1. A summary\n- Status: fixed\n- Round: 4\n')
  }
  expect((await statsOf($, review)).reports).toBe(5)
})

test('a stats file whose look works and whose read fails keeps the stats read before, as one that does not parse', async () => {
  const { $, files, put, unreadable } = fake()
  const { review, settings, stats } = pathsOf('unread')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 1 }))
  const all = await statsOf($, review)
  // Another hand changes the file, which then does not read
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 2 }))
  unreadable.add(stats)
  expect(await statsOf($, review)).toBe(all)
  expect(all.roundAt).toBe(1)
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(2)
})

test('stats made anew are held unwritten while a range of a review file too large for one read fails', async () => {
  const { $, files, put, badRanges } = fake()
  const { review, settings, stats } = pathsOf('range')
  put(settings, '{}')
  put(review, largeReview(-100))
  badRanges.add(1024 * 1024)
  const all = await statsOf($, review)
  expect(all.reports).toBeUndefined()
  await writeStats($)
  expect(files.has(stats)).toBe(false)
  badRanges.clear()
  expect((await statsOf($, review)).reports).toBe(10)
})

test('stats made anew count on from the `- Round:` fields of lines of their own, not by a lone `\\r` or a separator', async () => {
  for (const end of ['\n', '\r\n']) {
    const { $, put } = fake()
    const { review, settings } = pathsOf(`return${end.length}`)
    put(settings, '{}')
    const lines = ['# Review', '', '### A1. A summary', '- Status: fixed', '- Round: 5']
    // Fields after a lone `\r`, and fields that one or a separator ends, which a `\n` alone ends
    const quoted = ['- Details: see\r- Round: 99', '- Round: 97\rx', '- Round: 98\u2028x', '- Round: 96\u2029x']
    put(review, [...lines, ...quoted, ''].join(end))
    expect((await statsOf($, review)).reports).toBe(6)
  }
})

test('stats made anew for a stats file that another hand deletes between the look and the read are written', async () => {
  const { $, files, put, vanishing } = fake()
  const { review, settings, stats } = pathsOf('deleted')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 1 }))
  vanishing.add(stats)
  const all = await statsOf($, review)
  expect(all.roundAt).toBeUndefined()
  all.roundAt = 5
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(5)
})

test('stats made anew keep their changes when a stats file another hand makes goes between the look and the read', async () => {
  const { $, files, put, vanishing } = fake()
  const { review, settings, stats } = pathsOf('made-gone')
  put(settings, '{}')
  const all = await statsOf($, review)
  all.roundAt = 5
  // Another hand makes the stats file, and deletes it again once the next call looked at it
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 1 }))
  vanishing.add(stats)
  expect(await statsOf($, review)).toBe(all)
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(5)
})

test('stats made anew that take their count when a stats file goes between the look and the read are written', async () => {
  const { $, files, put, unreadable, vanishing } = fake()
  const { review, settings, stats } = pathsOf('count-gone')
  put(settings, '{}')
  put(review, '# Review\n\n### A1. A summary\n- Status: fixed\n- Round: 4\n')
  unreadable.add(review)
  const all = await statsOf($, review)
  all.roundAt = 9
  // The review file reads again, and a stats file another hand makes goes once the next call looked
  unreadable.delete(review)
  put(stats, JSON.stringify({ reviewers: {}, roundAt: 1 }))
  vanishing.add(stats)
  const again = await statsOf($, review)
  expect(again).toBe(all)
  expect(again.reports).toBe(5)
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}')).toMatchObject({ reports: 5, roundAt: 9 })
})

test('stats made anew while every look at a stats file not made yet fails are written once a look works', async () => {
  const { $, files, put, failing } = fake()
  const { review, settings, stats } = pathsOf('twice')
  put(settings, '{}')
  // The look of statsOf and the look after the failed read both fail, so nothing is written
  failing.add(stats)
  const all = await statsOf($, review)
  all.roundAt = 5
  await writeStats($)
  expect(files.has(stats)).toBe(false)
  failing.delete(stats)
  expect(await statsOf($, review)).toBe(all)
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(5)
})

test('a stats file keeps only the values of the shapes the plugin keeps, and a reviewer with no tasks list has none', () => {
  const A = 'aaaaaaa1'
  const read = statsIn(
    JSON.stringify({
      reviewers: {
        'rw-a': { rounds: 1 },
        // As in the old rounds file
        'rw-b': { tasks: null, rounds: 'two', pending: [A], freedAt: 5 },
        'rw-c': 7,
        'rw-d': {
          tasks: [
            { snapshots: [A], kind: 'verifying', at: 1, start: { input: 3 }, taken: [{ kind: 'reviewing' }] },
            { at: 2 },
            { kind: 'reviewing', at: 3 },
            { snapshots: [], kind: 'reviewing', at: 4 },
            { snapshots: [A, 1], kind: 'reviewing', at: 5 },
          ],
          rounds: 3,
          lastSeverities: { major: 1, minor: 'one' },
        },
      },
      agents: { a1: { input: 5, parent: 'b1' }, a2: null },
      withdrawnReport: [A],
      roundAt: 'soon',
    }),
  )
  expect(read).toEqual({
    reviewers: {
      'rw-a': { tasks: [], rounds: 1 },
      'rw-b': { tasks: [], rounds: 0 },
      'rw-d': {
        tasks: [{ snapshots: [A], kind: 'verifying', at: 1, start: { input: 3, output: 0, cost: 0 }, taken: [] }],
        rounds: 3,
        lastSeverities: { major: 1 },
      },
    },
    agents: { a1: { input: 5, output: 0, cost: 0, parent: 'b1' } },
    pausedReport: [A],
  })
  // A value of another shape leaves no key behind
  expect(Object.keys(read?.reviewers ?? {})).toEqual(['rw-a', 'rw-b', 'rw-d'])
  expect(Object.keys(read?.agents ?? {})).toEqual(['a1'])
  // A list of snapshots naming a commit of another shape, or none, reads as none
  for (const bad of [[A, 1], [], [A, ''], ['main'], [`${A}x`], [`main-${A}`], [1234567]]) {
    const lists = statsIn(
      JSON.stringify({
        reviewers: { 'rw-a': { rounds: 1, lastSnapshots: bad } },
        pausedReport: bad,
        roundSnapshots: bad,
        lastTask: { snapshots: bad, at: 1 },
      }),
    )
    expect(lists).toEqual({ reviewers: { 'rw-a': { tasks: [], rounds: 1 } } })
  }
  // A file with no reviewers holds no stats, as one half written
  expect(statsIn(JSON.stringify({ reviewers: [] }))).toBeUndefined()
  expect(statsIn('{"reviewers":')).toBeUndefined()
})

test("a stats file renamed from the old rounds file keeps each reviewer's last finding, by the highest number of its letter", () => {
  const reviewers = { 'rw-a': { rounds: 3 }, 'rw-b': { rounds: 1, lastFinding: 2 } }
  const read = statsIn(JSON.stringify({ reviewers, highest: { A: 7, B: 5 } }))
  expect(read?.reviewers).toEqual({
    'rw-a': { tasks: [], rounds: 3, lastFinding: 7 },
    'rw-b': { tasks: [], rounds: 1, lastFinding: 2 },
  })
})

test("a stats file renamed from the old rounds file keeps each reviewer's last result and its paused round", () => {
  const A = 'aaaaaaa1'
  // rw-b's round paused at 9000, after it ran 3000 from 5000, which the old count left out
  const carried = { kind: 'verifying', ms: 3000, at: 5000, snapshots: [A], start: { input: 1, output: 0, cost: 0 } }
  const reviewers = {
    'rw-a': { pending: [], rounds: 4, lastRoundAt: 4000 },
    'rw-b': { pending: [], rounds: 2, lastRoundAt: 2000, carried, withdrawnAt: 9000 },
    // A carried round with no pause, and one in a stats file of tasks, both as by a hand
    'rw-c': { pending: [], rounds: 2, carried },
    'rw-d': { tasks: [], rounds: 2, carried, withdrawnAt: 9000 },
  }
  const read = statsIn(JSON.stringify({ reviewers }))
  expect(read?.reviewers).toEqual({
    'rw-a': { tasks: [], rounds: 4, lastResultAt: 4000 },
    'rw-b': {
      tasks: [{ snapshots: [A], kind: 'verifying', at: 5000, roundAt: 5000, msBeforePause: 3000, pausedAt: 9000 }],
      rounds: 3,
      lastResultAt: 2000,
      lastPauseAt: 9000,
      freeTotal: { input: 1, output: 0, cost: 0 },
    },
    'rw-c': { tasks: [], rounds: 2 },
    'rw-d': { tasks: [], rounds: 2, lastPauseAt: 9000 },
  })
})

test('a stats file whose move fails is logged, and the next write holds its change', async () => {
  const { $, logged, files, put, moves } = fake()
  const { review, settings, stats } = pathsOf('unmoved')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {} }))
  ;(await statsOf($, review)).roundAt = 3
  moves.failing = true
  await writeStats($)
  expect(logged).toEqual([expect.stringContaining(`the stats file ${stats} was not written: no space left`)])
  moves.failing = false
  ;(await statsOf($, review)).turnEndAt = 4
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}')).toMatchObject({ roundAt: 3, turnEndAt: 4 })
})
