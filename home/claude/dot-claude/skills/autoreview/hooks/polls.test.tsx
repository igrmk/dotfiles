import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

import { noteResultIn, noteSentIn } from './register'
import type { Stats } from './register'
import type { Board } from '../types'

// The polls, which a session.start runs,
// over files, a store, git's answers and the review atom of the test's own
const M = 60000
const REVIEW = '/repo/.claude/reviews/x.review'
const STATS = '/repo/.claude/reviews/x.stats.json'
const SETTINGS = '/repo/.claude/reviews/x.settings.json'
const Y_REVIEW = '/repo/.claude/reviews/y.review'
const Y_SETTINGS = '/repo/.claude/reviews/y.settings.json'
const START = { cwd: '/repo', surface: 'terminal', isInteractive: true } as const

// A read's answer, its range alone when it names one, as the engine gives it,
// which refuses to read a file over 4 MiB whole,
// and gives U+FFFD where a range cuts a character, as the half of one of two UTF-16 units
const LIMIT = 4 * 1024 * 1024
function rangeOf(path: string, text: string, range: { offset?: number; length?: number }) {
  if (range.offset === undefined && range.length === undefined && text.length > LIMIT) {
    return { deny: `$.fs.read: ${path} refused: the file is over the ${LIMIT}-byte limit` }
  }
  const offset = range.offset ?? 0
  const piece = text.slice(offset, offset + (range.length ?? text.length))
  return { value: piece.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '\uFFFD') }
}

// Files of the test's own, which the plugin stats, reads, lists, writes, moves and deletes,
// and the review the plugin names, from the one given, as it last set it,
// and git's answers to the other commands, by their arguments, as `git` gives them,
// else a failure,
// with the paths whose stats fail other than as missing, in `failing`,
// and those whose look works and whose read fails, in `unreadable`,
// and every review the plugin named, the last one last, in `named`,
// and every board it wrote, the last one last, in `boards`,
// and every usage of Codex's plan it kept, the last one last, in `codexWeeks`,
// and the reviewers nudged at each change of them, the last one last, in `nudges`,
// and what a whole read does once it refused a file too large for one read, in `after`
function filesOf(on: On, review = REVIEW, git: (argv: readonly string[]) => string | undefined = () => undefined) {
  const failing = new Set<string>()
  const unreadable = new Set<string>()
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const named = [review]
  const boards: Board[] = []
  const codexWeeks: unknown[] = []
  const nudges: string[][] = []
  const after = { refusal: (_: string) => {} }
  let version = 1
  let tick = 0
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (tick += 1) })
  on('state.get', ($, e, next) =>
    (e as { key?: string }).key === 'review'
      ? { value: { value: { shape: 'review-1', value: named.at(-1) }, version } }
      : next(e),
  )
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: { value?: unknown } }
    if (set.key === 'board') boards.push(set.value?.value as Board)
    if (set.key === 'codexUsage') codexWeeks.push(set.value?.value)
    if (set.key === 'nudged') nudges.push(Object.keys(set.value?.value ?? {}))
    if (set.key !== 'review') return next(e)
    named.push(String(set.value?.value ?? ''))
    version += 1
    return { value: { isSet: true as const, version } }
  })
  on('fs.stat', ($, e) => {
    if (failing.has(e.path)) return { deny: `stat ${e.path} failed: EIO` }
    const file = files.get(e.path)
    return file === undefined
      ? { deny: `stat ${e.path} failed: ENOENT` }
      : { value: { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
  })
  on('fs.read', ($, e) => {
    if (unreadable.has(e.path)) return { deny: `read ${e.path} failed: EIO` }
    const file = files.get(e.path)
    if (file === undefined) return { deny: `read ${e.path} failed: ENOENT` }
    const read = rangeOf(e.path, file.text, e)
    if ('deny' in read) after.refusal(e.path)
    return read
  })
  on('fs.list', ($, e) => ({
    value: [...files].flatMap(([path, file]) => {
      const name = path.slice(e.path.length + 1)
      if (!path.startsWith(`${e.path}/`) || name.includes('/')) return []
      return [{ name, kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false }]
    }),
  }))
  on('fs.write', ($, e) => {
    put(e.path, String(e.text))
    return { value: undefined }
  })
  on('process.run', ($, e) => {
    const [command, from = '', to = ''] = e.argv
    const ran = (exitCode: number, stdout = '') => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (command === 'rm') {
      files.delete(e.argv.at(-1) ?? '')
      return ran(0)
    }
    if (command === 'mv') {
      const file = files.get(from)
      if (file === undefined) return ran(1)
      files.delete(from)
      put(to, file.text)
      return ran(0)
    }
    const out = git(e.argv)
    return out === undefined ? ran(1) : ran(0, out)
  })
  // A store of the test's own, empty at the start
  const store = new Map<string, string>()
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
    store.set(e.key, String(e.value))
    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  // Each call's permission check allows it
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('tool.run', () => ({ result: 'done' }))
  return { files, put, failing, unreadable, named, boards, codexWeeks, nudges, after }
}

// git's answers in the work's checkout, /work, whose HEAD is a commit past the snapshot:
// the snapshot script's status of a tree with no changes and the tree a snapshot taken now holds,
// the snapshot's tree, which is another, and HEAD's commit, the snapshot's and its parent's
function workAt(snapshot: string, head: string) {
  return (argv: readonly string[]): string | undefined => {
    const [command = '', ...args] = argv
    if (command.endsWith('/snapshot')) return args[0] === 'status' ? '/work\0## main\0' : 'tree-now'
    if (command !== 'git' || args[0] !== 'rev-parse') return undefined
    if (args[1] === `${snapshot}^{tree}`) return 'tree-then'
    if (args[1] === 'HEAD') return [head, snapshot, 'f'.repeat(40)].join('\n')
    return undefined
  }
}

// The rest of an engine that a session.start, and so the polls, run against, with no panes,
// the agents given, the session's usage that `usage` gives for the arguments of its read,
// the repository's root given, if any,
// the reads that never answer while `stuck` names them, `agent.list` or `session.usage`,
// and the lines of the debug log, which go to `logged`
type Rest = {
  agents?: AgentInfo[]
  usage?: (args: { breakdown?: string } | undefined) => object
  root?: string
  stuck?: Set<string>
  logged?: string[]
}
const never = new Promise<never>(() => {})
function started(on: On, { agents = [], usage, root, stuck = new Set(), logged = [] }: Rest = {}) {
  on('ui.log', (_, e) => {
    logged.push(e.text)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: false as const, reason: 'the test draws no pane' } }))
  on('env.get', () => ({ value: '/home/u' }))
  on('session.start', () => ({ cwd: '/repo' }))
  on('session.usage', (_, e) =>
    stuck.has('session.usage')
      ? never
      : {
          value: (usage?.(e as { breakdown?: string } | undefined) ?? {
            startedAt: 0,
            context: { window: 200000 },
            rateLimits: [],
          }) as never,
        },
  )
  on('session.repo', () => ({ value: root === undefined ? null : { root, remote: null, internal: false, name: null } }))
  on('agent.list', () => (stuck.has('agent.list') ? never : { value: agents }))
  on('command.register', (_, e) => ({ value: { command: (e as { name: string }).name } }))
  on('session.id', () => ({ value: 's' }))
}

// A reviewer's agent, of ID `${name's letter}1`, as the agent list gives it while it runs
const running = (name: string): AgentInfo => ({
  id: `${name.slice(-1)}1`, description: name, type: 'autoreview:reviewer', status: 'running', kind: 'local_agent',
  taskStatus: 'running', label: name, startTime: 0, cwd: '/repo', tokenCount: 0, tokenSamples: [], hasRow: true,
})

// The names of the reviewers of the last board
const namesOf = (boards: Board[]) => boards.at(-1)?.reviewers.map(one => one.name)

// The notices the plugin sends this session, each of which enters
function noticesOf(on: On) {
  const notices: string[] = []
  on('prompt.submit', ($, e) => {
    notices.push(e.text)
    return { text: e.text }
  })
  return notices
}

// The settings file of a review, which gives a devSession and reviewers of agents `${letter}1`
const settingsOf = (devSession: string, names: string[], more: object = {}) =>
  JSON.stringify({ devSession, reviewers: names.map(name => ({ name, agent: `${name.slice(-1)}1` })), ...more })

// Write a file by the main loop's Write call
async function write($: Engine, path: string): Promise<void> {
  await $.tool.call({ tool: 'Write', file_path: path, content: '{}', tool_use_id: `toolu_${path}` } as never)
}

// Launch a reviewer with its first task, in its worktree as given, which no git checks here
async function launch($: Engine, name: string, task: string): Promise<void> {
  await $.agent.spawn({
    tool_use_id: `toolu_${name}`,
    prompt: `This is a reviewer for the fixing session.\n\n${task}\nThe review file is ${REVIEW}.`,
    description: name,
    subagentType: 'autoreview:reviewer',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    cwd: `/repo/.claude/worktrees/x-${name}`,
  })
}

// Commits, and the messages of the autoreview skill about a commit:
// a full review's task and a check's of a snapshot in a checkout, a pause, and a result
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(letter => letter.repeat(40)) as [
  string, string, string, string, string,
]
const review = (commit: string, where = '/repo') =>
  `Snapshot ${commit}: run /code-review on this report.\n${where}: ${commit}`
const report = (commit: string, where = '/repo') =>
  `Snapshot ${commit}: run /check-fixes on this report.\n${where}: ${commit}`
const pause = (commit: string) => `Pause the task at snapshot ${commit}.\n\nStop working on it.`
const result = (commit: string) => `Result for snapshot ${commit}.\n\nNothing left.`

// Note in the stats a message this session sent a reviewer of agent `${letter}1` at a time,
// or the reviewer's result
const sentIn = (all: Stats, name: string, text: string, at: number) =>
  noteSentIn(all, name, `${name.slice(-1)}1`, text, at, false, undefined)
const resultIn = (all: Stats, name: string, text: string, at: number) =>
  noteResultIn(all, name, `${name.slice(-1)}1`, text, at, false)

// Send a reviewer a message by the main loop's SendMessage call
let sends = 0
async function send($: Engine, to: string, message: string): Promise<void> {
  await $.tool.call({ tool: 'SendMessage', to, message, tool_use_id: `toolu_send${(sends += 1)}` } as never)
}

// End a turn of a reviewer of agent `${letter}1` with its answer, for the reason given,
// or of the main loop with no name
async function turnEnd($: Engine, name: string | undefined, answer: string, reason = 'answer'): Promise<void> {
  await $.turn.complete({
    answer, durationMs: M, isAborted: reason === 'aborted', turnId: 't1', reason,
    ...(name !== undefined && { agentId: `${name.slice(-1)}1` }),
  } as never)
}

test("a poll that finds the settings file gone deletes the ended review's stats file", { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(files.has(STATS)).toBe(true)
  // The review ends, which deletes its settings file
  files.delete(SETTINGS)
  await clock.advance(M)
  expect(files.has(STATS)).toBe(false)
})

test("a review of a colleague's MR is marked by the review-human skill's sentence in its review file's header", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, unreadable, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  // The sentence quoted in a finding marks nothing
  put(REVIEW, [
    '# Review', '',
    '### A1. A finding', '- Status: open', '- Severity: minor', '- Category: docs',
    '- Details: The review-human skill writes "Each open finding is one comment to paste on its anchor line."', '',
  ].join('\n'))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.isHumanReview).toBeUndefined()
  // The header's sentence marks the review, wrapped over lines after a heading quoted in a fence
  const human = [
    '# Review of MR !12', '',
    'A finding is laid out as:', '', '```', '### A1. `src/a.ts:3`', '```', '',
    'Each open finding is one comment', 'to paste on its anchor line.', '',
    '### A1. `src/a.ts:3`', '- Status: open', '',
  ].join('\n')
  put(REVIEW, human)
  await clock.advance(M)
  expect(boards.at(-1)?.isHumanReview).toBe(true)
  // A review file that does not read keeps the mark
  unreadable.add(REVIEW)
  put(REVIEW, human)
  await clock.advance(M)
  expect(boards.at(-1)?.isHumanReview).toBe(true)
})

test("the review-human skill's sentence marks the review after a heading that a lone `\\r` begins in the header", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  // A line of the header holds a heading after a lone `\r`, which starts no finding
  put(REVIEW, [
    '# Review of MR !12\r### A1. `src/a.ts:3`', '',
    'Each open finding is one comment to paste on its anchor line.', '',
    '### A1. `src/a.ts:3`', '- Status: open', '',
  ].join('\n'))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.isHumanReview).toBe(true)
})

test("DEV's row gives the engine's local estimate of its context before its first response", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  const breakdowns: string[] = []
  started(on, {
    usage: args => {
      if (args?.breakdown !== undefined) breakdowns.push(args.breakdown)
      const breakdown = args?.breakdown === undefined ? {} : { breakdown: { totalTokens: 50000 } }
      return { startedAt: 0, context: { window: 200000, ...breakdown }, rateLimits: [] }
    },
  })
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.developer?.context).toEqual({ tokens: 50000, percent: 25, isEstimate: true })
  // An estimate that sends no request
  expect([...new Set(breakdowns)]).toEqual(['summary'])
})

test('a report that launches carried starts a round once every reviewer holds it, from the earliest launch', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  on('agent.spawn', ($, e) => ({ model: 'claude-opus-5-5', agentId: `${e.description.slice(-1)}1` }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  // A launch that rw-b alone holds starts none
  await launch($, 'rw-b', report(C))
  await clock.advance(M)
  expect(JSON.parse(files.get(STATS)?.text ?? '{}').reports).toBeUndefined()
  // rw-a's launch with the same report starts it, from rw-b's
  await launch($, 'rw-a', report(C))
  await clock.advance(M)
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect([stats.reports, stats.roundAt / M]).toEqual([1, 541])
  expect(boards.at(-1)?.developer?.rounds).toBe(1)
})

test('a report that a launch carries starts a round though a reviewer the user paused does not hold it', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on)
  const reviewers = [{ name: 'rw-a', agent: 'a1' }, { name: 'rw-b', agent: 'b1', paused: true }]
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  await launch($, 'rw-a', report(C))
  await clock.advance(M)
  expect(JSON.parse(files.get(STATS)?.text ?? '{}').reports).toBe(1)
})

for (const isPaused of [false, true]) {
  const what = isPaused ? 'is paused with the round going on for the others' : 'takes the report back'
  test(`a reviewer ${isPaused ? 'the user paused' : 'with no mark'} whose task a message pauses ${what}`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { files, put, boards } = filesOf(on)
    const reviewers = [{ name: 'rw-a', agent: 'a1' }, { name: 'rw-b', agent: 'b1', ...(isPaused && { paused: true }) }]
    put(SETTINGS, JSON.stringify({ devSession: 's', reviewers }))
    put(REVIEW, '# Review\n')
    const all: Stats = { reviewers: {} }
    for (const name of ['rw-a', 'rw-b']) sentIn(all, name, report(C), 500 * M)
    // rw-a has handed back its result, so no poll finds the report with every reviewer that runs
    resultIn(all, 'rw-a', result(C), 510 * M)
    put(STATS, JSON.stringify(all))
    started(on)
    await $.session.start(START)
    await clock.advance(M)
    await send($, 'b1', pause(C))
    await clock.advance(M)
    expect(JSON.parse(files.get(STATS)?.text ?? '{}').reports).toBe(isPaused ? 1 : 0)
    const [a, b] = boards.at(-1)?.reviewers ?? []
    expect([a?.isPaused, a?.pausedAt]).toEqual([undefined, undefined])
    expect([b?.isPaused, b?.pausedAt]).toEqual(isPaused ? [true, 541 * M] : [undefined, undefined])
  })
}

test('a reviewer the user paused brings no notice while it stays quiet, and another does', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on)
  const notices = noticesOf(on)
  // A mark that is false is none
  const reviewers = [{ name: 'rw-a', agent: 'a1', paused: false }, { name: 'rw-b', agent: 'b1', paused: true }]
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  on('turn.start', () => ({ turnId: 't' }))
  started(on, { agents: [running('rw-a'), running('rw-b')] })
  await $.session.start(START)
  await clock.advance(M)
  for (const name of ['rw-a', 'rw-b']) {
    await send($, name, report(A))
    await $.turn.start({ text: 'go', turnId: name, agentId: `${name.slice(-1)}1` } as never)
  }
  await clock.advance(11 * M)
  expect(notices.map(text => text.slice(0, 4))).toEqual(['rw-a'])
})

test('no quiet reviewer brings a notice while the user has the review paused', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  on('turn.start', () => ({ turnId: 't' }))
  started(on, { agents: [running('rw-a')] })
  await $.session.start(START)
  await clock.advance(M)
  await send($, 'rw-a', report(A))
  await $.turn.start({ text: 'go', turnId: 'a', agentId: 'a1' } as never)
  await clock.advance(11 * M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({ status: 'busy', task: 'verifying' })
  expect(notices).toEqual([])
})

test('a report that a launch carries starts no round while another reviewer holds it only paused', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  put(REVIEW, '# Review\n')
  // rw-b's report, which started a round, is paused, which takes the round back
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-b', report(C), 500 * M)
  sentIn(all, 'rw-b', pause(C), 510 * M)
  put(STATS, JSON.stringify(all))
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  await launch($, 'rw-a', report(C))
  await clock.advance(M)
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.roundSnapshots).toBeUndefined()
  expect(stats.reports).toBe(0)
})

test('a snapshot whose checkout is gone gets no row, as nothing there tells whether the work moved on', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on, REVIEW, workAt(C, E))
  put('/work', '')
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // The newest task names a checkout that is there and one that is gone
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', `Snapshots ${C}, ${D}: run /code-review on this report.\n/work: ${C}\n/gone: ${D}`, 500 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.snapshots.map(one => one.commit)).toEqual([C])
})

test('the work moving past the snapshot brings no notice while this session waits on the user within its turn', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW, workAt(C, E))
  const notices = noticesOf(on)
  put('/work', '')
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // rw-a's task at the snapshot ended, and a commit moved the work past it
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(C, '/work'), 400 * M)
  resultIn(all, 'rw-a', result(C), 410 * M)
  put(STATS, JSON.stringify(all))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  on('session.state', ($, e) => ({ status: e.status }))
  started(on)
  await $.session.start(START)
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(10 * M)
  expect(notices).toEqual([])
  // Once the turn ends, the notice goes after its wait
  await $.session.state({ status: 'busy' })
  await $.turn.complete({ answer: 'done', durationMs: 10 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.advance(10 * M)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatch(`The work has moved from snapshot ${C.slice(0, 8)} to ${E.slice(0, 8)} with no task out`)
})

test('the work moving past the snapshot brings no notice while every reviewer is paused by itself', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW, workAt(C, E))
  const notices = noticesOf(on)
  put('/work', '')
  const settings = (a: unknown, g: unknown) =>
    JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1', paused: a }, { name: 'rw-g', codex: true, paused: g }] })
  put(SETTINGS, settings(true, 'limit'))
  put(REVIEW, '# Review\n')
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(C, '/work'), 400 * M)
  resultIn(all, 'rw-a', result(C), 410 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(10 * M)
  expect(notices).toEqual([])
  put(SETTINGS, settings(true, undefined))
  await clock.advance(10 * M)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatch('The work has moved from snapshot')
})

test('the work moving past the snapshot brings a notice while the reviewers hold only paused tasks', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW, workAt(C, E))
  const notices = noticesOf(on)
  put('/work', '')
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // rw-a's task at the snapshot is dropped, which pauses it, and a commit moved the work past it
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(C, '/work'), 400 * M)
  sentIn(all, 'rw-a', `Drop the task at snapshot ${C}.\n\nStop working on it.`, 410 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(10 * M)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatch(`The work has moved from snapshot ${C.slice(0, 8)} to ${E.slice(0, 8)} with no task out`)
})

for (const [pathOf, count] of [
  [{ '@0': '/work', '@1': '/gone' }, 1],
  [{ '@0': '/gone', '@1': '/gone' }, 0],
  // Older stats give one path for a commit
  [{ [C]: '/work' }, 2],
] as const) {
  test(`two checkouts at one commit have a row each while they exist, by ${JSON.stringify(pathOf)}`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { put, boards } = filesOf(on, REVIEW, workAt(C, C))
    put('/work', '')
    put(SETTINGS, settingsOf('s', ['rw-a']))
    put(REVIEW, '# Review\n')
    put(STATS, JSON.stringify({ reviewers: {}, lastTask: { snapshots: [C, C], at: 400 * M, pathOf } }))
    started(on)
    await $.session.start(START)
    await clock.advance(M)
    expect(boards.at(-1)?.snapshots).toHaveLength(count)
  })
}

test('a review file that leaves findings out brings one notice, not while this session waits on the user within its turn', { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n\n### A1. No status\n- Category: docs\n- Severity: minor\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  on('session.state', ($, e) => ({ status: e.status }))
  started(on)
  await $.session.start(START)
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(10 * M)
  expect(notices).toEqual([])
  // Once the turn ends, the notice goes a minute later, and once for the same lacks
  await $.session.state({ status: 'busy' })
  await $.turn.complete({ answer: 'done', durationMs: 10 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.advance(3 * M)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatch(
    "leaves findings out of the Autoreview Findings pane's counts: A1 has no `- Status:` field under the heading",
  )
  await clock.advance(10 * M)
  expect(notices).toHaveLength(1)
})

test('a review file with a heading that names no finding brings a notice naming it', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards, unreadable } = filesOf(on, REVIEW)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  const review = '# Review\n\n### A1. A finding\n- Status: open\n- Category: docs\n- Severity: minor\n\n### Notes\n'
  put(REVIEW, review)
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  await clock.advance(3 * M)
  const unnamed = '`### Notes` names no finding, so set-fields edits nothing in the review file'
  expect([boards.at(-1)?.uncounted, boards.at(-1)?.unnamed]).toEqual([[], unnamed])
  expect(notices).toEqual([`${unnamed}. Fix the review file per the review-file skill.`])
  // A review file that changes and then does not read keeps the headings named
  unreadable.add(REVIEW)
  put(REVIEW, review)
  await clock.advance(M)
  expect(boards.at(-1)?.unnamed).toBe(unnamed)
})

test('a new heading that names no finding brings a new notice, though what a finding lacks stays', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  for (const [i, heading] of ['### Notes', '### Ideas'].entries()) {
    put(REVIEW, `# Review\n\n### A1. No status\n- Category: docs\n- Severity: minor\n\n${heading}\n`)
    await clock.advance(3 * M)
    expect(notices).toHaveLength(i + 1)
    expect(notices[i]).toMatch(`\`${heading}\` names no finding`)
  }
})

test('a finding with no letter in its ID is named in the pane, and in a notice only for its status', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on, REVIEW)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n\n### 1. A finding\n- Status: open\n\n### 2. Another\n- Status: open\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  await clock.advance(3 * M)
  expect(boards.at(-1)?.uncounted).toEqual(['1, 2 have no letter in the ID'])
  expect(notices).toEqual([])
  put(REVIEW, '# Review\n\n### 1. A finding\n- Status: open\n\n### 2. Another\n')
  await clock.advance(3 * M)
  const lack = '2 has no `- Status:` field under the heading'
  expect(boards.at(-1)?.uncounted).toEqual(['1, 2 have no letter in the ID', lack])
  expect(notices).toEqual([
    `The review file leaves findings out of the Autoreview Findings pane's counts: ${lack}. ` +
      'Fix the review file per the review-file skill.',
  ])
})

for (const [settings, pausedWindow] of [
  [{ paused: 'weekly' }, 'seven_day'],
  [{ paused: 'user', pausedBy: 'weekly' }, 'seven_day'],
  [{ paused: 'user', pausedBy: 'five-hour' }, 'five_hour'],
  [{ paused: 'user' }, undefined],
  [{ paused: 'user', pausedBy: 'monthly' }, undefined],
  [{ pausedBy: 'weekly' }, undefined],
] as const) {
  test(`the board names the window whose limit paused the review for ${JSON.stringify(settings)}`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { put, boards } = filesOf(on)
    put(SETTINGS, settingsOf('s', ['rw-a'], settings))
    put(REVIEW, '# Review\n')
    put(STATS, JSON.stringify({ reviewers: {} }))
    started(on)
    await $.session.start(START)
    await clock.advance(1000)
    expect(boards.at(-1)?.isPaused).toBe('paused' in settings)
    expect(boards.at(-1)?.pausedWindow).toBe(pausedWindow)
  })
}

test('a review file that leaves findings out brings no notice while the review is paused', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n\n### A1. No status\n- Category: docs\n- Severity: minor\n\n### Notes\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  await clock.advance(10 * M)
  expect(notices).toEqual([])
})

test('a lacks notice that does not enter goes again a minute later, and once it enters, no more', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW)
  const notices: string[] = []
  on('prompt.submit', ($, e) => {
    notices.push(e.text)
    return notices.length === 1 ? { drop: 'a Stop stands' } : { text: e.text }
  })
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n\n### A1. No status\n- Category: docs\n- Severity: minor\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  await clock.advance(90000)
  expect(notices).toHaveLength(1)
  await clock.advance(90000)
  expect(notices).toHaveLength(2)
  await clock.advance(10 * M)
  expect(notices).toHaveLength(2)
})

test('a failed look at the review this session names anew shows none of the rows of the one named before', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, failing, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(namesOf(boards)).toEqual(['rw-a'])
  // Another session takes the review, and this session writes the settings file of its next one,
  // at which the look then fails
  put(SETTINGS, settingsOf('other', ['rw-a']))
  put(Y_SETTINGS, settingsOf('s', ['rw-b']))
  put(Y_REVIEW, '# Review\n')
  failing.add(Y_SETTINGS)
  await write($, Y_SETTINGS)
  await clock.advance(M)
  expect(namesOf(boards)).toEqual([])
})

test('a review that another session took and this session took back shows none of its old rows while its look fails', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, failing, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(namesOf(boards)).toEqual(['rw-a'])
  // Another session takes the review, which this session then forgets
  put(SETTINGS, settingsOf('other', ['rw-a']))
  await clock.advance(M)
  expect(namesOf(boards)).toEqual([])
  // This session takes the review back with a new reviewer,
  // and the look at its settings file fails
  put(SETTINGS, settingsOf('s', ['rw-b']))
  failing.add(SETTINGS)
  await write($, SETTINGS)
  await clock.advance(M)
  expect(namesOf(boards)).toEqual([])
})

test("a later review of an ended review's file reports its own stats file that does not parse, from when it did", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  put(STATS, '{ "reviewers": {}, }')
  started(on)
  await $.session.start(START)
  await clock.advance(2 * M)
  expect(boards.at(-1)?.error?.text).toBe(`${STATS} does not parse`)
  // The review ends
  files.delete(SETTINGS)
  await clock.advance(M)
  expect(boards.at(-1)?.error).toBeUndefined()
  // A later review of the file starts, with a stats file half written
  const startedAt = clock.now()
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(STATS, '{ "reviewers": ')
  await write($, SETTINGS)
  await clock.advance(2 * M)
  expect(boards.at(-1)?.error?.text).toBe(`${STATS} does not parse`)
  expect(boards.at(-1)?.error?.since).toBeGreaterThanOrEqual(startedAt)
})

test('a stats file whose look works and whose read fails is reported in the pane as one that does not read', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, unreadable, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  unreadable.add(STATS)
  started(on)
  await $.session.start(START)
  await clock.advance(2 * M)
  expect(boards.at(-1)?.error?.text).toBe(`${STATS} does not read`)
})

for (const isReadFirst of [false, true]) {
  const [first, then] = isReadFirst ? ['read', 'parse'] : ['parse', 'read']
  test(`a stats file that does not ${first} and then does not ${then} is reported so, from when it first failed`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { put, unreadable, boards } = filesOf(on)
    put(SETTINGS, settingsOf('s', ['rw-a']))
    put(REVIEW, '# Review\n')
    const fail = (how: string) => {
      put(STATS, how === 'read' ? '{ "reviewers": {} }' : '{ "reviewers": ')
      if (how === 'read') unreadable.add(STATS)
      else unreadable.delete(STATS)
    }
    fail(first)
    started(on)
    await $.session.start(START)
    await clock.advance(2 * M)
    // From the session's start, when it was first found unread, though the pane says so later
    expect(boards.at(-1)?.error).toEqual({ text: `${STATS} does not ${first}`, since: 540 * M })
    fail(then)
    // The first poll after the change comes within the slowest poll's wait, and gives the new cause
    await clock.advance(M / 2)
    expect(boards.at(-1)?.error).toEqual({ text: `${STATS} does not ${then}`, since: 540 * M })
  })
}

test("a reviewer's row holding only a paused task shows what that task's round spent", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A round that took 200 tokens of input, then one paused after 400
  const agent = { input: 100, output: 10, cost: 1, parent: '' }
  const all: Stats = { reviewers: {}, agents: { a1: agent } }
  sentIn(all, 'rw-a', review(A), 400 * M)
  Object.assign(agent, { input: 300, output: 30, cost: 2 })
  resultIn(all, 'rw-a', result(A), 410 * M)
  sentIn(all, 'rw-a', report(B), 500 * M)
  Object.assign(agent, { input: 700, output: 70, cost: 5 })
  sentIn(all, 'rw-a', pause(B), 530 * M)
  // What the reviewer spends after the pause goes on the paused task too
  Object.assign(agent, { input: 750, output: 75, cost: 6 })
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.roundTokens).toEqual({ input: 450, output: 45 })
})

for (const start of [{ input: 100, output: 10, cost: 1 }, undefined]) {
  const what = start === undefined ? 'no spending, with no start' : 'what that round spent since its start'
  test(`a reviewer's row holding only a round paused under the old rounds file shows ${what}`, async ($, on) => {
    const clock = mock.clock(on, { now: 450 * M })
    const { put, boards } = filesOf(on)
    put(SETTINGS, settingsOf('s', ['rw-a']))
    put(REVIEW, '# Review\n')
    // The last round spent 455 tokens of input, and the round paused since began at 100
    const carried = { kind: 'reviewing', ms: 3 * M, at: 430 * M, snapshots: [A], start }
    const one = { pending: [], rounds: 2, lastRoundAt: 400 * M, lastRoundTotal: { input: 455, output: 0, cost: 0 } }
    const agents = { a1: { input: 300, output: 30, cost: 2, parent: '' } }
    put(STATS, JSON.stringify({ reviewers: { 'rw-a': { ...one, withdrawnAt: 440 * M, carried } }, agents }))
    started(on)
    await $.session.start(START)
    await clock.advance(M)
    // A round with no start of its spending shows none, rather than the last round's
    const row = boards.at(-1)?.reviewers[0]
    expect([row?.roundMs, row?.roundTokens]).toEqual([3 * M, start && { input: 200, output: 20 }])
  })
}

test("a reviewer's row holding only paused tasks shows it paused since the latest of their pauses", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A task under way and one queued behind it, paused one after the other
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-a', report(B), 505 * M)
  sentIn(all, 'rw-a', pause(A), 520 * M)
  sentIn(all, 'rw-a', pause(B), 530 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.pausedAt).toBe(530 * M)
})

test("a reviewer's row holding no task in a paused review shows no pause", async ($, on) => {
  const clock = mock.clock(on, { now: 440 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 400 * M)
  resultIn(all, 'rw-a', result(A), 430 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({ name: 'rw-a' })
  expect(boards.at(-1)?.reviewers[0]?.pausedAt).toBeUndefined()
})

test("a reviewer's row shows the paused round of a task that ran, not of one paused while queued", async ($, on) => {
  const clock = mock.clock(on, { now: 180 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A runs from 100m, B and C queue behind it, a pause names B alone,
  // A's result starts C, and C runs 30m before its pause
  const agent = { input: 100, output: 0, cost: 0, parent: '' }
  const all: Stats = { reviewers: {}, agents: { a1: agent } }
  sentIn(all, 'rw-a', review(A), 100 * M)
  sentIn(all, 'rw-a', report(B), 110 * M)
  sentIn(all, 'rw-a', report(C), 120 * M)
  sentIn(all, 'rw-a', pause(B), 130 * M)
  Object.assign(agent, { input: 200 })
  resultIn(all, 'rw-a', result(A), 140 * M)
  Object.assign(agent, { input: 605 })
  sentIn(all, 'rw-a', pause(C), 170 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({
    roundMs: 30 * M,
    prevRoundMs: 40 * M,
    lastRoundMs: 40 * M,
    roundTokens: { input: 405, output: 0 },
  })
})

for (const [order, first, second] of [
  ['the task queued first', B, A],
  ['the task under way first', A, B],
] as const) {
  test(`a reviewer's row shows the round a paused task's own result ended, with ${order} paused`, async ($, on) => {
    const clock = mock.clock(on, { now: 470 * M })
    const { put, boards } = filesOf(on)
    put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
    put(REVIEW, '# Review\n')
    // A runs from 400m with B queued, both are paused at 430m,
    // and A's result, finished before its pause reached it, shows B never ran
    const agent = { input: 100, output: 0, cost: 0, parent: '' }
    const all: Stats = { reviewers: {}, agents: { a1: agent } }
    sentIn(all, 'rw-a', review(A), 400 * M)
    sentIn(all, 'rw-a', report(B), 410 * M)
    Object.assign(agent, { input: 200 })
    sentIn(all, 'rw-a', pause(first), 430 * M)
    sentIn(all, 'rw-a', pause(second), 430 * M)
    Object.assign(agent, { input: 300 })
    resultIn(all, 'rw-a', result(A), 460 * M)
    put(STATS, JSON.stringify(all))
    started(on)
    await $.session.start(START)
    await clock.advance(M)
    expect(boards.at(-1)?.reviewers[0]).toMatchObject({ roundMs: 60 * M, roundTokens: { input: 200, output: 0 } })
  })
}

test("a reviewer's row counts every paused task's time before its pause in its round and its total", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // The task under way runs 20m to its pause, and the one behind it runs 10m from then to its own
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-a', report(B), 505 * M)
  sentIn(all, 'rw-a', pause(A), 520 * M)
  sentIn(all, 'rw-a', pause(B), 530 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({ totalMs: 30 * M, roundMs: 30 * M })
})

test("a reviewer's row holding only a paused task shows it idle, not failed, once a run that failed leaves the agent list", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-a', pause(A), 530 * M)
  put(STATS, JSON.stringify(all))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start(START)
  // Its run ends interrupted, with no report, and its agent is gone from the agent list
  await turnEnd($, 'rw-a', 'Stopped.', 'aborted')
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.status).toBe('idle')
})

test("DEV's row listens from its last turn's end while the reviewers hold only paused tasks", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-a', pause(A), 530 * M)
  put(STATS, JSON.stringify(all))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start(START)
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await clock.advance(M)
  await turnEnd($, undefined, 'done')
  await clock.advance(M)
  expect(boards.at(-1)?.developer).toMatchObject({ state: 'listening', since: 541 * M })
})

test("DEV's row listens from the send of the oldest task out, not of an earlier task paused since", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  put(REVIEW, '# Review\n')
  // rw-a's full review starts the round, rw-b gets the same task later, and rw-a's is paused
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-b', review(A), 510 * M)
  sentIn(all, 'rw-a', pause(A), 520 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.developer).toMatchObject({ state: 'listening', since: 510 * M })
})

test("a reviewer's row times the round of a task it goes on with from before that task's pause", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // 30m of the round before the pause, and the task sent again 5m after it
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-a', pause(A), 530 * M)
  sentIn(all, 'rw-a', review(A), 535 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({
    task: 'reviewing',
    since: 535 * M,
    roundAt: 500 * M,
    roundSince: 505 * M,
    roundMs: 36 * M,
    totalMs: 36 * M,
  })
})

test("a reviewer's row counts what the task under way took in with what it spent since its start", async ($, on) => {
  const clock = mock.clock(on, { now: 210 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // A spends 300 tokens of input before its pause at 130,
  // and C goes on with it at 200 and spends 100
  const agent = { input: 100, output: 10, cost: 1, parent: '' }
  const all: Stats = { reviewers: {}, agents: { a1: agent } }
  sentIn(all, 'rw-a', review(A), 100 * M)
  Object.assign(agent, { input: 400, output: 40, cost: 2 })
  sentIn(all, 'rw-a', pause(A), 130 * M)
  sentIn(all, 'rw-a', report(C), 200 * M)
  Object.assign(agent, { input: 500, output: 50, cost: 3 })
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.roundTokens).toEqual({ input: 400, output: 40 })
})

test("a reviewer's row holding only a paused task and no result counts what it spent after the pause", async ($, on) => {
  const clock = mock.clock(on, { now: 450 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A ran 30m and spent 100 tokens of input before its pause at 430,
  // and the reviewer spent 50 more since, as it had no result after the pause
  const paused = {
    snapshots: [A],
    kind: 'reviewing' as const,
    at: 400 * M,
    pausedAt: 430 * M,
    roundAt: 400 * M,
    msBeforePause: 30 * M,
    spentBeforePause: { input: 100, output: 10, cost: 1 },
  }
  const all: Stats = {
    reviewers: {
      'rw-a': {
        tasks: [paused],
        rounds: 1,
        startedAt: 400 * M,
        lastPauseAt: 430 * M,
        freeTotal: { input: 300, output: 30, cost: 2 },
      },
    },
    agents: { a1: { input: 350, output: 35, cost: 3, parent: '' } },
  }
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.roundTokens).toEqual({ input: 150, output: 15 })
})

test("a reviewer's row holding a paused task, idle after a result, counts no idle tokens", async ($, on) => {
  const clock = mock.clock(on, { now: 450 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A spends 200 tokens of input before its pause at 430, and B's result at 440 leaves no task out
  const agent = { input: 100, output: 10, cost: 1, parent: '' }
  const all: Stats = { reviewers: {}, agents: { a1: agent } }
  sentIn(all, 'rw-a', review(A), 400 * M)
  sentIn(all, 'rw-a', report(B), 410 * M)
  Object.assign(agent, { input: 300, output: 30, cost: 2 })
  sentIn(all, 'rw-a', pause(A), 430 * M)
  Object.assign(agent, { input: 350, output: 35, cost: 3 })
  resultIn(all, 'rw-a', result(B), 440 * M)
  Object.assign(agent, { input: 360, output: 36, cost: 4 })
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({ roundMs: 30 * M, roundTokens: { input: 200, output: 20 } })
})

test("a reviewer's row holding only a task paused while queued shows the round that task took in", async ($, on) => {
  const clock = mock.clock(on, { now: 450 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A runs 20 minutes and spends 200 tokens of input before its pause, which starts B,
  // C goes on with A behind B and is paused while queued, and B's round takes 10 minutes and 50
  const agent = { input: 100, output: 0, cost: 0, parent: '' }
  const all: Stats = { reviewers: {}, agents: { a1: agent } }
  sentIn(all, 'rw-a', review(A), 400 * M)
  sentIn(all, 'rw-a', report(B), 405 * M)
  Object.assign(agent, { input: 300 })
  sentIn(all, 'rw-a', pause(A), 420 * M)
  sentIn(all, 'rw-a', report(C), 425 * M)
  sentIn(all, 'rw-a', pause(C), 426 * M)
  Object.assign(agent, { input: 350 })
  resultIn(all, 'rw-a', result(B), 430 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({
    roundMs: 20 * M,
    prevRoundMs: 10 * M,
    roundTokens: { input: 200, output: 0 },
  })
})

test("a reviewer's row holding a paused task that went on with another shows the round of both", async ($, on) => {
  const clock = mock.clock(on, { now: 450 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A runs 30m and spends 200 tokens of input before its pause,
  // and B goes on with it for 5m and 50, with 10 more after B's pause
  const agent = { input: 100, output: 10, cost: 1, parent: '' }
  const all: Stats = { reviewers: {}, agents: { a1: agent } }
  sentIn(all, 'rw-a', review(A), 400 * M)
  Object.assign(agent, { input: 300, output: 30, cost: 2 })
  sentIn(all, 'rw-a', pause(A), 430 * M)
  sentIn(all, 'rw-a', report(B), 435 * M)
  Object.assign(agent, { input: 350, output: 35, cost: 3 })
  sentIn(all, 'rw-a', pause(B), 440 * M)
  Object.assign(agent, { input: 360, output: 36, cost: 4 })
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({ roundMs: 35 * M, roundTokens: { input: 260, output: 26 } })
})

test("a reviewer's row times a task queued behind another from the result that ended the other", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // A check sent while a full review was under way, which a result ended 15m later
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  sentIn(all, 'rw-a', report(B), 505 * M)
  resultIn(all, 'rw-a', result(A), 520 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({ task: 'verifying', since: 520 * M, roundSince: 520 * M })
})

test("a busy reviewer's row with no task out is talking only after a talk that came since its last result", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  put(REVIEW, '# Review\n')
  // rw-a was talked to before its last result, and rw-b after it
  const all: Stats = { reviewers: {} }
  for (const name of ['rw-a', 'rw-b']) {
    sentIn(all, name, review(A), 500 * M)
    resultIn(all, name, result(A), 520 * M)
  }
  Object.assign(all.reviewers['rw-a'] ?? {}, { talkedAt: 510 * M })
  Object.assign(all.reviewers['rw-b'] ?? {}, { talkedAt: 530 * M })
  put(STATS, JSON.stringify(all))
  started(on, { agents: [running('rw-a'), running('rw-b')] })
  await $.session.start(START)
  await clock.advance(M)
  const [a, b] = boards.at(-1)?.reviewers ?? []
  expect(a).toMatchObject({ status: 'busy', since: 520 * M })
  expect(a?.isTalking).toBeUndefined()
  expect(b).toMatchObject({ status: 'busy', isTalking: true, since: 530 * M })
})

test("a reviewer's talk redraws the panes every second, and its end stops that", async ($, on) => {
  let redraws = 0
  on('ui.invalidate', () => {
    redraws += 1
    return { value: undefined }
  })
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  const all: Stats = { reviewers: {} }
  sentIn(all, 'rw-a', review(A), 500 * M)
  resultIn(all, 'rw-a', result(A), 520 * M)
  Object.assign(all.reviewers['rw-a'] ?? {}, { talkedAt: 530 * M })
  put(STATS, JSON.stringify(all))
  const agents = [running('rw-a')]
  started(on, { agents })
  await $.session.start(START)
  await clock.advance(M)
  redraws = 0
  await clock.advance(M)
  expect(redraws).toBeGreaterThanOrEqual(59)
  agents.length = 0
  await clock.advance(M)
  redraws = 0
  await clock.advance(M)
  expect(redraws).toBeLessThan(5)
})

test("a session takes its own review from the review folder, not another session's listed before it", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, named, boards } = filesOf(on, '')
  put(Y_SETTINGS, settingsOf('other', ['rw-b']))
  put(Y_REVIEW, '# Review\n')
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  started(on, { root: '/repo' })
  await $.session.start(START)
  await clock.advance(2 * M)
  expect(named).not.toContain(Y_REVIEW)
  expect(namesOf(boards)).toEqual(['rw-a'])
})

test('a stats file whose reviewer entries hold no tasks list shows their rows and notes their tasks', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  put(REVIEW, '# Review\n')
  // As an edit by hand may leave them,
  // or the rename of the old rounds file to the stats file in a migration
  put(STATS, JSON.stringify({ reviewers: { 'rw-a': { rounds: 1 }, 'rw-b': { rounds: 2, tasks: null, pending: [] } } }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.error).toBeUndefined()
  expect(namesOf(boards)).toEqual(['rw-a', 'rw-b'])
  await send($, 'rw-a', report(A))
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.reviewers['rw-a']).toMatchObject({ rounds: 2, tasks: [{ snapshots: [A] }] })
})

test("a review of this session's on the old state and rounds files brings one notice to migrate it", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, '')
  const notices = noticesOf(on)
  const stateOf = (session: string) =>
    JSON.stringify({ sessions: [session], reviewers: [{ name: 'rw-a', agent: 'a1' }] })
  put('/repo/.claude/reviews/x.state.json', stateOf('s'))
  put('/repo/.claude/reviews/x.rounds.json', JSON.stringify({ reviewers: {} }))
  put(REVIEW, '# Review\n')
  // Another session's, and one with a settings file beside its state file, bring none
  put('/repo/.claude/reviews/y.state.json', stateOf('other'))
  put(Y_REVIEW, '# Review\n')
  put('/repo/.claude/reviews/z.state.json', stateOf('s'))
  put('/repo/.claude/reviews/z.settings.json', settingsOf('other', ['rw-a']))
  put('/repo/.claude/reviews/z.review', '# Review\n')
  started(on, { root: '/repo' })
  await $.session.start(START)
  await clock.advance(2 * M)
  const told = [
    `The review ${REVIEW} is on the old state and rounds files, which the autoreview plugin reads no more: ` +
      'read the autoreview skill again, and migrate the review per its "Start a reviewer" section: ' +
      'rename the rounds file to the stats file first, then write the settings file from the state file, ' +
      'then delete the state file.',
  ]
  expect(notices).toEqual(told)
  // A write that names the review again brings no second notice
  await write($, REVIEW)
  await clock.advance(M)
  expect(notices).toEqual(told)
})

test("a write that names a review of this session's on the old state and rounds files brings the notice", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, '')
  const notices = noticesOf(on)
  // A review of its own, as the plugin tells of each review once while it runs
  const state = { sessions: ['s'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }
  put('/repo/.claude/reviews/y.state.json', JSON.stringify(state))
  put(Y_REVIEW, '# Review\n')
  // A session with no repository, whose polls find no review folder to look in
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(notices).toEqual([])
  // The next poll sends it, as a hook of the write's call cannot
  await write($, Y_REVIEW)
  await clock.advance(M)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toStartWith(`The review ${Y_REVIEW} is on the old state and rounds files`)
})

// The paths of a review of a name, its review file, its old state file and its settings file,
// as each test of the old files takes a review of its own, which the plugin tells of once
const oldOf = (name: string) => ({
  review: `/repo/.claude/reviews/${name}.review`,
  state: `/repo/.claude/reviews/${name}.state.json`,
  settings: `/repo/.claude/reviews/${name}.settings.json`,
})

test("a write that names a review on the old files brings the notice, though the state file lists the session's old ID", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, '')
  const notices = noticesOf(on)
  const { review, state } = oldOf('v')
  // The conversation went on under a new ID, which the old skill would have added to `sessions`,
  // so the state file lists the old ID alone
  put(state, JSON.stringify({ sessions: ['old'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(review, '# Review\n')
  started(on)
  await $.session.start(START)
  await write($, review)
  await clock.advance(M)
  // It may be another session's, so the notice says so
  expect(notices).toEqual([
    `The review ${review} is on the old state and rounds files, which the autoreview plugin reads no more, ` +
      "and its state file does not list this session: if the review is this session's, " +
      'read the autoreview skill again, and migrate the review per its "Start a reviewer" section: ' +
      'rename the rounds file to the stats file first, then write the settings file from the state file, ' +
      'then delete the state file; else tell the user about it.',
  ])
})

test('a review on the old files that is migrated before the next poll brings no notice', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, files } = filesOf(on, '')
  const notices = noticesOf(on)
  const { review, state, settings } = oldOf('w')
  put(state, JSON.stringify({ sessions: ['s'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(review, '# Review\n')
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  // The session edits the review file, then migrates the review before the next poll
  await write($, review)
  files.delete(state)
  put(settings, settingsOf('s', ['rw-a']))
  await write($, settings)
  await clock.advance(M)
  expect(notices).toEqual([])
})

test('a review on the old files that a turn names and migrates brings no notice during that turn, its waits included, or after', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, files } = filesOf(on, '')
  const notices = noticesOf(on)
  const { review, state, settings } = oldOf('t')
  put(state, JSON.stringify({ sessions: ['s'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(review, '# Review\n')
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  on('session.state', ($, e) => ({ status: e.status }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  // A turn edits the review file, waits on the user a minute of polls later,
  // and once the user answers, migrates the review
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await write($, review)
  await clock.advance(M)
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(M)
  await $.session.state({ status: 'busy' })
  files.delete(state)
  put(settings, settingsOf('s', ['rw-a']))
  await write($, settings)
  await turnEnd($, undefined, 'done')
  await clock.advance(M)
  expect(notices).toEqual([])
})

for (const what of ['the look at its settings file', 'the read of its state file'] as const) {
  test(`a notice of a review on the old files goes a minute after ${what} failed`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { put, failing, unreadable } = filesOf(on, '')
    const notices = noticesOf(on)
    const { review, state, settings } = oldOf(what === 'the read of its state file' ? 'r' : 's')
    put(state, JSON.stringify({ sessions: ['s'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
    put(review, '# Review\n')
    started(on)
    await $.session.start(START)
    // The look or the read at the write and at the next poll fails,
    // which says nothing of whether the review is on the old files
    if (what === 'the read of its state file') unreadable.add(state)
    else failing.add(settings)
    await write($, review)
    await clock.advance(M)
    expect(notices).toEqual([])
    unreadable.clear()
    failing.clear()
    await clock.advance(M)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toStartWith(`The review ${review} is on the old state and rounds files`)
  })
}

test('a review migrated before its notice brings the notice again once a write names it on the old files again', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, files } = filesOf(on, '')
  const notices = noticesOf(on)
  const { review, state, settings } = oldOf('q')
  put(state, JSON.stringify({ sessions: ['s'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(review, '# Review\n')
  started(on)
  await $.session.start(START)
  await write($, review)
  // A settings file comes before the notice, then goes, as the user undoes the migration
  put(settings, settingsOf('s', []))
  await clock.advance(M)
  expect(notices).toEqual([])
  files.delete(settings)
  await write($, review)
  await clock.advance(M)
  expect(notices).toHaveLength(1)
})

test('a notice of a review on the old files that does not enter goes again a minute later', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, '')
  // The first send is dropped, as while a Stop stands, the second fails, and the third enters
  const sent: number[] = []
  on('prompt.submit', ($, e) => {
    sent.push(clock.now())
    if (sent.length === 1) return { drop: 'a Stop stands' }
    if (sent.length === 2) throw new Error('the prompt is busy')
    return { text: e.text }
  })
  const { review, state } = oldOf('u')
  put(state, JSON.stringify({ sessions: ['s'], reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(review, '# Review\n')
  started(on, { root: '/repo' })
  await $.session.start(START)
  await clock.advance(5 * M)
  expect(sent).toHaveLength(3)
  expect([sent[1]! - sent[0]!, sent[2]! - sent[1]!]).toEqual([M, M])
})

test('a review file too large for one read is counted, as read by ranges', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  const details = 'x'.repeat(4.5 * 1024 * 1024)
  const findings = [
    `### A1. A summary\n- Status: open\n- Category: docs\n- Severity: minor\n- Details: ${details}`,
    '### A2. Another\n- Status: fixed\n- Category: docs\n- Severity: major',
  ]
  put(REVIEW, `# Review\n\n${findings.join('\n\n')}\n`)
  started(on)
  await $.session.start(START)
  await clock.advance(2 * M)
  expect(boards.at(-1)?.error).toBeUndefined()
  expect(boards.at(-1)?.statuses).toEqual({ open: { A: 1 }, fixed: { A: 1 } })
})

test('a review file that a write shrinks once its whole read was refused is read whole, though over a range', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, boards, after } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(STATS, JSON.stringify({ reviewers: {} }))
  // The write leaves it over a range of 1 MiB,
  // with a character of two UTF-16 units across its edge, in a heading that names no finding
  const head = '# Review\n\n### A1. A finding\n- Status: open\n- Category: docs\n- Severity: minor\n- Details: '
  const notes = '\n\n### Notes '
  const shrunk = `${head}${'x'.repeat(1024 * 1024 - 1 - head.length - notes.length)}${notes}\u{1F600}\n`
  put(REVIEW, `${head}${'x'.repeat(4.5 * 1024 * 1024)}\n`)
  after.refusal = path => {
    after.refusal = () => {}
    put(path, shrunk)
  }
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  // The first board that names the heading, before a poll reads the file again at its new size
  const first = boards.find(board => board.unnamed !== undefined)
  const unnamed = '`### Notes \u{1F600}` names no finding, so set-fields edits nothing in the review file'
  expect([first?.statuses, first?.unnamed]).toEqual([{ open: { A: 1 } }, unnamed])
})

test('a stats file renamed from the old rounds file numbers the next round one past its reports, and its findings on', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, boards } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  // Findings of rounds 0 to 3, and the rounds file, as the old plugin wrote it, renamed
  const rounds = [0, 1, 2, 3].map(round => `### A${round + 1}. Of round ${round}\n- Status: fixed\n- Round: ${round}`)
  put(REVIEW, `# Review\n\n${rounds.join('\n\n')}\n`)
  put(STATS, JSON.stringify({ reviewers: { 'rw-a': { rounds: 3, pending: [] } }, highest: { A: 4 }, reports: 3 }))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start(START)
  await clock.advance(M)
  expect(boards.at(-1)?.developer?.rounds).toBe(3)
  await send($, 'rw-a', report(A))
  await clock.advance(M)
  expect(boards.at(-1)?.developer?.rounds).toBe(4)
  // The result gives a finding left of before and a new one, which alone counts as new
  const found = (id: string) => `### ${id}. A summary\n- Status: open\n- Category: docs\n- Severity: minor`
  await turnEnd($, 'rw-a', `Result for snapshot ${A}.\n\n${found('A4')}\n\n${found('A5')}`)
  await clock.advance(M)
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.reports).toBe(4)
  expect(stats.reviewers['rw-a']).toMatchObject({ lastFinding: 5, lastSeverities: { minor: 1 } })
})

test("a pause that moves a quiet reviewer's clock starts its quiet notices over, though its tasks went in one millisecond", { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  on('turn.start', () => ({ turnId: 't' }))
  started(on, { agents: [running('rw-a')] })
  await $.session.start(START)
  await clock.advance(M)
  // Two tasks in one millisecond, and rw-a starts its turn on the first, then does nothing more
  await send($, 'rw-a', review(A))
  await send($, 'rw-a', report(B))
  await $.turn.start({ text: 'go', turnId: 'a', agentId: 'a1' } as never)
  await clock.advance(11 * M)
  expect(notices).toHaveLength(1)
  // The first task's pause starts the second's clock, from which the next notice comes QUIET_MS on,
  // not at the due the first notice doubled
  await send($, 'rw-a', pause(A))
  await clock.advance(9 * M)
  expect(notices).toHaveLength(1)
  await clock.advance(2 * M)
  expect(notices).toHaveLength(2)
  expect(notices[1]).toMatch(/^rw-a has been verifying, with nothing done by it or its subagents for 10m/)
})

// A Codex reviewer rw-g of the settings file, by its log and the time of its last event in ms,
// with the files' and the boards' stand-ins and the debug log of a session whose polls it starts
const CODEX = '/repo/.claude/reviews/x.rw-g'
async function codexOf($: Engine, on: On, now: number, more: object[] = []) {
  const clock = mock.clock(on, { now })
  const { files, put, failing, unreadable, boards, codexWeeks, nudges } = filesOf(on)
  const codex = { name: 'rw-g', codex: true, model: 'gpt-6.3-astra', effort: 'max' }
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [codex, ...more] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  const logged: string[] = []
  started(on, { usage: () => ({ startedAt: 0, context: { window: 200000 }, rateLimits: [], cost: { usd: 1 } }), logged })
  const lines: string[] = []
  const log = async (...entries: object[]) => {
    lines.push(...entries.map(one => JSON.stringify(one)))
    put(`${CODEX}.codex.jsonl`, `${lines.join('\n')}\n`)
    await clock.advance(M)
  }
  const activeAt = (at: number) => files.set(`${CODEX}.codex-events.jsonl`, { text: '{}\n', mtimeMs: at })
  const statsNow = () => JSON.parse(files.get(STATS)?.text ?? '{}') as Stats
  await $.session.start(START)
  const row = () => boards.at(-1)?.reviewers.find(one => one.name === 'rw-g')
  return { clock, failing, unreadable, put, log, activeAt, statsNow, row, boards, codexWeeks, nudges, logged }
}

test("a Codex reviewer's row follows its log", async ($, on) => {
  const { clock, log, statsNow, row } = await codexOf($, on, 540 * M)
  await clock.advance(M)
  expect([row()?.status, row()?.task, row()?.model, row()?.effort]).toEqual(['idle', undefined, 'Astra 6.3', 'max'])
  await log({ at: 541 * M, type: 'sent', text: review(C) }, { at: 541 * M, type: 'started' })
  expect([row()?.status, row()?.task, row()?.since]).toEqual(['busy', 'reviewing', 541 * M])
  // Its first task starts no round of this session's, as a launch's
  expect(statsNow().roundAt).toBeUndefined()
  const text = `Result for snapshot ${C}.\n\n## G1. One (correctness, major)\n\n## G2. Two (docs, minor)`
  await log(
    { at: 542 * M, type: 'thread', id: 'T1' },
    { at: 545 * M, type: 'usage', input: 5000, output: 700 },
    { at: 545 * M, type: 'result', text },
  )
  expect([row()?.status, row()?.task, row()?.rounds, row()?.roundMs]).toEqual(['idle', undefined, 1, 4 * M])
  expect(row()?.lastSeverities).toEqual({ major: 1, minor: 1 })
  // Its tokens with no cost, which nothing tells
  expect(row()?.tokens).toEqual({ input: 5000, output: 700 })
  // Each line counts once, over later polls and lines
  await log({ at: 546 * M, type: 'sent', text: report(D) }, { at: 546 * M, type: 'started' })
  await clock.advance(M)
  expect([row()?.status, row()?.task, row()?.rounds]).toEqual(['busy', 'verifying', 2])
  const stats = statsNow()
  expect([stats.reviewers['rw-g']?.logged, stats.reports, stats.roundAt]).toEqual([7, 1, 546 * M])
})

// A piece that Codex's app server logs, on stderr
const LOGGED = 'a warning\n'

// Codex's app server, which answers what it was sent with the pieces given, one a read,
// and then waits, or ends when one is null,
// with how many servers the plugin started, how many it left open and what it asked the last one,
// or, once stuck, takes nothing it is sent, or once late, starts only when `start` is called
function serverOf(on: On, pieces: () => (string | null)[]) {
  const seen = { started: 0, open: 0, asked: '', isStuck: false, isLate: false, start: () => {} }
  let left: (string | null)[] = []
  on('process.open', async ($, e) => {
    expect(e.argv).toEqual(['codex', 'app-server'])
    seen.started += 1
    if (seen.isLate) await new Promise<void>(resolve => (seen.start = resolve))
    seen.open += 1
    return { value: {} }
  })
  on('process.send', ($, e) => {
    if (seen.isStuck) return never
    seen.asked = e.text
    left = [...pieces()]
    return { value: undefined }
  })
  on('process.read', () => {
    const piece = left.shift()
    if (piece === undefined) return never
    if (piece === null) return { value: { exit: { code: 0, signal: null } } }
    return { value: { stream: piece === LOGGED ? ('stderr' as const) : ('stdout' as const), text: piece } }
  })
  on('process.close', () => {
    seen.open -= 1
    return { value: undefined }
  })
  return seen
}
const usageAnswer = (rateLimits: object) => `${JSON.stringify({ id: 2, result: { rateLimits } })}\n`
const week = (usedPercent: number) => ({ usedPercent, windowDurationMins: 10080, resetsAt: 40000 })

test("the usage of a Codex reviewer's plan is read every five minutes, from its weekly window", async ($, on) => {
  let percent = 1
  // The answer in two pieces with a warning before each, after a line of another kind,
  // its week the second window
  const seen = serverOf(on, () => {
    const text = `{"method":"other"}\n${usageAnswer({ primary: { usedPercent: 50, windowDurationMins: 300 }, secondary: week(percent) })}`
    return [LOGGED, text.slice(0, 40), LOGGED, text.slice(40)]
  })
  const { clock, codexWeeks } = await codexOf($, on, 540 * M)
  await clock.advance(M)
  expect(codexWeeks).toEqual([{ percentUsed: 1, resetsAt: 40000000 }])
  expect(seen.asked.trim().split('\n').map(line => JSON.parse(line).method)).toEqual([
    'initialize', 'initialized', 'account/rateLimits/read',
  ])
  percent = 0
  await clock.advance(3 * M)
  expect(seen).toMatchObject({ started: 1, open: 0 })
  await clock.advance(2 * M)
  expect(codexWeeks.at(-1)).toEqual({ percentUsed: 0, resetsAt: 40000000 })
  expect(seen).toMatchObject({ started: 2, open: 0 })
})

test("the usage of a Codex reviewer's plan goes once Codex tells of no weekly window", async ($, on) => {
  let limits: object = { primary: week(1), secondary: null }
  serverOf(on, () => [usageAnswer(limits)])
  const { clock, codexWeeks } = await codexOf($, on, 540 * M)
  await clock.advance(M)
  limits = { primary: null, secondary: null }
  await clock.advance(5 * M)
  expect(codexWeeks).toEqual([{ percentUsed: 1, resetsAt: 40000000 }, null])
})

// A read that fails keeps the last reading, tells the debug log why, and ends its server
const refusal = (id: number, message: string) => `${JSON.stringify({ id, error: { message } })}\n`
const lacking = (given: object) => usageAnswer({ primary: { ...week(2), ...given } })
for (const [name, pieces, reason] of [
  ['ends before its answer',              [null],                             'the app server ended'],
  ['answers with an error',               [refusal(2, 'not signed in')],      'not signed in'],
  ['refuses the first call',              [refusal(1, 'too old'), null],      'too old'],
  ['never answers',                       [],                                 'did not answer'],
  ['gives no share of its week',          [lacking({ usedPercent: null })],   '"usedPercent":null'],
  ['gives no reset of its week',          [lacking({ resetsAt: undefined })], '"usedPercent":2'],
  ['gives null as the reset of its week', [lacking({ resetsAt: null })],      '"resetsAt":null'],
  ['gives an empty reset of its week',    [lacking({ resetsAt: '' })],        '"resetsAt":""'],
  ['gives text as the reset of its week', [lacking({ resetsAt: '40000' })],   '"resetsAt":"40000"'],
  ['gives a reset that no date can hold', [lacking({ resetsAt: 9e12 })],      '"resetsAt":9000000000000'],
] as [string, (string | null)[], string][]) {
  test(`the usage of a Codex reviewer's plan stays as last read when the app server ${name}`, async ($, on) => {
    let isFailing = false
    const seen = serverOf(on, () => (isFailing ? pieces : [usageAnswer({ primary: week(1), secondary: null })]))
    const { clock, codexWeeks, logged } = await codexOf($, on, 540 * M)
    await clock.advance(M)
    isFailing = true
    await clock.advance(5 * M)
    expect(codexWeeks).toEqual([{ percentUsed: 1, resetsAt: 40000000 }])
    expect(seen).toMatchObject({ started: 2, open: 0 })
    const reasons = logged.filter(line => line.includes("reading Codex's usage failed"))
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain(reason)
  })
}

test("the week of Codex's plan that starts anew redraws the panes at the next poll", async ($, on) => {
  let redraws = 0
  on('ui.invalidate', () => {
    redraws += 1
    return { value: undefined }
  })
  serverOf(on, () => [usageAnswer({ primary: { ...week(1), resetsAt: (542 * M) / 1000 }, secondary: null })])
  const { clock } = await codexOf($, on, 540 * M)
  await clock.advance(M)
  expect(redraws).toBe(0)
  await clock.advance(2 * M)
  expect(redraws).toBe(1)
})

test("the usage of Codex's plan is read only while the review has a Codex reviewer, and kept", async ($, on) => {
  const seen = serverOf(on, () => [usageAnswer({ primary: week(1), secondary: null })])
  const { clock, put, row, codexWeeks } = await codexOf($, on, 540 * M)
  await clock.advance(M)
  expect(row()?.isCodex).toBe(true)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  await clock.advance(6 * M)
  expect(codexWeeks).toEqual([{ percentUsed: 1, resetsAt: 40000000 }])
  expect(seen.started).toBe(1)
})

test("Codex's usage at its limit in the settings file has this session pause the Codex reviewers", async ($, on) => {
  let percent = 70
  serverOf(on, () => [usageAnswer({ primary: week(percent), secondary: null })])
  const notices = noticesOf(on)
  const { clock, put, row, boards } = await codexOf($, on, 540 * M)
  const settings = (codex: number, paused?: 'limit', isCodex = true, limitEnd?: string) =>
    JSON.stringify({
      devSession: 's',
      reviewers: [{ name: 'rw-g', codex: isCodex, paused, limitEnd }],
      limits: { codex },
      autoresume: { codex: true },
    })
  put(SETTINGS, settings(66))
  await clock.advance(2 * M)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatch('at 70%, at the review\'s Codex limit of 66% until')
  // The session marks the reviewer, as the skill says, and the user raises the limit
  put(SETTINGS, settings(66, 'limit'))
  await clock.advance(M)
  expect(row()).toMatchObject({ isPaused: true, isAtLimit: true })
  // Only a Codex reviewer is paused at that limit
  put(SETTINGS, settings(66, 'limit', false))
  await clock.advance(M)
  expect(row()).toMatchObject({ isPaused: true })
  expect(row()?.isAtLimit).toBeUndefined()
  put(SETTINGS, settings(66, 'limit'))
  await clock.advance(M)
  expect(boards.at(-1)).toMatchObject({ codexLimit: 66, autoresume: { codex: true } })
  put(SETTINGS, settings(80, 'limit'))
  await clock.advance(M)
  expect(notices).toHaveLength(2)
  expect(notices[1]).toMatch('under the review\'s Codex limit of 80%: have rw-g go on,')
  // Once they go on, the new limit tells its own pause, also when the usage got there before
  percent = 81
  await clock.advance(6 * M)
  expect(notices).toHaveLength(2)
  put(SETTINGS, settings(80))
  await clock.advance(M)
  expect(row()?.isPaused).toBeUndefined()
  expect(notices).toHaveLength(3)
  expect(notices[2]).toMatch('at 81%, at the review\'s Codex limit of 80%')
  // One that the user resumed past the limit runs on, by the end that the notice gave
  put(SETTINGS, settings(80, undefined, true, / until (.*?): /.exec(notices[2] ?? '')?.[1]))
  await clock.advance(90 * M)
  expect(row()?.isPaused).toBeUndefined()
  expect(notices).toHaveLength(3)
})

test("a server that takes no question ends with the time that Codex's usage may take", async ($, on) => {
  const seen = serverOf(on, () => [])
  seen.isStuck = true
  const { clock } = await codexOf($, on, 540 * M)
  await clock.advance(7 * M)
  expect(seen).toMatchObject({ started: 2, open: 0 })
})

test("a server that starts only after the time that Codex's usage may take is ended", async ($, on) => {
  const seen = serverOf(on, () => [])
  seen.isLate = true
  const { clock, logged } = await codexOf($, on, 540 * M)
  await clock.advance(2 * M)
  expect(seen).toMatchObject({ started: 1, open: 0 })
  expect(logged.filter(line => line.includes('its app server did not answer'))).toHaveLength(1)
  seen.start()
  await clock.advance(M)
  expect(seen).toMatchObject({ started: 1, open: 0 })
})

test('a pause, a stop and a failure in the log of a Codex reviewer show in its row', async ($, on) => {
  const { log, row, statsNow } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  await log({ at: 541 * M, type: 'failed', text: 'Codex ended with status 1' })
  expect(row()?.status).toBe('failed')
  // Sent again, it is on the same round
  await log({ at: 542 * M, type: 'sent', text: review(C) }, { at: 542 * M, type: 'started' })
  expect([row()?.status, row()?.task, row()?.rounds]).toEqual(['busy', 'reviewing', 1])
  await log({ at: 543 * M, type: 'sent', text: pause(C) }, { at: 543 * M, type: 'stopped' })
  expect([row()?.status, row()?.task, row()?.rounds]).toEqual(['idle', undefined, 1])
  // A question's report ends no round
  await log({ at: 544 * M, type: 'sent', text: 'This is a question.' }, { at: 544 * M, type: 'started' })
  expect([row()?.status, row()?.isTalking]).toEqual(['busy', true])
  await log({ at: 545 * M, type: 'result', text: 'An answer.' })
  expect([row()?.status, statsNow().reviewers['rw-g']?.lastResultAt]).toEqual(['idle', undefined])
})

test("a Codex reviewer's round holds its own tokens, though Codex counts its thread's", async ($, on) => {
  const { log, row } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  await log({ at: 541 * M, type: 'usage', input: 5000, output: 700 }, { at: 541 * M, type: 'result', text: result(C) })
  expect(row()?.roundTokens).toEqual({ input: 5000, output: 700 })
  await log({ at: 542 * M, type: 'sent', text: report(D) }, { at: 542 * M, type: 'started' })
  await log({ at: 543 * M, type: 'usage', input: 8000, output: 900 }, { at: 543 * M, type: 'result', text: result(D) })
  expect([row()?.rounds, row()?.roundTokens]).toEqual([2, { input: 3000, output: 200 }])
  expect(row()?.tokens).toEqual({ input: 8000, output: 900 })
})

test('a full review that a Codex reviewer gets after its first task starts a round', async ($, on) => {
  const { log, statsNow } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 541 * M, type: 'result', text: result(C) })
  await log({ at: 542 * M, type: 'sent', text: review(D) }, { at: 542 * M, type: 'started' })
  expect([statsNow().roundAt, statsNow().roundSnapshots]).toEqual([542 * M, [D]])
})

for (const type of ['result', 'failed', 'stopped']) {
  test(`a run of a Codex reviewer that ends as ${type} ends its nudging`, async ($, on) => {
    const { log, nudges } = await codexOf($, on, 540 * M)
    await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 541 * M, type: 'failed', text: 'It hung.' })
    await log({ at: 541 * M, type: 'sent', text: 'Go on.\nIt hung.' }, { at: 541 * M, type: 'started' })
    expect(nudges.at(-1)).toEqual(['rw-g'])
    await log({ at: 542 * M, type, text: 'Over.' })
    expect(nudges.at(-1)).toEqual([])
  })
}

test("an answer of a Codex reviewer that names its task's snapshot ends no task", async ($, on) => {
  const { log, statsNow } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 541 * M, type: 'failed', text: 'It hung.' })
  await log({ at: 542 * M, type: 'sent', text: 'This is a question, not a task.' }, { at: 542 * M, type: 'started' })
  await log({ at: 543 * M, type: 'result', text: `At ${C}, halfway through.` })
  const { tasks, lastResultAt } = statsNow().reviewers['rw-g'] ?? {}
  expect([tasks?.length, lastResultAt]).toEqual([1, undefined])
})

test('a Codex reviewer whose log cannot be read keeps its state', async ($, on) => {
  const { log, unreadable, row } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  unreadable.add(`${CODEX}.codex.jsonl`)
  await log({ at: 541 * M, type: 'result', text: result(C) })
  expect(row()?.status).toBe('busy')
})

test('a message sent by the codex-reviewer script shows within seconds', async ($, on) => {
  const { clock, put, row } = await codexOf($, on, 540 * M)
  await clock.advance(5 * M)
  const lines = [{ at: 545 * M, type: 'sent', text: review(C) }, { at: 545 * M, type: 'started' }]
  put(`${CODEX}.codex.jsonl`, `${lines.map(one => JSON.stringify(one)).join('\n')}\n`)
  const command = '~/.claude/skills/autoreview/codex-reviewer x.settings.json rw-g < message.txt'
  await $.tool.call({ tool: 'Bash', tool_use_id: 'toolu_1', command })
  await clock.advance(2000)
  expect(row()?.status).toBe('busy')
})

test('a GPT model with no variant has its name', async ($, on) => {
  const { clock, put, row } = await codexOf($, on, 540 * M)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-g', codex: true, model: 'gpt-6.3' }] }))
  await clock.advance(M)
  expect(row()?.model).toBe('GPT-6.3')
})

test("a line of a Codex reviewer's log still being written waits for the next poll", async ($, on) => {
  const { clock, put, row } = await codexOf($, on, 540 * M)
  const lines = [{ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' }]
  const text = lines.map(one => JSON.stringify(one)).join('\n')
  put(`${CODEX}.codex.jsonl`, text)
  await clock.advance(M)
  expect([row()?.status, row()?.rounds]).toEqual(['idle', 1])
  put(`${CODEX}.codex.jsonl`, `${text}\n`)
  await clock.advance(M)
  expect([row()?.status, row()?.rounds]).toEqual(['busy', 1])
})

test('a message to a Codex reviewer noted late starts no round before the newest', async ($, on) => {
  const { log, statsNow } = await codexOf($, on, 540 * M, [{ name: 'rw-a', agent: 'a1' }])
  await log({ at: 530 * M, type: 'sent', text: review(B) }, { at: 531 * M, type: 'result', text: result(B) })
  await send($, 'rw-a', report(D))
  await log({ at: 535 * M, type: 'sent', text: report(C) })
  const stats = statsNow()
  expect([stats.reports, stats.roundSnapshots, stats.lastTask?.snapshots]).toEqual([1, [D], [D]])
  expect(stats.reviewers['rw-g']?.rounds).toBe(2)
})

test('a Codex reviewer whose last event is ten minutes old brings a notice', { timeoutMs: 30000 }, async ($, on) => {
  const notices = noticesOf(on)
  const { clock, log, activeAt } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  activeAt(545 * M)
  await clock.advance(13 * M)
  expect(notices).toEqual([])
  await clock.advance(3 * M)
  expect(notices.map(text => text.split(',')[0])).toEqual(['rw-g has been on its full review'])
})

test("a Codex reviewer's log is replayed once a stats file that did not parse is restored empty", async ($, on) => {
  const { clock, put, log, row } = await codexOf($, on, 540 * M)
  put(STATS, '{')
  const shown = () => [row()?.rounds, row()?.tokens?.input]
  await log(
    { at: 540 * M, type: 'sent', text: review(C) },
    { at: 541 * M, type: 'usage', input: 42, output: 7 },
    { at: 541 * M, type: 'result', text: result(C) },
  )
  expect(shown()).toEqual([1, 42])
  put(STATS, JSON.stringify({ reviewers: {} }))
  await clock.advance(2 * M)
  expect(shown()).toEqual([1, 42])
})

test("a Codex reviewer's log is read while the looks at it fail", async ($, on) => {
  const { failing, log, row } = await codexOf($, on, 540 * M)
  failing.add(`${CODEX}.codex.jsonl`)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  expect(row()?.status).toBe('busy')
  await log({ at: 541 * M, type: 'result', text: result(C) })
  expect([row()?.status, row()?.task]).toEqual(['idle', undefined])
})

test("a check that launched the sole reviewer, a Codex one, starts a round though its result is noted with it", async ($, on) => {
  const { log, statsNow } = await codexOf($, on, 540 * M)
  await log({ at: 530 * M, type: 'sent', text: report(C) }, { at: 535 * M, type: 'result', text: result(C) })
  expect([statsNow().reports, statsNow().roundAt]).toEqual([1, 530 * M])
})

test("a launch of a Codex reviewer noted late starts no round before the newest", async ($, on) => {
  const { log, statsNow } = await codexOf($, on, 540 * M, [{ name: 'rw-a', agent: 'a1', paused: true }])
  await send($, 'rw-a', report(D))
  await log({ at: 530 * M, type: 'sent', text: report(C) }, { at: 535 * M, type: 'result', text: result(C) })
  expect([statsNow().reports, statsNow().roundSnapshots]).toEqual([1, [D]])
})

test('a Codex reviewer stuck before its first event brings a notice ten minutes after its run started', { timeoutMs: 30000 }, async ($, on) => {
  const notices = noticesOf(on)
  const { clock, log } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  await clock.advance(7 * M)
  expect(notices).toEqual([])
  await clock.advance(5 * M)
  expect(notices.map(text => text.split(',')[0])).toEqual(['rw-g has been on its full review'])
})

test('a quiet notice whose submission fails goes again a minute later', { timeoutMs: 30000 }, async ($, on) => {
  let tries = 0
  on('prompt.submit', () => {
    tries += 1
    throw new Error('refused')
  })
  const { clock, log } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  await clock.advance(10 * M)
  const before = tries
  await clock.advance(3 * M)
  expect([before > 0, tries >= before + 2]).toEqual([true, true])
})

for (const read of ['agent.list', 'session.usage']) {
  test(`a read of ${read} that never answers, at the start or in a poll, leaves the later polls to go on`, async ($, on) => {
    const stuck = new Set([read])
    const clock = mock.clock(on, { now: 540 * M })
    const { put, boards } = filesOf(on)
    put(SETTINGS, settingsOf('s', ['rw-a']))
    put(REVIEW, '# Review\n')
    put(STATS, JSON.stringify({ reviewers: {} }))
    started(on, { stuck })
    const start = $.session.start(START)
    // The start's read ends unanswered
    await clock.advance(10000)
    await start
    await clock.advance(M)
    expect(boards.at(-1)?.error?.text).toMatch('did not answer')
    stuck.clear()
    await clock.advance(M)
    expect([namesOf(boards), boards.at(-1)?.error]).toEqual([['rw-a'], undefined])
  })
}

test('a set of findings that lack a field brings a new notice, though the pane names it the same', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, REVIEW)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(STATS, JSON.stringify({ reviewers: {} }))
  started(on)
  await $.session.start(START)
  for (const [i, last] of ['A4', 'A5'].entries()) {
    const lacking = ['A1', 'A2', 'A3', last].map(id => `### ${id}. One\n- Status: open\n- Severity: minor\n`)
    put(REVIEW, `# Review\n\n${lacking.join('\n')}`)
    await clock.advance(3 * M)
    expect(notices).toHaveLength(i + 1)
  }
  expect(notices[1]).toBe(notices[0])
})

test('a review in a folder with a space is found in the review folder, and by what names it', async ($, on) => {
  const SPACED = '/Users/u/My Project/.claude/reviews/x'
  const clock = mock.clock(on, { now: 540 * M })
  const { put, named } = filesOf(on, '')
  put(`${SPACED}.settings.json`, settingsOf('s', ['rw-a']))
  put(`${SPACED}.review`, '# Review\n')
  started(on, { root: '/Users/u/My Project' })
  await $.session.start(START)
  await clock.settle()
  expect(named.at(-1)).toBe(`${SPACED}.review`)
  const call = { tool_use_id: 'toolu_spaced' }
  for (const one of [
    { ...call, tool: 'Write', file_path: `${SPACED}.settings.json`, content: '{}' },
    { ...call, tool: 'Bash', command: `cat "${SPACED}.review" | head` },
    { ...call, tool: 'SendMessage', to: 'x', message: `Go on.\nThe review file is ${SPACED}.review.` },
  ]) {
    named.push('')
    await $.tool.call(one as never)
    expect(named.at(-1)).toBe(`${SPACED}.review`)
  }
})

test('a result that gives only a question with no letter in its ID starts no fixing', async ($, on) => {
  const { put, log, statsNow } = await codexOf($, on, 540 * M)
  put(REVIEW, '# Review\n\n### 3. Old\n- Status: question\n- Category: docs\n- Severity: minor\n')
  const text = `Result for snapshot ${C}.\n\n## 3. Old (docs, minor)`
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 541 * M, type: 'result', text })
  expect([statsNow().reviewers['rw-g']?.lastLeft, statsNow().firstResultAt]).toEqual([0, undefined])
})

test('a result whose finding quotes the status of a question, with none of its own, starts fixing', async ($, on) => {
  const { put, log, statsNow } = await codexOf($, on, 540 * M)
  put(REVIEW, '# Review\n\n### 3. Old\n- Category: docs\n- Severity: minor\n- Details: It says\n\n- Status: question\n')
  const text = `Result for snapshot ${C}.\n\n## 3. Old (docs, minor)`
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 541 * M, type: 'result', text })
  expect([statsNow().reviewers['rw-g']?.lastLeft, statsNow().firstResultAt]).toEqual([1, 541 * M])
})

test('a quiet notice that takes long to be refused goes again a minute after that', { timeoutMs: 30000 }, async ($, on) => {
  let tries = 0
  let refuse = () => {}
  on('prompt.submit', async () => {
    tries += 1
    if (tries === 1) await new Promise<void>(resolve => (refuse = resolve))
    throw new Error('refused')
  })
  const { clock, log } = await codexOf($, on, 540 * M)
  await log({ at: 540 * M, type: 'sent', text: review(C) }, { at: 540 * M, type: 'started' })
  await clock.advance(13 * M)
  expect(tries).toBe(1)
  refuse()
  await clock.advance(M / 2)
  expect(tries).toBe(1)
  await clock.advance(M)
  expect(tries).toBe(2)
})

// Each of Claude's two readings, one fetched and one measured
test("a reset that is no time leaves the limits of Claude's plan at work", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on)
  const notices = noticesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a'], { limits: { week: 66, fiveHour: 66 } }))
  put(REVIEW, '# Review\n')
  on('session.measure', () => ({ changed: [] }))
  on('session.authorize', () => ({ value: { kind: 'bearer', handle: 'h' } }) as never)
  const text = JSON.stringify({ seven_day: { utilization: 70, resets_at: 'Thursday' } })
  on('http.fetch', () => ({ value: { ok: true, status: 200, headers: {}, text } }) as never)
  started(on, { agents: [running('rw-a')] })
  await $.session.start(START)
  await $.session.measure({ rateLimits: [{ kind: 'five_hour', percentUsed: 70, resetsAt: 'Thursday' }] } as never)
  await clock.advance(3 * M)
  const pause = (name: string) =>
    `The plan's ${name} usage is at 70%, at the review's ${name} limit of 66%: ` +
    'pause the review, per the autoreview skill.'
  expect(notices.sort()).toEqual([pause('5-hour'), pause('weekly')])
})
