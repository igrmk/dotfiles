import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On } from 'claude-code'

import { noteResultIn, noteSentIn } from './register'
import type { Stats } from './register'

// The turn hooks over files, a clock and the review atom of the test's own,
// with no session.start, so that no poll runs,
// but for the tests of a poll, which fire it
const M = 60000
const REVIEW = '/repo/.claude/reviews/x.review'
const STATS = '/repo/.claude/reviews/x.stats.json'
const SETTINGS = '/repo/.claude/reviews/x.settings.json'

// Files of the test's own, which the plugin stats, reads, writes, moves and deletes,
// with the review the plugin recalls, as `review` gives it at each recall,
// and a call before each stat, as to hold it there,
// and the paths whose stats fail other than as missing, in `failing`,
// and every path read, in `reads`,
// and the questions of the review file's last read that worked as a reload keeps them, to set,
// in `kept`
function filesOf(on: On, review: () => string | Promise<string>, beforeStat: (path: string) => unknown = () => {}) {
  const failing = new Set<string>()
  // Files whose look works and whose read fails, and those that another hand deletes
  // right before the next read of them
  const unreadable = new Set<string>()
  const vanishing = new Set<string>()
  const reads: string[] = []
  const files = new Map<string, { text: string; mtimeMs: number }>()
  let tick = 0
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (tick += 1) })
  const kept: { questionsRead?: { path: string; ids: string[] } } = {}
  on('state.get', async ($, e, next) => {
    const { questionsRead } = kept
    if ((e as { key?: string }).key === 'questionsRead' && questionsRead !== undefined) {
      return { value: { value: { shape: 'questions-read-1', value: questionsRead }, version: 1 } }
    }
    if (!JSON.stringify(e).includes('"review"')) return next(e)
    return { value: { value: { shape: 'review-1', value: await review() }, version: 1 } }
  })
  on('fs.stat', async ($, e) => {
    await beforeStat(e.path)
    if (failing.has(e.path)) return { deny: `stat ${e.path} failed: EIO` }
    const file = files.get(e.path)
    return file === undefined
      ? { deny: `stat ${e.path} failed: ENOENT` }
      : { value: { kind: 'file' as const, size: file.text.length, mtimeMs: file.mtimeMs, isLink: false } }
  })
  on('fs.read', ($, e) => {
    reads.push(e.path)
    if (vanishing.delete(e.path)) files.delete(e.path)
    if (unreadable.has(e.path)) return { deny: `read ${e.path} failed: EIO` }
    const file = files.get(e.path)
    if (file === undefined) return { deny: `read ${e.path} failed: ENOENT` }
    // Its range alone when it names one, and a refusal of a file over 4 MiB read whole,
    // as the engine gives them
    const limit = 4 * 1024 * 1024
    if (e.offset === undefined && e.length === undefined && file.text.length > limit) {
      return { deny: `$.fs.read: ${e.path} refused: the file is over the ${limit}-byte limit` }
    }
    const offset = e.offset ?? 0
    return { value: file.text.slice(offset, offset + (e.length ?? file.text.length)) }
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
    if (command === 'rm') {
      files.delete(e.argv.at(-1) ?? '')
      return ran(0)
    }
    if (command !== 'mv' || file === undefined) return ran(1)
    files.delete(from)
    put(to, file.text)
    return ran(0)
  })
  return { files, put, failing, unreadable, vanishing, reads, kept }
}

test('a turn that starts before the review is known counts from its own start, as the turn hooks note it', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  let known = ''
  const { files, put } = filesOf(on, () => known)
  // A process died in a turn from 85m, with 20m fixed before it
  put(SETTINGS, '{}')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 80 * M, fixedMs: 20 * M, turnAt: 85 * M }))
  on('turn.start', () => ({ turnId: 't1' }))
  on('turn.complete', () => ({ text: 'done' }))
  await $.turn.start({ text: 'go on', turnId: 't1' })
  // The poll recalls the review after the turn's start found none
  known = REVIEW
  await clock.advance(5 * M)
  await $.turn.complete({ answer: 'done', durationMs: 5 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect([stats.fixedMs / M, stats.turnAt]).toEqual([25, undefined])
})

// The rest of an engine that a session.start, and so the polls, run against,
// with no panes and no agents
function started(on: On, agents: AgentInfo[] = []) {
  on('ui.log', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: false as const, reason: 'the test draws no pane' } }))
  on('env.get', () => ({ value: '/home/u' }))
  on('session.start', () => ({ cwd: '/repo' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('agent.list', () => ({ value: agents }))
  on('command.register', (_, e) => ({ value: { command: (e as { name: string }).name } }))
  on('session.id', () => ({ value: 's' }))
}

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
  let known = ''
  // The end's read of the stats file, and the queued turn's read of the review, held while armed
  let statsLeft = Infinity
  const end = gate()
  let start: ReturnType<typeof gate> | undefined
  const { files, put } = filesOf(
    on,
    async () => {
      const held = start
      start = undefined
      if (held !== undefined) await held.wait()
      return known
    },
    async path => {
      if (path === STATS && (statsLeft -= 1) === 0) await end.wait()
    },
  )
  // A process died in a turn from 85m, with 20m fixed before it
  put(SETTINGS, '{}')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 80 * M, fixedMs: 20 * M, turnAt: 85 * M }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  // The turn starts before the review is known, which a tool call then names
  await $.turn.start({ text: 'go on', turnId: 't1' })
  known = REVIEW
  await clock.advance(5 * M)
  // Hold the end at its second read of the stats file, after noteActive's,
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
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect([stats.fixedMs / M, stats.turnAt / M]).toEqual([25, 545])
})

test('a wait whose end starts the fixing anew as its turn ends leaves no fixing under way after the turn', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  // The next look at the stats file, held while armed
  let statsLeft = Infinity
  const look = gate()
  const { files, put } = filesOf(
    on,
    () => REVIEW,
    async path => {
      if (path === STATS && (statsLeft -= 1) === 0) await look.wait()
    },
  )
  put(SETTINGS, '{}')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 500 * M }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  on('session.state', ($, e) => ({ status: e.status }))
  // 1m of fixing, then a wait of the main loop's own, 10m long
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await clock.advance(M)
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(10 * M)
  // The wait's end starts the fixing anew, held at its look at the stats file until the turn,
  // 1m later, has ended
  statsLeft = 1
  const resumed = $.session.state({ status: 'busy' })
  await look.reached
  await clock.advance(M)
  await $.turn.complete({ answer: 'done', durationMs: 12 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  look.release()
  await resumed
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect([stats.fixedMs / M, stats.turnAt]).toEqual([2, undefined])
})

test('a wait whose end starts the fixing anew once a queued turn started leaves that turn its own start', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  // The next look at the stats file, held while armed
  let statsLeft = Infinity
  const look = gate()
  const { files, put } = filesOf(
    on,
    () => REVIEW,
    async path => {
      if (path === STATS && (statsLeft -= 1) === 0) await look.wait()
    },
  )
  put(SETTINGS, '{}')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 500 * M }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  on('session.state', ($, e) => ({ status: e.status }))
  // 1m of fixing, then a wait of the main loop's own, 10m long
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await clock.advance(M)
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(10 * M)
  // The wait's end starts the fixing anew, held at its look at the stats file until the turn
  // has ended, 1m later, and a queued turn has started, 1m after that, and run 1m
  statsLeft = 1
  const resumed = $.session.state({ status: 'busy' })
  await look.reached
  await clock.advance(M)
  await $.turn.complete({ answer: 'done', durationMs: 12 * M, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.advance(M)
  await $.turn.start({ text: 'next', turnId: 't2' })
  look.release()
  await resumed
  await clock.advance(M)
  await $.turn.complete({ answer: 'done', durationMs: M, isAborted: false, turnId: 't2', reason: 'answer' })
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect([stats.fixedMs / M, stats.turnAt]).toEqual([3, undefined])
})

test('a restart into a paused review counts the time the session was closed as no fixing', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on, () => REVIEW)
  // A process died in a turn from 120m, with 10m fixed before it, and the review is paused
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }], paused: 'user' }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({
    reviewers: { 'rw-a': { tasks: [], rounds: 3 } },
    firstResultAt: 100 * M, fixedMs: 10 * M, turnAt: 120 * M,
  }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  // The fixing before the end of the earlier process, and none of the time since
  expect(stats.lastFixMs).toBe(10 * M)
})

test('a poll notes late a turn that started before the review was known, from its start', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  let known = ''
  const { files, put } = filesOf(on, () => known)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 500 * M }))
  started(on)
  on('turn.start', () => ({ turnId: 't1' }))
  await $.turn.start({ text: 'go on', turnId: 't1' })
  // The review becomes known after the turn's start, and the poll finds the turn under way
  known = REVIEW
  await clock.advance(M)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  // The stats file is written a while after the note
  await clock.advance(M)
  expect(JSON.parse(files.get(STATS)?.text ?? '{}').turnAt).toBe(540 * M)
})

test("a wait in a turn counts as no fixing when it is the main loop's own", { timeoutMs: 30000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on, () => REVIEW)
  put(SETTINGS, '{}')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 500 * M }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: 'done' }))
  on('session.state', ($, e) => ({ status: e.status }))
  // Each call's permission check asks the user, so a call that the test makes is refused,
  // as no one answers its prompt,
  // but for a call whose ID starts with `toolu_`, as an Agent call,
  // or with `asked_`, whose prompt the person answers once the test lets it,
  // each of which runs until the test ends it
  on('tool.check', (_, e) => ({ decision: e.tool_use_id?.startsWith('toolu_') ? ('allow' as const) : ('ask' as const) }))
  // Auto mode's classifier gives each call the verdict `judgeAs` names,
  // once the test lets it while `judging` holds it
  let judging: Promise<void> | undefined
  let judgeAs: 'allow' | 'ask' = 'allow'
  on('tool.judge', async () => {
    await judging
    return { decision: judgeAs }
  })
  const ending = new Map<string, () => void>()
  on('tool.run', async (_, e) => {
    if (/^(toolu|asked)_/.test(e.tool_use_id)) await new Promise<void>(resolve => ending.set(e.tool_use_id, resolve))
    return { result: 'ran' }
  })
  // The person answers the prompt of a call whose ID starts with `asked_` once the test lets it
  const answers = new Map<string, () => void>()
  const answered = new Map<string, Promise<void>>()
  const answerOf = (id: string) => {
    if (!answered.has(id)) answered.set(id, new Promise<void>(resolve => answers.set(id, resolve)))
    return answered.get(id)
  }
  on('classic.PermissionRequest' as never, (async (_: unknown, e: { tool_input?: { command?: string } }, next: (e: unknown) => unknown) => {
    const id = String(e.tool_input?.command)
    if (!id.startsWith('asked_')) return next(e)
    await answerOf(id)
    return { decision: { behavior: 'allow' } }
  }) as never)
  // A call of the main loop's, inside its tool.call as the engine makes it, whose check asks:
  // answer() has the person allow it, which runs it, and end() ends its run
  const asked = async (id: string) => {
    const call = $.tool.call({ tool: 'Bash', command: id, tool_use_id: id } as never)
    await clock.settle()
    return {
      answer: async () => {
        void answerOf(id)
        answers.get(id)?.()
        await clock.settle()
      },
      end: async () => {
        ending.get(id)?.()
        await call
      },
    }
  }
  // Start a call of a loop's that runs until the end that this returns
  const run = async (id: string, agentId?: string) => {
    const ran = $.tool.call({ tool: 'Agent', tool_use_id: id, ...(agentId && { agentId }) } as never)
    await clock.settle()
    return async () => {
      ending.get(id)?.()
      await ran
    }
  }
  // A subagent started as a helper is f1, as a worker b1, and any other by its description
  on('agent.spawn', ($, e) => ({
    model: 'claude-opus-5-5',
    agentId: ({ helper: 'f1', worker: 'b1' } as Record<string, string>)[e.description] ?? e.description,
  }))
  // with the fields given in `extra`, as a reviewer's type and worktree or a Workflow's call
  const spawn = (description: string, background: boolean, parentAgentId?: string, extra: object = {}) =>
    $.agent.spawn({
      tool_use_id: `toolu_${description}`,
      prompt: 'Help',
      description,
      subagentType: 'general-purpose',
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'claude-opus-5-5',
      background,
      fork: false,
      ...(parentAgentId && { parentAgentId }),
      ...extra,
    })
  // A subagent that a loop starts in the foreground by an Agent call, and the end of that call
  const runForeground = async (id: string, parentAgentId?: string) => {
    const end = await run(`toolu_${id}`, parentAgentId)
    await spawn(id, false, parentAgentId)
    return end
  }
  // A step of the main loop's streams until the test lets it end, while `streaming` holds it
  let streaming: Promise<void> | undefined
  on('turn.step', async function* (_, e) {
    await streaming
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })
  const step = async (agentId?: string) => {
    const steps = $.turn.step({ turnId: 't1', index: 0, model: 'm', messageCount: 1, ...(agentId && { agentId }) })
    for await (const _ of steps);
  }
  // A call of the main loop's, or of a subagent's, whose permission check asks the user
  const ask = (id: string, agentId?: string) =>
    $.tool.check({ tool: 'Bash', input: {}, tool_use_id: id, ...(agentId && { agentId }) } as never)
  const turn = async (id: string, during: () => Promise<void>) => {
    await $.turn.start({ text: 'go on', turnId: id })
    await clock.advance(M)
    await during()
    await clock.advance(M)
    await $.turn.complete({ answer: 'done', durationMs: 3 * M, isAborted: false, turnId: id, reason: 'answer' })
    await clock.settle()
  }
  const fixedMs = () => JSON.parse(files.get(STATS)?.text ?? '{}').fixedMs / M
  // The main loop's permission prompt: 1m of fixing,
  // 1m of waiting, which a reviewer's step leaves so, and 1m of fixing
  await turn('t1', async () => {
    await ask('u1')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await step('a1')
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(2)
  // A reviewer's permission prompt, which no call of the main loop's waits on,
  // answered during a long call of the main loop's: 3m of fixing
  await turn('t2', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(5)
  // A wait of another kind that the main loop works through, as a step of its starts,
  // and then a permission prompt of its own, which no change of state shows:
  // 3m of fixing, 1m of waiting
  await turn('t3', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'worker request' })
    await clock.advance(M)
    await step()
    await ask('u3')
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u3' } as never)
  })
  expect(fixedMs()).toBe(8)
  // A wait that comes while the main loop's response still streams, and so is its own,
  // as the step that ends then started before it: 2m of fixing
  await turn('t4', async () => {
    let end = () => {}
    streaming = new Promise(resolve => (end = resolve))
    const streamed = step()
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    await clock.advance(M)
    end()
    await streamed
    streaming = undefined
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(10)
  // A call of the main loop's that auto mode allows waits on no one,
  // so a permission prompt meanwhile is a reviewer's: 3m of fixing
  await turn('t5', async () => {
    await ask('u5')
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u5' })
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(13)
  // The main loop's prompt that a reviewer's overlaps, answered first: 3m of fixing,
  // as the fixing starts anew once the call runs, while the reviewer's prompt still shows
  await turn('t6', async () => {
    await ask('u6')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u6' } as never)
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(16)
  // The main loop's prompt that comes while a reviewer's shows: 2m of fixing
  await turn('t7', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await ask('u7')
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(18)
  // A call of the main loop's that the user refuses at its prompt waits no more,
  // so a reviewer's prompt later in the turn is no wait of its own: 4m of fixing, 1m of waiting
  await turn('t8', async () => {
    await ask('u8')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.call({ tool: 'Bash', command: 'true', tool_use_id: 'u8' } as never)
    await $.session.state({ status: 'busy' })
    await clock.advance(M)
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(22)
  // A call of the main loop's that auto mode's classifier judges while a reviewer's prompt shows
  // waits on no prompt meanwhile: 3m of fixing
  await turn('t9', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await ask('u9')
    let judged = () => {}
    judging = new Promise(resolve => (judged = resolve))
    const judge = $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u9' })
    await clock.advance(M)
    judged()
    await judge
    judging = undefined
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u9' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(25)
  // A subagent that the main loop started in the foreground holds it,
  // so its permission prompt is a wait of the main loop's: 2m of fixing, 1m of waiting
  await turn('t10', async () => {
    await spawn('helper', false)
    await ask('uf', 'f1')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'uf', agentId: 'f1' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(27)
  // A subagent that the main loop started in the background holds it not,
  // so its permission prompt, which auto mode puts to the user, is no wait of the main loop's:
  // 3m of fixing
  await turn('t11', async () => {
    await spawn('worker', true)
    await ask('ub', 'b1')
    judgeAs = 'ask'
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'ub', agentId: 'b1' } as never)
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'ub', agentId: 'b1' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(30)
  // A subagent's step shows nothing of the main loop's own dialog: 2m of fixing, 1m of waiting
  await turn('t12', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
    await step('b1')
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(32)
  // A call of the main loop's that auto mode puts to the user waits on its prompt:
  // 2m of fixing, 1m of waiting
  await turn('t13', async () => {
    await ask('uj')
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'uj' })
    judgeAs = 'allow'
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'uj' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(34)
  // A wait between turns starts no fixing when it ends: 2m of fixing in the next turn
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(M)
  await $.session.state({ status: 'busy' })
  await clock.advance(10 * M)
  await turn('t14', async () => {})
  expect(fixedMs()).toBe(36)
  // Once the main loop's own prompt is answered, a sandbox request that showed meanwhile
  // is another's: 2m of fixing, 1m of waiting
  await turn('t15', async () => {
    await ask('us')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'us' } as never)
    await step()
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(38)
  // A step of the main loop's that starts while the wait's time is read,
  // an hour after the last turn, counts none of that hour: 2m of fixing each
  for (const [i, delay] of [0, 2, 5, 10, 20, 40].entries()) {
    await clock.advance(60 * M)
    await turn(`t${16 + i}`, async () => {
      const waited = $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
      for (let tick = 0; tick < delay; tick += 1) await Promise.resolve()
      await step()
      await waited
      await $.session.state({ status: 'busy' })
    })
    expect(fixedMs()).toBe(40 + 2 * i)
  }
  // A step of the main loop's that starts once the wait is noted, before its time is read,
  // shows the wait to be another's, through the minute it then shows: 3m of fixing each
  for (const [i, delay] of [10, 20, 40].entries()) {
    await turn(`t${22 + i}`, async () => {
      const waited = $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
      for (let tick = 0; tick < delay; tick += 1) await Promise.resolve()
      await step()
      await clock.advance(M)
      await waited
      await $.session.state({ status: 'busy' })
    })
    expect(fixedMs()).toBe(53 + 3 * i)
  }
  // A foreground subagent that moved to the background, as its Agent call ended,
  // holds the main loop no more, so its permission prompt is no wait of the main loop's:
  // 3m of fixing
  await turn('t25', async () => {
    const end = await runForeground('f2')
    await end()
    await ask('u25', 'f2')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u25', agentId: 'f2' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(62)
  // A foreground subagent whose Agent call ends while its prompt shows, as the engine moves it
  // to the background, holds the main loop until then: 3m of fixing, 1m of waiting
  await turn('t26', async () => {
    const end = await runForeground('f3')
    await ask('u26', 'f3')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await end()
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u26', agentId: 'f3' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(65)
  // A subagent that a foreground subagent starts in the foreground holds the main loop too:
  // 2m of fixing, 1m of waiting
  await turn('t27', async () => {
    const end = await runForeground('f4')
    const endInner = await runForeground('f5', 'f4')
    await ask('u27', 'f5')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u27', agentId: 'f5' } as never)
    await $.session.state({ status: 'busy' })
    await endInner()
    await end()
  })
  expect(fixedMs()).toBe(67)
  // A step of a foreground subagent that the main loop waits on alone shows that a wait
  // is not the main loop's, as the main loop's own step does: 3m of fixing
  await turn('t28', async () => {
    const end = await runForeground('f6')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await clock.advance(M)
    await step('f6')
    await $.session.state({ status: 'busy' })
    await end()
  })
  expect(fixedMs()).toBe(70)
  // While the main loop runs another call beside the Agent call, which may wait on the user,
  // the subagent's step shows nothing: 2m of fixing, 1m of waiting
  await turn('t29', async () => {
    const end = await runForeground('f7')
    const endOther = await run('toolu_other')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await step('f7')
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
    await endOther()
    await end()
  })
  expect(fixedMs()).toBe(72)
  // A sandbox request that shows once the main loop's own prompt is answered may be its own,
  // as for a call of the same response, so it holds the fixing until a step shows otherwise,
  // which no step does before the request ends here: 2m of fixing, 2m of waiting
  await turn('t30', async () => {
    const endSandboxed = await run('toolu_sandboxed')
    await ask('u30')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u30' } as never)
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
    await endSandboxed()
    await step()
  })
  expect(fixedMs()).toBe(74)
  // A call of the main loop's that auto mode's classifier judges for a minute,
  // after its permission check asked while a reviewer's prompt shows, and then runs: 4m of fixing
  await turn('t31', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await ask('u31')
    await clock.settle()
    let judged = () => {}
    judging = new Promise(resolve => (judged = resolve))
    const judge = $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u31' })
    await clock.advance(M)
    judged()
    await judge
    judging = undefined
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u31' } as never)
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(78)
  // The same call put to the user once the classifier judged it, whose prompt then shows 2m:
  // 4m of fixing, 2m of waiting
  await turn('t32', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await ask('u32')
    await clock.settle()
    let judged = () => {}
    judging = new Promise(resolve => (judged = resolve))
    judgeAs = 'ask'
    const judge = $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u32' })
    await clock.advance(M)
    judged()
    await judge
    judging = undefined
    judgeAs = 'allow'
    await clock.settle()
    await clock.advance(2 * M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u32' } as never)
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(82)
  // A reviewer's sandbox request that shows while the main loop's own prompt is answered,
  // whose call then runs 5m, with the request answered 2m in and the next step at the call's end,
  // is no wait of the main loop's, as it runs no other call: 7m of fixing, 1m of waiting
  await turn('t33', async () => {
    const call = await asked('asked_33')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await call.answer()
    await clock.advance(2 * M)
    await $.session.state({ status: 'busy' })
    await clock.advance(3 * M)
    await call.end()
    await step()
  })
  expect(fixedMs()).toBe(89)
  // A step of a Workflow's agent shows nothing of a sandbox request,
  // as no loop waits on a Workflow's agents: 2m of fixing, 2m of waiting
  await turn('t34', async () => {
    const end = await run('toolu_wf')
    for (const [name, index] of [['w1', 1], ['w2', 2]] as const) {
      await spawn(name, false, undefined, { tool_use_id: 'toolu_wf', workflow: { runId: 'wf_1', agentIndex: index } })
    }
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await step('w1')
    await clock.advance(2 * M)
    await $.session.state({ status: 'busy' })
    await end()
  })
  expect(fixedMs()).toBe(91)
  // A subagent that a reviewer starts in the foreground holds the reviewer, not the main loop,
  // so its permission prompt is no wait of the main loop's: 3m of fixing
  await turn('t35', async () => {
    await spawn('rw-b', true, undefined, { subagentType: 'autoreview:reviewer', cwd: '/repo/.claude/worktrees/x-rw-b' })
    await spawn('h1', false, 'rw-b')
    await ask('u35', 'h1')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u35', agentId: 'h1' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(94)
  // A foreground subagent's foreground subagent whose prompt shows as the outer Agent call ends
  // holds the main loop until then: 3m of fixing, 1m of waiting
  await turn('t36', async () => {
    const end = await runForeground('f8')
    const endInner = await runForeground('f9', 'f8')
    await ask('u36', 'f9')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await end()
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u36', agentId: 'f9' } as never)
    await $.session.state({ status: 'busy' })
    await endInner()
  })
  expect(fixedMs()).toBe(97)
  // A foreground subagent's foreground subagent that asks once the outer Agent call ended,
  // as on Ctrl+B, holds the main loop no more: 3m of fixing
  await turn('t37', async () => {
    const end = await runForeground('f10')
    const endInner = await runForeground('f11', 'f10')
    await end()
    await ask('u37', 'f11')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await step()
    await clock.advance(M)
    await step()
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u37', agentId: 'f11' } as never)
    await $.session.state({ status: 'busy' })
    await endInner()
  })
  expect(fixedMs()).toBe(100)
  // A step of a foreground subagent's foreground subagent shows nothing
  // while the main loop runs another call beside the outer Agent call,
  // which may wait on the sandbox: 2m of fixing, 2m of waiting
  await turn('t38', async () => {
    const end = await runForeground('f12')
    const endSide = await run('toolu_side')
    const endInner = await runForeground('f13', 'f12')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await step('f13')
    await clock.advance(2 * M)
    await $.session.state({ status: 'busy' })
    await endSide()
    await endInner()
    await end()
  })
  expect(fixedMs()).toBe(102)
  // The end of the main loop's Agent call settles none of the main loop's own calls,
  // so a prompt of one beside it holds the fixing on: 2m of fixing, 1m of waiting
  await turn('t39', async () => {
    const end = await runForeground('f14')
    await ask('u39')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await end()
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u39' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(104)
  // A subagent that no call starts, as with an empty call ID, holds the main loop not,
  // even when started in the foreground: 3m of fixing
  await turn('t40', async () => {
    await spawn('f15', false, undefined, { tool_use_id: '' })
    await ask('u40', 'f15')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u40', agentId: 'f15' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(107)
  // Calls of the main loop's that auto mode's classifier allows, a minute apart,
  // while a reviewer's dialog shows, wait on no prompt, unlike its own prompt after them,
  // whose call then runs alone: 6m of fixing, 1m of waiting
  await turn('t41', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
    for (const i of [1, 2, 3]) {
      await ask(`u41-${i}`)
      await clock.settle()
      await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: `u41-${i}` })
      await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: `u41-${i}` } as never)
      await clock.advance(M)
    }
    await ask('u41')
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u41' } as never)
    await step()
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(113)
  // While the main loop runs another call, a reviewer's sandbox request,
  // the main loop's own prompt for a minute, and then a call that auto mode's classifier allows,
  // which settles no prompt, before a step: 7m of fixing, 1m of waiting
  await turn('t42', async () => {
    const endSide = await run('toolu_side42')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await ask('u42')
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u42' } as never)
    await clock.advance(2 * M)
    await ask('u42-auto')
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u42-auto' })
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u42-auto' } as never)
    await endSide()
    await clock.advance(M)
    await step()
    await clock.advance(2 * M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(120)
  // A reviewer's sandbox request, then the main loop's own prompt for a minute, and steps:
  // the main loop worked before its prompt as after it, whether or not the state shows the prompt,
  // 9m of fixing, 1m of waiting
  for (const [i, isShown] of [false, true].entries()) {
    await turn(`t${43 + i}`, async () => {
      await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
      await clock.advance(2 * M)
      await ask(`u${43 + i}`)
      if (isShown) await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
      await clock.advance(M)
      await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: `u${43 + i}` } as never)
      if (isShown) await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
      await clock.advance(M / 5)
      await step()
      await clock.advance((4 * M) / 5)
      await step()
      await clock.advance(4 * M)
      await $.session.state({ status: 'busy' })
    })
    expect(fixedMs()).toBe(129 + 9 * i)
  }
  // A call of a foreground subagent's that auto mode's classifier judges for 10m
  // while a reviewer's prompt shows waits on no prompt meanwhile: 12m of fixing
  await turn('t45', async () => {
    const end = await runForeground('f16')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await ask('u45', 'f16')
    let judged = () => {}
    judging = new Promise(resolve => (judged = resolve))
    const judge = $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u45', agentId: 'f16' } as never)
    await clock.advance(10 * M)
    judged()
    await judge
    judging = undefined
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u45', agentId: 'f16' } as never)
    await $.session.state({ status: 'busy' })
    await end()
  })
  expect(fixedMs()).toBe(150)
  // A step that comes while the main loop's own prompt shows leaves that prompt its wait:
  // 2m of fixing, 1m of waiting
  await turn('t46', async () => {
    await ask('u46')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await step()
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u46' } as never)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(152)
  // A workflow agent spawns once its Workflow call has returned, its `background` false,
  // and holds no loop, so its permission prompt is no wait of the main loop's: 3m of fixing
  await turn('t47', async () => {
    const end = await run('toolu_wf2')
    await end()
    await spawn('w3', false, undefined, { tool_use_id: 'toolu_wf2', workflow: { runId: 'wf_2', agentIndex: 1 } })
    await ask('u47', 'w3')
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(155)
  // Two calls of the main loop's ask while a reviewer's dialog shows,
  // the person answers one after 3m, only then auto mode's classifier allows the other,
  // and the main loop steps: 3m of fixing, 3m of waiting
  await turn('t48', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    await ask('u48a')
    await ask('u48b')
    await clock.advance(3 * M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u48a' } as never)
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u48b' })
    await step()
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(158)
  // While a reviewer's sandbox request shows and the main loop runs a long call
  // beside a foreground subagent's Agent call, the subagent asks twice, 1m each, 1m apart,
  // and the main loop steps once both calls end: 8m of fixing, 2m of waiting
  await turn('t49', async () => {
    const endLong = await run('toolu_long49')
    const endHelper = await runForeground('f17')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    for (const id of ['u49a', 'u49b']) {
      await clock.advance(M)
      await ask(id, 'f17')
      await clock.advance(M)
      await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: id, agentId: 'f17' } as never)
    }
    await clock.advance(2 * M)
    await endHelper()
    await endLong()
    await step()
    await clock.advance(2 * M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(166)
  // A foreground subagent's answered prompt, while the main loop runs a call beside its Agent call
  // that may wait on the sandbox, shows nothing of the sandbox request that shows meanwhile:
  // 2m of fixing, 2m of waiting
  await turn('t50', async () => {
    const endSandboxed = await run('toolu_sandboxed50')
    const endHelper = await runForeground('f18')
    await ask('u50', 'f18')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u50', agentId: 'f18' } as never)
    await clock.advance(2 * M)
    await $.session.state({ status: 'busy' })
    await endHelper()
    await endSandboxed()
  })
  expect(fixedMs()).toBe(168)
  // While a reviewer's sandbox request shows, the main loop's call A asks 1m in,
  // its call B asks a minute later and auto mode's classifier allows it,
  // the person answers A a minute later, and the main loop steps a minute after:
  // 4m of fixing, 2m of waiting
  await turn('t51', async () => {
    const endLong = await run('toolu_long51')
    await $.session.state({ status: 'waiting', waitingFor: 'sandbox request' })
    await clock.advance(M)
    await ask('u51a')
    await clock.advance(M)
    await ask('u51b')
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u51b' })
    await clock.advance(M)
    await $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u51a' } as never)
    await clock.advance(M)
    await endLong()
    await step()
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(172)
  // As in t48, but auto mode's classifier allows the other call as the answered one starts to run,
  // before its settle has read the clock: 3m of fixing, 3m of waiting
  await turn('t52', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    await ask('u52a')
    await ask('u52b')
    await clock.advance(3 * M)
    const ran = $.tool.run({ tool: 'Bash', input: {}, tool_use_id: 'u52a' } as never)
    await $.tool.judge({ tool: 'Bash', input: {}, tool_use_id: 'u52b' })
    await ran
    await step()
    await clock.advance(M)
    await $.session.state({ status: 'busy' })
  })
  expect(fixedMs()).toBe(175)
})

// The boards the plugin writes, the last one last
function boardsOf(on: On) {
  const boards: {
    reviewers: { name: string; task?: string; lastSeverities?: Record<string, number> }[]
    developer?: { state: string; since?: number }
    error?: { text: string }
  }[] = []
  on('state.set', async ($, e, next) => {
    const set = e as unknown as { value?: { value?: unknown } }
    if (JSON.stringify(e).includes('"board"')) boards.push(set.value?.value as (typeof boards)[number])
    return next(e)
  })
  return boards
}

test('a failed look at the settings file keeps the review, its stats file and its keys', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, failing } = filesOf(on, () => REVIEW)
  const deleted: string[] = []
  on('store.delete', ($, e, next) => (deleted.push(JSON.stringify(e)), next(e)))
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  failing.add(SETTINGS)
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  expect(files.has(STATS)).toBe(true)
  expect(deleted).toEqual([])
})

test('a failed look at a settings file that does not parse keeps the review that the store names', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, failing, unreadable } = filesOf(on, () => '')
  put(SETTINGS, '{')
  put(REVIEW, '# Review\n')
  failing.add(SETTINGS)
  unreadable.add(SETTINGS)
  on('store.get', ($, e, next) => (e.key === 'review:s' ? { value: REVIEW } : next(e)))
  const recalled: unknown[] = []
  on('state.set', async ($, e, next) => {
    const set = e as unknown as { value?: { value?: unknown } }
    if (JSON.stringify(e).includes('"review"')) recalled.push(set.value?.value)
    return next(e)
  })
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  expect(recalled).toContain(REVIEW)
})

test("a failed look after a review ended does not bring back the ended review's rows", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, failing } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers.map(one => one.name)).toEqual(['rw-a'])
  // The review ends, and a later review of the same file starts with a look that fails
  files.delete(SETTINGS)
  await clock.advance(M)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-b', agent: 'b1' }] }))
  failing.add(SETTINGS)
  const written = boards.length
  await clock.advance(M)
  expect(boards.slice(written).flatMap(board => board.reviewers.map(one => one.name))).not.toContain('rw-a')
})

test("a review is this session's only while its settings file gives this session's ID as devSession", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  put(SETTINGS, JSON.stringify({ devSession: 'other', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  expect(boards.flatMap(board => board.reviewers.map(one => one.name))).toEqual([])
  // The conversation goes on under this session's ID, which DEV writes in place of the other
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers.map(one => one.name)).toEqual(['rw-a'])
})

test("DEV's row listens from the turn end the stats file keeps, when no turn ended in this process", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {}, turnEndAt: 530 * M }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  expect(boards.at(-1)?.developer).toMatchObject({ state: 'listening', since: 530 * M })
})

test("DEV's row turns to listening once the main loop waits on the user within a turn, not at the next poll", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {}, firstResultAt: 500 * M }))
  on('turn.start', () => ({ turnId: 't' }))
  on('session.state', ($, e) => ({ status: e.status }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  await clock.advance(M)
  expect(boards.at(-1)?.developer?.state).toBe('fixing')
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.settle()
  expect(boards.at(-1)?.developer?.state).toBe('listening')
})

test("a reviewer's row counts its unrated findings under the severities the review file gives them", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put, unreadable } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  const commit = 'a'.repeat(40)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n\n### A1. A finding\n- Severity: major\n- Status: open\n')
  const all: Stats = { reviewers: {} }
  noteSentIn(all, 'rw-a', undefined, `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`, 500 * M, false, undefined)
  put(STATS, JSON.stringify(all))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.complete({
    answer: `Result for snapshot ${commit}.\n\n## A1. A finding (docs)`,
    durationMs: M, isAborted: false, turnId: 't1', reason: 'answer', agentId: 'a1',
  })
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.lastSeverities).toEqual({ major: 1 })
  // While the review file, written since, does not read, the severities it gave stay
  put(REVIEW, '# Review\n\n### A1. A finding\n- Severity: major\n- Status: open\n')
  unreadable.add(REVIEW)
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]?.lastSeverities).toEqual({ major: 1 })
})

for (const [how, details] of [
  ['', ''],
  [', in a review file too large for one read', `- Details: ${'x'.repeat(4.5 * 1024 * 1024)}\n`],
] as const) {
  test(`a hand-back whose findings the review file asks the user about starts no fixing${how}`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { files, put } = filesOf(on, () => REVIEW)
    const commit = 'a'.repeat(40)
    put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
    put(REVIEW, `# Review\n\n### A1. A question\n- Status: question\n${details}`)
    const all: Stats = { reviewers: {} }
    noteSentIn(all, 'rw-a', undefined, `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`, 500 * M, false, undefined)
    put(STATS, JSON.stringify(all))
    on('turn.complete', () => ({ text: 'done' }))
    await $.turn.complete({
      answer: `Result for snapshot ${commit}.\n\n## A1. A question (docs, minor)`,
      durationMs: M, isAborted: false, turnId: 't1', reason: 'answer', agentId: 'a1',
    })
    await clock.settle()
    const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
    expect(stats.reviewers['rw-a'].rounds).toBe(1)
    expect(stats.firstResultAt).toBeUndefined()
  })
}

test('a hand-back whose findings the review file asked the user about starts no fixing while the file does not read', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, unreadable } = filesOf(on, () => REVIEW)
  const commit = 'a'.repeat(40)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n\n### A1. A question\n- Status: question\n')
  const all: Stats = { reviewers: {} }
  noteSentIn(all, 'rw-a', undefined, `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`, 500 * M, false, undefined)
  put(STATS, JSON.stringify(all))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  // A poll reads the review file, which then does not read at the hand-back
  await clock.advance(M)
  unreadable.add(REVIEW)
  await $.turn.complete({
    answer: `Result for snapshot ${commit}.\n\n## A1. A question (docs, minor)`,
    durationMs: M, isAborted: false, turnId: 't1', reason: 'answer', agentId: 'a1',
  })
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.reviewers['rw-a'].rounds).toBe(1)
  expect(stats.firstResultAt).toBeUndefined()
})

// A hand-back once the review file went missing or empty, or its settings file named no reviewer,
// takes none of the questions it gave before: right after a poll read it,
// or once a poll found it so, at its look or at its read, and it came back, not reading
for (const [how, since] of [
  ['gone', 'went missing right after a poll read it'],
  ['look', "went missing at a poll's look"],
  ['read', "went missing at a poll's read"],
  ['empty', 'went empty right after a poll read it'],
  ['empty read', "went empty at a poll's read"],
  ['settings', 'lost its reviewers in its settings file'],
] as const) {
  test(`a hand-back after the review file ${since} takes none of its questions`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const review = '# Review\n\n### A1. A question\n- Status: question\n'
    // One that a read found gone comes back at the look after the one that told the read so
    let looksGone = 0
    const { files, put, unreadable, vanishing } = filesOf(on, () => REVIEW, path => {
      if (how !== 'read' || path !== REVIEW || files.has(path) || ++looksGone < 2) return
      put(REVIEW, review.replace('question', 'open'))
      unreadable.add(REVIEW)
    })
    const commit = 'a'.repeat(40)
    const settings = JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] })
    put(SETTINGS, settings)
    put(REVIEW, review)
    const all: Stats = { reviewers: {} }
    const task = `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`
    noteSentIn(all, 'rw-a', undefined, task, 500 * M, false, undefined)
    put(STATS, JSON.stringify(all))
    on('turn.complete', () => ({ text: 'done' }))
    started(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await clock.advance(M)
    if (how === 'read') {
      put(REVIEW, review)
      vanishing.add(REVIEW)
    } else if (how === 'empty' || how === 'empty read') put(REVIEW, '')
    else if (how === 'settings') put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [] }))
    else files.delete(REVIEW)
    if (how !== 'gone' && how !== 'empty') await clock.advance(M)
    if (how === 'settings') put(SETTINGS, settings)
    if (how === 'look' || how === 'empty read' || how === 'settings') {
      put(REVIEW, review.replace('question', 'open'))
      unreadable.add(REVIEW)
    }
    await $.turn.complete({
      answer: `Result for snapshot ${commit}.\n\n## A1. A question (docs, minor)`,
      durationMs: M, isAborted: false, turnId: 't1', reason: 'answer', agentId: 'a1',
    })
    await clock.settle()
    expect(JSON.parse(files.get(STATS)?.text ?? '{}').firstResultAt).toBeDefined()
  })
}

test('a hand-back whose findings the review file asked the user about starts no fixing while the file does not read since a reload', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, unreadable, kept } = filesOf(on, () => REVIEW)
  // The questions of the review file's last read that worked, which a reload of the plugin keeps
  kept.questionsRead = { path: REVIEW, ids: ['A1'] }
  const commit = 'a'.repeat(40)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n\n### A1. A question\n- Status: question\n')
  unreadable.add(REVIEW)
  const all: Stats = { reviewers: {} }
  noteSentIn(all, 'rw-a', undefined, `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`, 500 * M, false, undefined)
  put(STATS, JSON.stringify(all))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  await $.turn.complete({
    answer: `Result for snapshot ${commit}.\n\n## A1. A question (docs, minor)`,
    durationMs: M, isAborted: false, turnId: 't1', reason: 'answer', agentId: 'a1',
  })
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.reviewers['rw-a'].rounds).toBe(1)
  expect(stats.firstResultAt).toBeUndefined()
})

test("a hand-back for a review whose file does not read takes no questions from another review's file", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  let named = REVIEW
  const { files, put, unreadable } = filesOf(on, () => named)
  const other = { review: '/repo/.claude/reviews/y.review', stats: '/repo/.claude/reviews/y.stats.json' }
  const commit = 'a'.repeat(40)
  const settings = JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] })
  put(SETTINGS, settings)
  put('/repo/.claude/reviews/y.settings.json', settings)
  // x's file asks the user about A1, which y's file gives as open
  put(REVIEW, '# Review\n\n### A1. A question\n- Status: question\n')
  put(other.review, '# Review\n\n### A1. A finding\n- Status: open\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  const all: Stats = { reviewers: {} }
  noteSentIn(all, 'rw-a', undefined, `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}`, 500 * M, false, undefined)
  put(other.stats, JSON.stringify(all))
  on('turn.complete', () => ({ text: 'done' }))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  // A poll reads x's file, and y's does not read at the hand-back for y
  await clock.advance(M)
  named = other.review
  unreadable.add(other.review)
  await $.turn.complete({
    answer: `Result for snapshot ${commit}.\n\n## A1. A finding (docs, minor)`,
    durationMs: M, isAborted: false, turnId: 't1', reason: 'answer', agentId: 'a1',
  })
  await clock.settle()
  expect(JSON.parse(files.get(other.stats)?.text ?? '{}').firstResultAt).toBeDefined()
})

test('a stats file that stays unreadable is reported in the pane and not written over', async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put, reads } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, '{ "reviewers": {}, }')
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(2 * M)
  expect(boards.at(-1)?.error?.text).toBe(`${STATS} does not parse`)
  expect(files.get(STATS)?.text).toBe('{ "reviewers": {}, }')
  // Meanwhile the stats read before stand, so the polls read no review file for new ones
  const readsBefore = reads.filter(path => path === REVIEW).length
  await clock.advance(2 * M)
  expect(reads.filter(path => path === REVIEW).length).toBe(readsBefore)
  // Once fixed, it reads again and the error goes
  put(STATS, JSON.stringify({ reviewers: {} }))
  await clock.advance(M)
  expect(boards.at(-1)?.error).toBeUndefined()
})

// Launch rw-b as agent b1 with a line that gives it a live context,
// in its worktree as given, which no git checks here
async function launchWith($: Engine, on: On, line: string): Promise<void> {
  const commit = 'a'.repeat(40)
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'b1' }))
  await $.agent.spawn({
    tool_use_id: 'toolu_1',
    prompt:
      `This is a reviewer for the fixing session.\n\n${line}\n\n` +
      `Snapshot ${commit}: run /check-fixes on this report.\n/repo: ${commit}\nThe review file is ${REVIEW}.`,
    description: 'rw-b',
    subagentType: 'autoreview:reviewer',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    cwd: '/repo/.claude/worktrees/x-rw-b',
  })
}

// A review whose old reviewer rw-a, of agent a1, has a subagent of its own, five rounds
// and its last finding, A9
function adopting(put: (path: string, text: string) => void): void {
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({
    reviewers: {
      'rw-a': { tasks: [], rounds: 5, lastResultAt: 500 * M, lastRoundMs: M, totalMs: 9 * M, lastFinding: 9 },
    },
    agents: { a1: { input: 100, output: 20, cost: 1, parent: '' }, s1: { input: 10, output: 2, cost: 0.5, parent: 'a1' } },
  }))
}

for (const [how, id] of [
  ['bare', 'a1'],
  ['in backticks', '`a1`'],
]) {
  test(`a reviewer launched with an old agent's live context takes over its tree and its rounds, by its ID ${how}`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { files, put } = filesOf(on, () => REVIEW)
    adopting(put)
    started(on)
    await launchWith($, on, `The file /tmp/a.txt is your previous live context, from agent ${id}: read all of it.`)
    await clock.settle()
    const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
    expect(stats.agents.a1.parent).toBe('b1')
    expect(stats.reviewers['rw-a']).toBeUndefined()
    expect(stats.reviewers['rw-b']).toMatchObject({ rounds: 6, lastRoundMs: M, totalMs: 9 * M })
    // A's last finding goes with A's name, not to B's
    expect(stats.reviewers['rw-b'].lastFinding).toBeUndefined()
    // Its first round counts from what the old tree spent
    expect(stats.reviewers['rw-b'].tasks[0].start).toEqual({ input: 110, output: 22, cost: 1.5 })
  })
}

// The old reviewer's subagent, as the agent list gives it while it runs
const subagent: AgentInfo = {
  id: 's1', description: 'a search', type: 'Explore', status: 'running', kind: 'local_agent', taskStatus: 'running',
  label: 's1', startTime: 0, cwd: '/repo', tokenCount: 0, tokenSamples: [], hasRow: true,
}

for (const [how, agents] of [
  ['done', []],
  ['running', [subagent]],
] as const) {
  test(`an old agent's tree that a launch took over counts in the old reviewer's row until the settings file names the new one, with its subagent ${how}`, async ($, on) => {
    const clock = mock.clock(on, { now: 540 * M })
    const { put } = filesOf(on, () => REVIEW)
    type Row = { name: string; tokens?: object; subagents?: number }
    type Shown = { reviewers: Row[]; developer?: { tokens?: object; subagents?: number } }
    const boards = boardsOf(on) as unknown as Shown[]
    adopting(put)
    started(on, [...agents])
    await launchWith($, on, 'The file /tmp/a.txt is your previous live context, from agent a1: read all of it.')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await clock.advance(M)
    const rowOf = (name: string) => boards.at(-1)?.reviewers.find(one => one.name === name)
    const tokensOf = (name: string) => rowOf(name)?.tokens
    expect(tokensOf('rw-a')).toMatchObject({ input: 110, output: 22 })
    expect(boards.at(-1)?.developer?.tokens).toMatchObject({ input: 0, output: 0 })
    expect([rowOf('rw-a')?.subagents, boards.at(-1)?.developer?.subagents]).toEqual([agents.length, 0])
    // This session names the new reviewer in place of the old one
    put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-b', agent: 'b1' }] }))
    await clock.advance(M)
    expect(tokensOf('rw-b')).toMatchObject({ input: 110, output: 22 })
    expect(boards.at(-1)?.developer?.tokens).toMatchObject({ input: 0, output: 0 })
  })
}

test("a reviewer launched with a session's live context takes over nothing", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { files, put } = filesOf(on, () => REVIEW)
  adopting(put)
  started(on)
  await launchWith($, on, 'The file /tmp/a.txt is your previous live context, from session a1: read all of it.')
  await clock.settle()
  const stats = JSON.parse(files.get(STATS)?.text ?? '{}')
  expect(stats.agents.a1.parent).toBe('')
  expect(stats.reviewers['rw-a']).toMatchObject({ rounds: 5, lastFinding: 9 })
  expect(stats.reviewers['rw-b'].rounds).toBe(1)
  expect(stats.reviewers['rw-b'].tasks[0].start).toEqual({ input: 0, output: 0, cost: 0 })
})

test("a reviewer's row holding only a paused task shows that task's round as when it was paused", async ($, on) => {
  const clock = mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, () => REVIEW)
  const boards = boardsOf(on)
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)]
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }], paused: 'user' }))
  put(REVIEW, '# Review\n')
  // A 10m round, then one paused after 30m
  const all: Stats = { reviewers: {} }
  const sent = (text: string, at: number) => noteSentIn(all, 'rw-a', undefined, text, at, false, undefined)
  sent(`Snapshot ${a}: run /code-review on this report.\n/repo: ${a}`, 400 * M)
  noteResultIn(all, 'rw-a', undefined, `Result for snapshot ${a}.\n\nNothing left.`, 410 * M, false)
  sent(`Snapshot ${b}: run /check-fixes on this report.\n/repo: ${b}`, 500 * M)
  sent(`Pause the task at snapshot ${b}.\n\nStop working on it.`, 530 * M)
  put(STATS, JSON.stringify(all))
  started(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(M)
  expect(boards.at(-1)?.reviewers[0]).toMatchObject({
    status: 'idle',
    pausedAt: 530 * M,
    rounds: 2,
    roundMs: 30 * M,
    prevRoundMs: 10 * M,
    totalMs: 40 * M,
    lastResultAt: 410 * M,
  })
  expect(boards.at(-1)?.reviewers[0]?.task).toBeUndefined()
})

test('a message that asks a reviewer to go on or to stop its background runs nudges it', async ($, on) => {
  mock.clock(on, { now: 540 * M })
  const { put } = filesOf(on, () => REVIEW)
  put(SETTINGS, JSON.stringify({ devSession: 's', reviewers: [{ name: 'rw-a', agent: 'a1' }, { name: 'rw-b', agent: 'b1' }] }))
  put(REVIEW, '# Review\n')
  put(STATS, JSON.stringify({ reviewers: {} }))
  const nudges: Record<string, number>[] = []
  on('state.set', async ($, e, next) => {
    const set = e as unknown as { value?: { value?: Record<string, number> } }
    if (JSON.stringify(e).includes('"nudged"')) nudges.push(set.value?.value ?? {})
    return next(e)
  })
  started(on)
  on('tool.check', () => ({ decision: 'allow' as const }))
  on('tool.run', () => ({ result: '{"success":true}' }))
  const send = (to: string, message: string) =>
    $.tool.call({ tool: 'SendMessage', to, message, tool_use_id: `toolu_${to}` } as never)
  await send('rw-a', 'Go on.\nIts build waits on a lock. Go on with your task, and say in your report that you have.')
  await send('rw-b', 'Stop your background runs.\nA `@code-review` run still runs after your result.')
  expect(Object.keys(nudges.at(-1) ?? {}).sort()).toEqual(['rw-a', 'rw-b'])
})
