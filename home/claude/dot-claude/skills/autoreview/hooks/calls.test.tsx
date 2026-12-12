import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { noteSentIn } from './register'
import type { Stats } from './register'

// The hooks of this session's own turns, commands, tool calls and launches,
// over files, a store and the review atom of the test's own, with no session.start,
// so that no poll runs
const M = 60000
const REVIEW = '/repo/.claude/reviews/x.review'
const STATS = '/repo/.claude/reviews/x.stats.json'
const SETTINGS = '/repo/.claude/reviews/x.settings.json'
const Y_REVIEW = '/repo/.claude/reviews/y.review'
const Y_SETTINGS = '/repo/.claude/reviews/y.settings.json'

// Files of the test's own, which the plugin stats, reads, writes, moves and deletes,
// and the review the plugin names, from the one given, as it last set it,
// with a call before each read of it, as to hold it there,
// and every review it named, the last one last, in `named`
function filesOf(on: On, review = REVIEW, beforeReview: () => unknown = () => {}) {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const named = [review]
  let version = 1
  let tick = 0
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (tick += 1) })
  on('state.get', async ($, e, next) => {
    if ((e as { key?: string }).key !== 'review') return next(e)
    await beforeReview()
    return { value: { value: { shape: 'review-1', value: named.at(-1) }, version } }
  })
  on('state.set', ($, e, next) => {
    const set = e as unknown as { key?: string; value?: { value?: string } }
    if (set.key !== 'review') return next(e)
    named.push(set.value?.value ?? '')
    version += 1
    return { value: { isSet: true as const, version } }
  })
  on('fs.stat', ($, e) => {
    const file = files.get(e.path)
    return file === undefined
      ? { deny: `stat ${e.path} failed: ENOENT` }
      : { value: { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
  })
  on('fs.read', ($, e) => {
    const file = files.get(e.path)
    return file === undefined ? { deny: `read ${e.path} failed: ENOENT` } : { value: file.text }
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
  on('session.id', () => ({ value: 's' }))
  on('agent.list', () => ({ value: [] }))
  on('ui.log', () => ({ value: undefined }))
  // Each call's permission check allows it
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('tool.run', () => ({ result: 'done' }))
  return { files, put, named }
}

// The settings file of a review, which gives a devSession and reviewers of agents `${letter}1`
const settingsOf = (devSession: string, names: string[], more: object = {}) =>
  JSON.stringify({ devSession, reviewers: names.map(name => ({ name, agent: `${name.slice(-1)}1` })), ...more })

// A store of the test's own, from the entries given
function storeOf(on: On, entries: Record<string, string> = {}) {
  const store = new Map(Object.entries(entries))
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
    store.set(e.key, String(e.value))
    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  return store
}

// A point a stand-in waits at once it is armed, which tells the test it got there
function gate() {
  let reach = () => {}
  let release = () => {}
  const reached = new Promise<void>(resolve => (reach = resolve))
  const released = new Promise<void>(resolve => (release = resolve))
  return { reached, release, wait: () => (reach(), released) }
}

// Write a file by the main loop's Write call
async function write($: Engine, path: string): Promise<void> {
  await $.tool.call({ tool: 'Write', file_path: path, content: '{}', tool_use_id: `toolu_${path}` } as never)
}

// The engine's spawns, each of the agent ID given by its description, else of the description
const agents = (on: On, ids: Record<string, string>) =>
  on('agent.spawn', ($, e) => ({ model: 'claude-opus-5-5', agentId: ids[e.description] ?? e.description }))

// Launch a reviewer with its first task after a line of the rules,
// in its worktree as given, which no git checks here
async function launch($: Engine, name: string, task: string, line = ''): Promise<void> {
  await $.agent.spawn({
    tool_use_id: `toolu_${name}`,
    prompt: `This is a reviewer for the fixing session.\n\n${line}\n\n${task}\nThe review file is ${REVIEW}.`,
    description: name,
    subagentType: 'autoreview:reviewer',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    cwd: `/repo/.claude/worktrees/x-${name}`,
  })
}

test("a turn queued behind a turn whose end is under way counts that turn's fixing up to its own start", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  // The queued turn's read of the review, held while armed
  let start: ReturnType<typeof gate> | undefined
  const { files, put } = filesOf(on, REVIEW, async () => {
    const held = start
    start = undefined
    if (held !== undefined) await held.wait()
  })
  put(SETTINGS, '{}')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 500 * M }))
  on('turn.start', () => ({ turnId: 't' }))
  // The engine's end of the first turn, held until the queued turn has started
  const end = gate()
  on('turn.complete', async () => {
    await end.wait()
    return { text: 'done' }
  })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await clock.advance(5 * M)
  const ending = $.turn.complete({ answer: 'done', durationMs: 5 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await end.reached
  // The queued turn starts 2m later, and is held before it notes its start
  await clock.advance(2 * M)
  start = gate()
  const held = start
  const starting = $.turn.start({ text: 'queued', turnId: 't2' })
  await held.reached
  end.release()
  await ending
  held.release()
  await starting
  await clock.advance(M)
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  // 5m of the first turn and the 2m between its end and the queued turn's start
  expect([stats.fixedMs / M, stats.turnAt / M]).toEqual([7, 547])
})

// The engine's panes, both placed, the one shown in `panes.shown`,
// where an open with the keys raises its pane while `panes.isRaising`,
// as the engine refuses to over text in the composer
function panesOf(on: On) {
  const panes = { shown: 'autoreview-findings', isRaising: true }
  on('ui.open', ($, e) => {
    const { id, focus } = e as { id: string; focus?: boolean }
    if (focus === true && panes.isRaising) panes.shown = id
    return { value: { isPlaced: true as const } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({
    value: ['autoreview', 'autoreview-findings'].map(id => ({
      id, title: id, isShown: id === panes.shown, isFocused: false, isPlaced: true,
    })),
  }))
  return panes
}

const run = (command: string) => ({ command, args: '', origin: { kind: 'composer' } }) as never

test('a command raises its pane from behind another tab, and says whether the pane came up', async ($, on) => {
  const panes = panesOf(on)
  const cockpit = await $.command.run(run('autoreview-cockpit'))
  expect(cockpit.text).toBe('Autoreview Cockpit opened. Esc gives the keys back to the prompt.')
  expect(panes.shown).toBe('autoreview')
  // A pane shown already is only opened
  expect((await $.command.run(run('autoreview-cockpit'))).text).toBe('Autoreview Cockpit opened.')
  // The engine leaves a pane behind its tab when it refuses to raise it
  panes.isRaising = false
  expect((await $.command.run(run('autoreview-findings'))).text).toBe('Autoreview Findings opened behind another tab.')
})

test('a write of the settings file with a pause in it ends the links of the pause notices that entered', async ($, on) => {
  const { put } = filesOf(on)
  const keys = [`five_hourPending:${REVIEW}`, `seven_dayPending:${REVIEW}`]
  const store = storeOf(on, { [keys[0] ?? '']: '90:7', [keys[1] ?? '']: '80:9' })
  put(REVIEW, '# Review\n')
  // A write with no pause in the file keeps them
  put(SETTINGS, settingsOf('s', ['rw-a']))
  await write($, SETTINGS)
  expect(keys.map(key => store.get(key))).toEqual(['90:7', '80:9'])
  put(SETTINGS, settingsOf('s', ['rw-a'], { paused: 'five-hour' }))
  await write($, SETTINGS)
  expect(keys.map(key => store.get(key))).toEqual(['', ''])
})

// A review whose old reviewer rw-a, of agent a1, has five rounds and its last finding, A9
function adopting(put: (path: string, text: string) => void, devSession: string): void {
  put(SETTINGS, settingsOf(devSession, ['rw-a']))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({
    reviewers: {
      'rw-a': { tasks: [], rounds: 5, lastResultAt: 500 * M, lastRoundMs: M, totalMs: 9 * M, lastFinding: 9 },
    },
    agents: { a1: { input: 100, output: 20, cost: 1, parent: '' } },
  }))
}

const TAKEN_OVER = 'The file /tmp/a.txt is your previous live context, from agent a1: read all of it.'
const commit = 'a'.repeat(40)
const report = `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`

test("a reviewer launched with an old agent's live context before the review is known takes over its tree once it is", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  // The settings file does not give this session's ID yet, so the launch learns no review
  const { files, put, named } = filesOf(on, '')
  storeOf(on)
  adopting(put, 'other')
  agents(on, { 'rw-b': 'b1' })
  await launch($, 'rw-b', report, TAKEN_OVER)
  expect(named.at(-1)).toBe('')
  // This session writes its ID and the new reviewer to the settings file, which names the review
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  await write($, SETTINGS)
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.agents.a1.parent).toBe('b1')
  expect(stats.reviewers['rw-a']).toBeUndefined()
  expect(stats.reviewers['rw-b']).toMatchObject({ rounds: 6, totalMs: 9 * M })
})

test('a reviewer launched with the live context of an agent whose reviewer has no stats takes over its tree', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on)
  put(SETTINGS, settingsOf('s', ['rw-a']))
  put(REVIEW, '# Review\n')
  // rw-a ran no round that this session saw
  put(STATS, JSON.stringify({ reviewers: {}, agents: { a1: { input: 100, output: 20, cost: 1, parent: '' } } }))
  agents(on, { 'rw-b': 'b1' })
  await launch($, 'rw-b', report, TAKEN_OVER)
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.agents.a1.parent).toBe('b1')
  expect(stats.reviewers['rw-b'].rounds).toBe(1)
  expect(stats.reviewers['rw-b'].tasks[0].start).toEqual({ input: 100, output: 20, cost: 1 })
})

test("a write that names this session's new review takes it in place of one another session has taken", async ($, on) => {
  const { put, named } = filesOf(on)
  storeOf(on)
  put(SETTINGS, settingsOf('other', ['rw-a']))
  put(REVIEW, '# Review\n')
  put(Y_SETTINGS, settingsOf('s', ['rw-b']))
  put(Y_REVIEW, '# Review\n')
  await write($, Y_SETTINGS)
  expect(named.at(-1)).toBe(Y_REVIEW)
})

test('a launch on a full review ends the fixing while the other reviewers hold only paused tasks', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on)
  const [c, d] = ['c'.repeat(40), 'd'.repeat(40)]
  put(SETTINGS, settingsOf('s', ['rw-a', 'rw-b']))
  put(REVIEW, '# Review\n')
  // rw-a's task is paused, and the round's fixing ran 10m since its first result
  const all: Stats = { reviewers: {} }
  const sent = (text: string, at: number) => noteSentIn(all, 'rw-a', 'a1', text, at, false, undefined)
  sent(`Snapshot ${c}: run /code-review on this report.\n/repo: ${c}`, 480 * M)
  sent(`Pause the task at snapshot ${c}.\n\nStop working on it.`, 490 * M)
  all.firstResultAt = 500 * M
  all.fixedMs = 10 * M
  put(STATS, JSON.stringify(all))
  agents(on, { 'rw-b': 'b1' })
  await launch($, 'rw-b', `Snapshot ${d}: run /code-review on this report.\n/repo: ${d}`)
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.firstResultAt).toBeUndefined()
  expect(stats.lastFixMs).toBe(10 * M)
})
