import { expect, mock, test } from 'claude-code/testing'

// The turn hooks over files, a clock and the review atom of the test's own, with no session.start,
// so that no poll runs: a turn that starts before the review is known counts from its own start
const M = 60000
const REVIEW = '/repo/.claude/reviews/x.review'
const ROUNDS = '/repo/.claude/reviews/x.rounds.json'
const STATE = '/repo/.claude/reviews/x.state.json'

test('a turn that starts before the review is known counts from its own start, as the turn hooks note it', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const files = new Map<string, { text: string; mtimeMs: number }>()
  let tick = 0
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (tick += 1) })
  // A process died in a turn from 85m, with 20m fixed before it
  put(STATE, '{}')
  put(ROUNDS, JSON.stringify({ reviewers: {}, highest: {}, firstResultAt: 80 * M, fixedMs: 20 * M, turnAt: 85 * M }))
  let known = ''
  on('state.get', ($, e, next) => {
    if (JSON.stringify(e).includes('"review"')) return { value: { value: { shape: 'review-1', value: known }, version: 1 } }
    return next(e)
  })
  on('fs.stat', ($, e) => {
    const file = files.get(e.path)
    return file === undefined ? { deny: `ENOENT: ${e.path}` } : { value: { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
  })
  on('fs.read', ($, e) => {
    const file = files.get(e.path)
    return file === undefined ? { deny: `ENOENT: ${e.path}` } : { value: file.text }
  })
  on('fs.write', ($, e) => {
    put(e.path, String(e.text))
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    const [command, from = '', to = ''] = e.argv
    const file = files.get(from)
    const ran = (exitCode: number) => ({
      value: { exitCode, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (command !== 'mv' || file === undefined) return ran(1)
    files.delete(from)
    put(to, file.text)
    return ran(0)
  })
  on('turn.start', () => ({ turnId: 't1' }))
  on('turn.complete', () => ({ text: 'done' }))
  await $.turn.start({ text: 'go on', turnId: 't1' })
  // The poll recalls the review after the turn's start found none
  known = REVIEW
  await clock.advance(5 * M)
  await $.turn.complete({ answer: 'done', durationMs: 5 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.settle()
  const rounds = JSON.parse(files.get(ROUNDS)?.text ?? '{}')
  expect([rounds.fixedMs / M, rounds.turnAt]).toEqual([25, undefined])
})

// A point a stand-in waits at once it is armed, which tells the test it got there
function gate() {
  let reach = () => {}
  let release = () => {}
  const reached = new Promise<void>(resolve => (reach = resolve))
  const released = new Promise<void>(resolve => (release = resolve))
  return { reached, release, wait: () => (reach(), released) }
}

test('a queued turn that starts inside the end of a turn not noted leaves that end its own flag', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const files = new Map<string, { text: string; mtimeMs: number }>()
  let tick = 0
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (tick += 1) })
  // A process died in a turn from 85m, with 20m fixed before it
  put(STATE, '{}')
  put(ROUNDS, JSON.stringify({ reviewers: {}, highest: {}, firstResultAt: 80 * M, fixedMs: 20 * M, turnAt: 85 * M }))
  let known = ''
  // The end's read of the rounds file, and the queued turn's read of the review, held while armed
  let statsLeft = Infinity
  const end = gate()
  let start: ReturnType<typeof gate> | undefined
  on('state.get', async ($, e, next) => {
    if (!JSON.stringify(e).includes('"review"')) return next(e)
    const held = start
    start = undefined
    if (held !== undefined) await held.wait()
    return { value: { value: { shape: 'review-1', value: known }, version: 1 } }
  })
  on('fs.stat', async ($, e) => {
    if (e.path === ROUNDS && (statsLeft -= 1) === 0) await end.wait()
    const file = files.get(e.path)
    return file === undefined
      ? { deny: `ENOENT: ${e.path}` }
      : { value: { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
  })
  on('fs.read', ($, e) => {
    const file = files.get(e.path)
    return file === undefined ? { deny: `ENOENT: ${e.path}` } : { value: file.text }
  })
  on('fs.write', ($, e) => {
    put(e.path, String(e.text))
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    const [command, from = '', to = ''] = e.argv
    const file = files.get(from)
    const ran = (exitCode: number) => ({
      value: { exitCode, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (command !== 'mv' || file === undefined) return ran(1)
    files.delete(from)
    put(to, file.text)
    return ran(0)
  })
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  // The turn starts before the review is known, which a tool call then names
  await $.turn.start({ text: 'go on', turnId: 't1' })
  known = REVIEW
  await clock.advance(5 * M)
  // Hold the end at its second read of the rounds file, after noteActive's,
  // past its check of a turn under way
  statsLeft = 2
  const ending = $.turn.complete({ answer: 'done', durationMs: 5 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await end.reached
  // The queued turn starts there, and is held at its own read of the review, its flag already set
  start = gate()
  const held = start
  const starting = $.turn.start({ text: 'queued', turnId: 't2' })
  await held.reached
  end.release()
  await ending
  held.release()
  await starting
  await clock.settle()
  const rounds = JSON.parse(files.get(ROUNDS)?.text ?? '{}')
  expect([rounds.fixedMs / M, rounds.turnAt / M]).toEqual([25, 545])
})
