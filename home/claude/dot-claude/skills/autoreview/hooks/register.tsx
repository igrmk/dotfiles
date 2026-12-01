import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Board, Context, Developer, Reviewer, Snapshot, Tokens, Usage } from '../types'

const PANE = 'reviewers'
const TITLE = 'Autoreview Cockpit'
// The width the pane opens at, as a dock may be as narrow as 24 columns, which would wrap its rows:
// 2 columns past its longest row, 73 columns,
// a row of the snapshots table, whose branch is cut to fit, to 49 characters with a repo of 4,
// or a row of the sessions table, 73 columns at most, with its label column's header of 4
const COLUMNS = 75

// Change a tag when its value's fields change:
// it declines what an earlier version stored, which outlives a reload,
// and for the plan's usage, a reading another version wrote to a facts file.
const board = atom({ plugin: 'reviewers', key: 'board' } as const, { reviewers: [], snapshots: [] } as Board, {
  shape: 'board-39',
})
const closed = atom({ plugin: 'reviewers', key: 'closed' } as const, false, { shape: 'closed-1' })
const USAGE_SHAPE = 'usage-4'
const usage = atom({ plugin: 'reviewers', key: 'usage' } as const, { at: 0, windows: [] } as Usage, {
  shape: USAGE_SHAPE,
})
const review = atom({ plugin: 'reviewers', key: 'review' } as const, '', { shape: 'review-1' })
const unit = atom({ plugin: 'reviewers', key: 'unit' } as const, 'tokens' as 'tokens' | 'dollars', {
  shape: 'unit-1',
})
const quietTold = atom(
  { plugin: 'reviewers', key: 'quietTold' } as const,
  {} as Record<string, { activeAt: number; due: number }>,
  { shape: 'quiet-told-1' },
)
const nudged = atom({ plugin: 'reviewers', key: 'nudged' } as const, {} as Record<string, number>, {
  shape: 'nudged-1',
})

// The name the pane gives each usage window, in the pane's order
const WINDOWS: Record<string, string> = { five_hour: '5h', seven_day: 'week', spend_limit: 'spend' }

// A commit as git prints it, from an abbreviation to a full SHA-256 ID
const COMMIT = '[0-9a-f]{7,64}'
// The snapshots of a task, one per repository, as the autoreview skill lists them
const COMMITS = `${COMMIT}(?:, ${COMMIT})*`
// The opening of a task the autoreview skill hands a review session, with its snapshots
const opening = (commits: string) => `Snapshots? ${commits}: run /`
// The opening of a withdrawal of the tasks whose snapshots it names, one or several
const withdrawal = (commits: string) => `Withdraw snapshots? ${commits}\\.`
// A withdrawal by its opening line, as the autoreview skill sends one
const WITHDRAWAL = new RegExp(`(?:^|<cross-session-message[^>]*>\\s*)${withdrawal(`(${COMMITS})`)}`)
// A nudge by its opening line, as the autoreview skill sends one
const NUDGE = /^Go on\./
// The name of the session a message that reaches this one comes from
const FROM = /<cross-session-message [^>]*from-name="([^"]*)"/
// A task the fixing session sent, by its opening,
// which starts a message or a launch's or a resume's prompt:
// the snapshots and the skill it runs
const SENT = new RegExp(`^${opening(`(${COMMITS})`)}(code-review|check-fixes)`)
// A line of a task below its opening that names a repository's path and its snapshot,
// maybe as a list item, or as the last line of a command's quoted prompt
const PATH = new RegExp(`^(?:- )?(/[^\\n:]*): (${COMMIT})(?:'\\s*\\)?)?$`, 'gm')
// The first line a review session opens its result with, per the autoreview skill,
// "Result for snapshot <commit>.", as a session may word it a little otherwise:
// in either letter case, after marks such as `**`, the skill's name and a word,
// as "autoreview skill:", "autoreview: /check-fixes",
// or both names, as "autoreview and add-review: /check-fixes", as earlier rules had it,
// or "add-review check-fixes", by the skill's former name,
// with "of /check-fixes" after "result", and a repository's name or a backtick before a commit;
// a reply that only names a result and a snapshot further on is no result
const RESULT_LINE = new RegExp(
  `^\\W*(?:(?:autoreview|add-review)(?:\\s+and\\s+(?:autoreview|add-review))?(?::?\\s+[\\w/-]+)?:?(?:\\s+[\\w/-]+)?\\s+)?results?(?:\\s+of\\s+\\S+)?\\s+for\\s+snapshots?:?\\s+(?:[\\w-]+\\s+)?\`?${COMMIT}`,
  'i',
)
// A finding's heading in a result, such as `### A12.`, or `## A12.` per the format-findings skill
const RESULT_HEADING = /^#{2,3} ([A-Z]\d+)\. /gm
// The infix of a review session's name, `<session name>-rw-<letter>`, per the autoreview skill
const INFIX = '-rw-'
const NAME = new RegExp(`${INFIX}[a-z]$`)

// The review file's findings, by the letter of their numbers, which is their review session's
const HEADING = /^### ([A-Z])\d+\./gm

// A path to a review file or its state file, `<review>.review` or `<review>.state.json`,
// as a write, a message or a command names it: the review's path without the extension
const REVIEW_PATH = /(\/[^\s'"`]*\/\.claude\/reviews\/[^\s'"`/]+?)\.(?:review|state\.json)(?![\w-]|\.\w)/g
// A command that launches or resumes a review session in the background, with its name or ID,
// and the job it printed
const LAUNCH = /\bclaude --bg\b/
const LAUNCH_NAME = /(?:^|\s)-n '([^']+)'/
const RESUMED = /--resume '([0-9a-f-]{36})'/
const BACKGROUNDED = /backgrounded · ([0-9a-f]{8})/

// A row with a clock redraws every tick.
// Polls come every few seconds while a review session is busy, else rarely,
// and right after a command or a message that may start or wake one.
const TICK_MS = 1000
const POLL_MS = 3000
const IDLE_POLL_MS = 30000
// How long the fast polls go on after a launch or a message, before a new review session shows busy
const FAST_MS = 30000
// How long the list of sessions stays cached while no session's status file changes,
// and for less time while a row is busy or waiting
const AGENTS_MS = 300000
const LIVE_AGENTS_MS = 30000
// How long a gap between polls means the machine slept, whose time counts as no quiet time
const AWAKE_MS = 120000
// How long a review session, busy or idle with its task out,
// goes with nothing done by it or its subagents
// before this session gets a message, unless the review is paused,
// as it may be stuck, or only on a long command
const QUIET_MS = 600000
// How long after a notice that did not enter it goes again
const RETRY_MS = 60000
// How long a commit leaves the work past the snapshot its new changes count from,
// with no task out, before this session gets a message, as another session may have committed,
// which leaves time for this session's own change to go out
const BEHIND_MS = 300000
// Stat at most this many changed paths for the key of the tree,
// so that a tree with many untracked files costs no more than this,
// and past them build the tree again once a minute, since their edits change nothing the key holds
const MAX_STATS = 1000
const MAX_STATS_MS = 60000

// A session as `claude agents` lists it, with the state of its job, such as `blocked` or `failed`
type Agent = {
  id?: string
  sessionId?: string
  name?: string
  status?: string
  state?: string
  startedAt?: number
}
type Kind = NonNullable<Reviewer['task']>
// How the pane and the notices name a task
const TASKS: Record<Kind, string> = { reviewing: 'reviewing fully', verifying: 'verifying' }
// A task as sent: its snapshots, one per repository, when it was sent,
// and the path of each snapshot's worktree that it names, by the snapshot's commit
type Sent = { snapshots: string[]; at: number; pathOf: Record<string, string> }
// Tokens, input with cache writes and output, and their cost in US dollars
type Total = { input: number; output: number; cost: number }
const NONE: Total = { input: 0, output: 0, cost: 0 }
const NONE_MS: Total & { ms: number } = { ...NONE, ms: 0 }
// A task out: its snapshots, its kind, when it came,
// and the totals of the sessions it is for when its round started, once it has
type Task = { snapshots: string[]; kind: Kind; at: number; start?: Total }
// Whether a task names a commit among its snapshots, either of the two maybe abbreviated
function holds(task: Task, commit: string): boolean {
  return isSameCommit(task.snapshots, commit)
}

// Whether a list of commits holds a commit, either of the two maybe abbreviated
function isSameCommit(commits: string[], commit: string): boolean {
  return commits.some(one => one.startsWith(commit) || commit.startsWith(one))
}

// Return a model ID the way Anthropic writes it, such as `Opus 5.5` for `claude-opus-5-5`,
// and `Opus 4` for `claude-opus-4-20250514`, whose last part is a date.
function modelName(id: string): string {
  const parts = id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/)
  const name = !parts
    ? id.replace(/^claude-/, '')
    : parts[3] === undefined
      ? `${parts[1]} ${parts[2]}`
      : `${parts[1]} ${parts[2]}.${parts[3]}`
  return name.charAt(0).toUpperCase() + name.slice(1)
}

// Return ms in its highest whole unit, as `18s`, `12m`, `4h` or `5d`,
// so that it takes 4 columns up to `999d`.
function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  return days > 0 ? `${days}d` : hours > 0 ? `${hours}h` : minutes > 0 ? `${minutes}m` : `${seconds}s`
}

// Return ms in its two highest units, as `21m 04s`, `4h 19m` or `4d 03h`,
// or in seconds alone under a minute, as `18s`, so that it takes 7 columns up to `99d 23h`.
function elapsedInTwoUnits(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const two = (part: number) => String(part).padStart(2, '0')
  if (days > 0) return `${days}d ${two(hours % 24)}h`
  if (hours > 0) return `${hours}h ${two(minutes % 60)}m`
  return minutes > 0 ? `${minutes}m ${two(seconds % 60)}s` : `${seconds}s`
}

// Return a count of tokens in 4 columns at most:
// as it is under a thousand, as `987`,
// else in thousands or millions, to one decimal under ten, as `1.2k` or `3.4M`,
// and whole above, as `12k`.
function tokensText(count: number): string {
  for (const [unit, size] of [
    ['',  1],
    ['k', 1e3],
    ['M', 1e6],
    ['G', 1e9],
  ] as const) {
    const value = count / size
    if (unit === '' && count < 1000) return String(Math.round(count))
    if (unit === '') continue
    if (value < 9.95) return `${value.toFixed(1)}${unit}`
    if (value < 999.5 || unit === 'G') return `${Math.round(value)}${unit}`
  }
  return String(count)
}

// Return a cost in US dollars in 5 characters at most, as `$3.45`, `$45.6`, `$456` or `$1.2k`.
function costText(cost: number): string {
  if (cost < 9.995) return `$${cost.toFixed(2)}`
  if (cost < 99.95) return `$${cost.toFixed(1)}`
  if (cost < 999.5) return `$${Math.round(cost)}`
  return `$${tokensText(cost)}`
}

// Return how full a context window is, in whole percent when its window is known, as `34%`,
// else in tokens, as `143k`.
function contextText(context: Context | undefined): string {
  if (context === undefined) return ''
  return context.percent !== undefined ? `${context.percent}%` : tokensText(context.tokens)
}

// Return the next notice of a review session quiet for a given time, if one is due now,
// by what was told of its quiet stretch, which the time it last did anything marks:
// once it is quiet for QUIET_MS, then each time that time doubles
function quietNotice(
  told: { activeAt: number; due: number } | undefined,
  activeAt: number,
  quiet: number,
): { activeAt: number; due: number } | undefined {
  const due = told?.activeAt === activeAt ? told.due : QUIET_MS
  return quiet < due ? undefined : { activeAt, due: 2 * quiet }
}

// Return when this session first nudged a review session it has had no message from since,
// while it is busy, or idle with its task out, and the review runs,
// so that blocked, failed and paused show over a nudge
function nudgedAtOf(one: Reviewer | undefined, nudges: Record<string, number>, isPaused?: boolean) {
  const isWatched = one?.status === 'busy' || (one?.status === 'idle' && one.task !== undefined)
  return one === undefined || !isWatched || isPaused === true ? undefined : nudges[one.name]
}

// Return a time in milliseconds since the epoch as the local date and time,
// such as `2026-11-19 14:39`.
function dateTime(ms: number): string {
  const at = new Date(ms)
  const two = (part: number) => String(part).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

// Return a time as its time of day when it is today, such as `14:05`,
// else with its month and day, such as `11-19 03:03`.
function shortDateTime(ms: number, now: number): string {
  const full = dateTime(ms)
  return full.slice(0, 'yyyy-mm-dd'.length) === dateTime(now).slice(0, 'yyyy-mm-dd'.length)
    ? full.slice(-'00:00'.length)
    : full.slice('yyyy-'.length)
}

// Return a table's rows as lines, two spaces between its columns,
// each cell padded to its column's width, from the left in a column of numbers,
// and each column at least as wide as its widest value may be,
// so that a change of a cell, as of a state from idle to verifying, moves no column.
function linesOf(rows: string[][], columns: { isNumber?: boolean; width: number }[]): string[] {
  const width = (cell: string) => Array.from(cell).length
  const widths = columns.map((one, i) => Math.max(one.width, ...rows.map(row => width(row[i] ?? ''))))
  return rows.map(row =>
    row
      .map((cell, i) => {
        const pad = ' '.repeat((widths[i] ?? 0) - width(cell))
        return columns[i]?.isNumber ? pad + cell : cell + pad
      })
      .join('  ')
      .trimEnd(),
  )
}

// Turn the rate limits a response reported into a reading taken at `at`.
function readingOf(rateLimits: readonly SessionRateLimit[], at: number): Usage {
  return {
    at,
    windows: rateLimits.map(({ kind, percentUsed, resetsAt }) => ({
      kind,
      percentUsed,
      resetsAt: resetsAt === undefined ? undefined : Date.parse(resetsAt),
    })),
  }
}

// Take the newest reading of the plan's usage among this session and the sessions given,
// each kept in its facts file from its own responses,
// so that the pane stays current while the review sessions work and this session waits.
// The review sessions run on this session's login, as it starts them.
async function takeUsage($: EngineInterface, ids: string[] = []): Promise<void> {
  const all = await Promise.all([await $.session.id(), ...ids].map(id => factsNow($, id)))
  const last = await read($, usage)
  const newest = all.reduce((best, facts) => (facts?.usage && facts.usage.at > best.at ? facts.usage : best), last)
  if (newest !== last) await update($, usage, () => newest)
}

// The folder where every session keeps a facts file of its own, `<session ID>.json`,
// which the Cockpit of the session it reviews for reads,
// and how long one is kept after its last write
const FACTS = '.claude/reviewers/sessions'
const FACTS_KEPT_MS = 30 * 24 * 3600000
// How long a change waits before the facts file is written, as a turn's steps come close together
const FACTS_WRITE_MS = 2000

// What a session tells of itself in its facts file
type SessionFacts = {
  // The model and the effort its main loop last ran with
  model?: string
  effort?: string
  // The input tokens its main loop's last response was answered over, cache reads included
  context?: number
  // Its tokens since the file started, its own responses' and its subagents',
  // input with cache writes and output, and their cost in US dollars,
  // each response's cost as the rise it made in the session's cost
  totals: Total
  // What the session cost that the file did not count, as its history before the file:
  // as much as its whole cost, which Claude Code totals from its first launch,
  // passed the file's count at a load, kept apart so that rounds, which count the rises alone,
  // never take it in, while the tables' totals add it
  costBefore?: number
  // When it or a subagent of its last made a request, got a response, or started or ended a tool
  activeAt?: number
  // When it sent its last result
  resultAt?: number
  // When the message or the user's text that started its talk came, past its last result:
  // one that starts a turn, or comes while no talk is under way, starts a talk,
  // and one queued into a talk goes on with it
  talkingSince?: number
  // When a notice or hand-back of its own background run last had it finish its last task anew,
  // past its last result: one that starts a turn, or one queued into a talk, which it ends,
  // while one queued while it finishes its last task goes on with that
  wokeSince?: number
  // How long the turns of its main loop took, all told, in milliseconds
  turnsMs: number
  // How many subagents of its run now
  subagents: number
  // Its newest reading of the plan's usage, from a response that reported the plan's windows,
  // which a session on an API key never gets
  usage?: Usage
}

// Return the facts a facts file holds, or undefined when it holds none,
// with its usage reading only when it carries the usage's tag,
// so that a reading another version of the plugin wrote counts as none.
function factsIn(text: string): SessionFacts | undefined {
  try {
    const parsed = JSON.parse(text) as SessionFacts & { usage?: { shape?: unknown } }
    if (typeof parsed?.totals?.cost !== 'number' || typeof parsed.turnsMs !== 'number') return undefined
    const { shape, ...usage } = parsed.usage ?? {}
    return { ...parsed, usage: shape === USAGE_SHAPE ? (usage as Usage) : undefined }
  } catch {
    return undefined
  }
}

// What a review's state file, `<review>.state.json`, tells, as the fixing session writes it,
// per the autoreview skill: the fixing session's IDs, the review sessions as their Attach lines
// give them, whether the review is paused and how, the shares of the plan's usage
// at which it pauses, and the snapshots of a change with nothing new to review
type StateFile = {
  sessions?: string[]
  reviewers?: { name?: string; session?: string; started?: string; effort?: string; model?: string }[]
  paused?: 'user' | 'five-hour'
  limits?: { week?: number; fiveHour?: number }
  nothingNewAt?: string[]
}

// Return what a state file holds, or undefined when it holds nothing of the kind,
// keeping only the fields of the types the skill gives them,
// as the fixing session writes the file by hand.
function stateIn(text: string): StateFile | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const { sessions, reviewers, paused, limits, nothingNewAt } = parsed as Record<string, unknown>
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : undefined
  const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const share = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const shares = typeof limits === 'object' && limits !== null ? (limits as Record<string, unknown>) : {}
  return {
    sessions: strings(sessions),
    reviewers: Array.isArray(reviewers)
      ? reviewers.flatMap(one => {
          if (typeof one !== 'object' || one === null) return []
          const { name, session, started, effort, model } = one as Record<string, unknown>
          if (typeof name !== 'string') return []
          return [
            {
              name,
              session: stringOf(session),
              started: stringOf(started),
              effort: stringOf(effort),
              model: stringOf(model),
            },
          ]
        })
      : undefined,
    paused: paused === 'user' || paused === 'five-hour' ? paused : undefined,
    limits: { week: share(shares.week), fiveHour: share(shares.fiveHour) },
    nothingNewAt: strings(nothingNewAt),
  }
}

// What the plugin keeps of a review in its rounds file, `<review>.rounds.json`,
// from the tasks, withdrawals and results that pass through the fixing session:
// for each review session, by name, the sessions it ran as, each with when it began,
// its tasks out, when its last task ended, how many rounds it was given,
// when it got its first task, when its last round ended and how long it took,
// how long all its rounds took, how many new findings its last result gave,
// when a withdrawal took the last of its tasks out, and what its last round spent;
// the newest task sent, the highest number each letter's findings had in the results,
// and this session's totals when the review's first task went out
type Rounds = {
  reviewers: Record<
    string,
    {
      sessions: { id: string; since: number }[]
      pending: Task[]
      freedAt: number
      rounds: number
      startedAt?: number
      lastRoundAt?: number
      lastRoundMs?: number
      totalMs?: number
      lastFound?: number
      // How many findings its last result gave, new or not, as one left partly fixed or disputed
      lastLeft?: number
      withdrawnAt?: number
      lastRoundTotal?: Total
    }
  >
  lastTask?: Sent
  highest: Record<string, number>
  devStart?: Total & { ms: number }
  // The sessions devStart was taken over, the only ones whose totals tell a drop below it
  devIds?: string[]
  // This session's rounds: the reports it sent, one per round,
  // as a /check-fixes task by message or a resume at a new snapshot,
  // or again at the round's snapshot to a session that gave a result in the round,
  // less those withdrawn,
  // the snapshots of the round under way, and when it began, as its first task went out,
  // when the round's first result came, and how long its last fixing took,
  // from the first result of a round that found something to the next report or a pause
  reports?: number
  roundSnapshots?: string[]
  roundAt?: number
  // Whether the round under way is a report, which its withdrawal takes back once,
  // and whether a result of the round gave a finding, new or not, which makes its span fixing
  roundIsReport?: boolean
  roundFound?: boolean
  firstResultAt?: number
  lastFixMs?: number
}

// The rounds of this session's review, as its rounds file holds them, once read,
// and the review file's path
let rounds: Rounds | undefined
let roundsPath = ''
// The rounds file's stamp as the plugin last read or wrote it
let roundsStamp = ''
// How many writes of the rounds file are under way,
// while which the file may hold a write whose stamp is not noted yet
let roundsWriting = 0

// Return the rounds of the review at a path, read from its rounds file the first time.
async function roundsOf($: EngineInterface, path: string): Promise<Rounds> {
  const file = path.replace(/\.review$/, '.rounds.json')
  const stamp = await stampOf($, file)
  // Read the file again only on another hand's change, never during a write of the plugin's own,
  // as a hook that holds the cached rounds across an await would write over what it read.
  if (rounds !== undefined && roundsPath === path && (roundsWriting > 0 || stamp === roundsStamp)) return rounds
  let kept: Rounds | undefined
  try {
    const parsed = JSON.parse(await $.fs.read(file)) as Rounds
    if (typeof parsed?.reviewers === 'object' && parsed.reviewers !== null) kept = parsed
  } catch {
    // No round has passed through this session yet.
  }
  roundsPath = path
  roundsStamp = stamp
  rounds = kept ?? { reviewers: {}, highest: {} }
  return rounds
}

// A file's size and time of change, or empty when it is gone,
// so that a change of the rounds file by another hand, as a backfill, is read again
async function stampOf($: EngineInterface, path: string): Promise<string> {
  const stats = await $.fs.stat(path).catch(() => undefined)
  return stats === undefined ? '' : `${stats.size}:${stats.mtimeMs}`
}

// Write the rounds file of this session's review, through a file of its own renamed over it.
async function writeRounds($: EngineInterface): Promise<void> {
  if (rounds === undefined || roundsPath === '') return
  const path = roundsPath.replace(/\.review$/, '.rounds.json')
  roundsWriting += 1
  try {
    await $.fs.write(`${path}.new`, JSON.stringify(rounds))
    await $.process.run(['mv', `${path}.new`, path])
    roundsStamp = await stampOf($, path)
  } catch (error) {
    $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' })
  } finally {
    roundsWriting -= 1
  }
}

// Return a review session's rounds, kept from now on.
function reviewerIn(all: Rounds, name: string): Rounds['reviewers'][string] {
  all.reviewers[name] ??= { sessions: [], pending: [], freedAt: 0, rounds: 0 }
  return all.reviewers[name]
}

// Return the sum of two counts of tokens, the second maybe missing.
function plus(tokens: Tokens, more: Tokens | undefined): Tokens {
  return more === undefined
    ? tokens
    : {
        input: tokens.input + more.input,
        output: tokens.output + more.output,
        cost: (tokens.cost ?? 0) + (more.cost ?? 0),
      }
}

// Return the sum of totals.
function sumOf(totals: Total[]): Total {
  return totals.reduce(
    (sum, one) => ({ input: sum.input + one.input, output: sum.output + one.output, cost: sum.cost + one.cost }),
    NONE,
  )
}

// Return the whole cost of the sessions one review session or this conversation ran as,
// the oldest first: the first one's cost before its file, and every one's rises,
// as a copy's cost before starts at its original's last saved cost, which may lag its spend
function wholeCostOf(all: SessionFacts[]): number {
  return (all[0]?.costBefore ?? 0) + sumOf(all.map(facts => facts.totals)).cost
}

// Whether a total is below its start, as after facts files started anew
function isBelow(now: Total, start: Total): boolean {
  return now.input < start.input || now.output < start.output || now.cost < start.cost
}

// Return what was spent from one total to another, each field at least 0,
// as a facts file gone drops a total below its start;
// the poll moves a start to 0 only on a reset, as after facts files started anew,
// so that the growth after it counts from 0.
function since(now: Total, start: Total): Total {
  return {
    input: Math.max(0, now.input - start.input),
    output: Math.max(0, now.output - start.output),
    cost: Math.max(0, now.cost - start.cost),
  }
}

// Return the sessions a review session ran as, the oldest first:
// those its launches and resumes started, in the order they started,
// after its state file's entry's, as its Attach line names it, when they lack that one,
// as for a session launched before rounds files were kept.
function chainIn(all: Rounds, state: StateFile | undefined, name: string): string[] {
  const listed = state?.reviewers?.find(one => one.name === name)?.session
  const started = (all.reviewers[name]?.sessions ?? []).map(session => session.id)
  return listed === undefined || started.includes(listed) ? started : [listed, ...started]
}

// Return the facts a session's facts file holds now, this session's from memory.
async function factsNow($: EngineInterface, id: string): Promise<SessionFacts | undefined> {
  if (id === (await $.session.id())) return ownFacts($)
  const home = (await $.env.get('HOME')) ?? ''
  return factsIn(await $.fs.read(`${home}/${FACTS}/${id}.json`).catch(() => ''))
}

// Return the totals of sessions, with how long their turns took, as their facts files give them.
async function totalsOf($: EngineInterface, ids: string[]): Promise<Total & { ms: number }> {
  const all = (await Promise.all(ids.map(id => factsNow($, id)))).filter(
    (facts): facts is SessionFacts => facts !== undefined,
  )
  return { ...sumOf(all.map(facts => facts.totals)), ms: all.reduce((ms, facts) => ms + facts.turnsMs, 0) }
}

// The tasks, withdrawals, launches and results the hooks saw while this session's review
// was not known yet, as under a new session ID, kept to note once it is
const held: {
  kind: 'sent' | 'result' | 'launched'
  name: string
  text: string
  at: number
  isNew?: boolean
  // This session's totals when a task was sent, from which the DEV row counts
  dev?: Total & { ms: number }
  // Whether a launch or a resume carried the task, rather than a message
  isLaunch?: boolean
}[] = []

// Return this session's review and its state, or hold what the hooks saw while it is not known.
async function reviewNow(
  $: EngineInterface,
  seen: (typeof held)[number],
): Promise<{ path: string; state?: StateFile } | undefined> {
  const path = await read($, review)
  if (path === '') {
    held.push(seen.kind === 'sent' ? { ...seen, dev: await totalsOf($, [await $.session.id()]) } : seen)
    return undefined
  }
  return { path, state: stateIn(await $.fs.read(path.replace(/\.review$/, '.state.json')).catch(() => '')) }
}

// Remember this session's review once a write, a message or a command of its own names
// a review file or its state file whose state file lists this session's ID and review sessions,
// unless the one in use still does.
async function learnReview($: EngineInterface, text: string): Promise<void> {
  for (const [, base = ''] of text.matchAll(REVIEW_PATH)) {
    const path = `${base}.review`
    const current = await read($, review)
    if (path === current) return
    const id = await $.session.id()
    // Keep the review in use while it is one, as while a merge edits the other files.
    if (current !== '') {
      const kept = stateIn(await $.fs.read(current.replace(/\.review$/, '.state.json')).catch(() => ''))
      if (kept?.sessions?.includes(id) && kept.reviewers?.length) return
    }
    const state = stateIn(await $.fs.read(`${base}.state.json`).catch(() => ''))
    if (!state?.sessions?.includes(id) || !state.reviewers?.length) continue
    await update($, review, () => path)
    await $.store.set(`review:${id}`, path).catch(() => undefined)
    // The state file's other sessions have ended,
    // so their totals now are those when the task was held.
    const others = (state.sessions ?? []).filter(one => one !== id)
    const before = others.length > 0 ? await totalsOf($, others) : undefined
    for (const seen of held.splice(0)) {
      const dev = seen.dev && before ? { ...sumOf([seen.dev, before]), ms: seen.dev.ms + before.ms } : seen.dev
      if (seen.kind === 'sent') await noteSent($, seen.name, seen.text, seen.at, seen.isNew, dev, seen.isLaunch)
      else if (seen.kind === 'result') await noteResult($, seen.name, seen.text, seen.at)
      else await noteLaunched($, seen.name, seen.text, seen.at)
    }
    return
  }
}

// Recall this session's review after a restart, from the store, which keeps it by session ID,
// while its state file still lists this session's ID and review sessions.
// Else find it in the review folder of the session's repository,
// by a state file that lists this session's ID and review sessions,
// as when the plugin first loads while the review is under way and has seen no write of it.
async function recallReview($: EngineInterface): Promise<void> {
  if ((await read($, review)) !== '') return
  const stored = await $.store.get(`review:${await $.session.id()}`).catch(() => undefined)
  if (typeof stored === 'string' && stored !== '') await learnReview($, stored)
  const root = (await $.session.repo())?.root
  if ((await read($, review)) !== '' || root === undefined) return
  const folder = `${root}/.claude/reviews`
  let entries
  try {
    entries = await $.fs.list(folder)
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.state.json')) continue
    await learnReview($, `${folder}/${entry.name}`)
    if ((await read($, review)) !== '') return
  }
}

// Note a task or a withdrawal this session sends a review session, by message or command.
// A task that a launch of a new session carries starts at no totals,
// as the session has spent nothing,
// though a task held until the state file names the session
// is noted after the session may have worked on it.
async function noteSent(
  $: EngineInterface,
  name: string,
  text: string,
  at: number,
  isNew = false,
  dev?: Total & { ms: number },
  isLaunch = false,
): Promise<void> {
  // Only a task or a withdrawal, as a session that never knows a review holds what it notes
  if (!SENT.test(text) && !WITHDRAWAL.test(text)) return
  const known = await reviewNow($, { kind: 'sent', name, text, at, isNew, isLaunch })
  if (known === undefined) return
  const all = await roundsOf($, known.path)
  const one = reviewerIn(all, name)
  const totals = async () => totalsOf($, chainIn(all, known.state, name))
  const [, withdrawnList] = text.match(WITHDRAWAL) ?? []
  if (withdrawnList !== undefined) {
    const withdrawn = withdrawnList.split(/, /)
    const isWithdrawn = (task: Task) => task.snapshots.every(snapshot => isSameCommit(withdrawn, snapshot))
    const kept = one.pending.filter(task => !isWithdrawn(task))
    // The task under way ends with its withdrawal, and the next one starts then, as on a result.
    if (one.pending[0] !== undefined && isWithdrawn(one.pending[0])) {
      one.freedAt = at
      if (kept[0] !== undefined) kept[0].start = await totals()
    }
    if (kept.length === 0 && one.pending.length > 0) one.withdrawnAt = at
    one.rounds -= one.pending.length - kept.length
    one.pending = kept
    // A withdrawn report leaves this session's count,
    // as a withdrawn task leaves a review session's,
    // once, though the withdrawal goes to every review session
    const round = all.roundSnapshots ?? []
    if (all.roundIsReport === true && round.length > 0 && round.every(commit => isSameCommit(withdrawn, commit))) {
      all.reports = Math.max(0, (all.reports ?? 0) - 1)
      all.roundIsReport = false
      // so that the task sent again on a resume, at the same snapshot when nothing changed,
      // starts the round anew
      delete all.roundSnapshots
    }
    await writeRounds($)
    return
  }
  const [, listed, skill] = text.match(SENT) ?? []
  if (listed === undefined) return
  const snapshots = listed.split(/, /)
  const pathOf: Record<string, string> = {}
  for (const [, dir = '', commit = ''] of text.matchAll(PATH)) pathOf[commit] = dir
  const kind: Kind = skill === 'code-review' ? 'reviewing' : 'verifying'
  const isSame = (task: Task) =>
    task.kind === kind && task.snapshots.length === snapshots.length && snapshots.every(commit => holds(task, commit))
  // A task sent by message or a resume at a snapshot other than the round's
  // starts a round of this session's,
  // and one that runs /check-fixes is a report, which ends its fixing since the first result,
  // as is one at the round's snapshot to a session that gave a result in the round
  // and holds no such task,
  // as a report that only declines goes at an unchanged snapshot;
  // one a new session's launch carries, as its first, starts none
  const last = all.roundSnapshots ?? []
  const isNewSnapshot = last.length !== snapshots.length || snapshots.some(commit => !isSameCommit(last, commit))
  const isReportAgain =
    skill === 'check-fixes' && (one.lastRoundAt ?? -1) >= (all.roundAt ?? 0) && !one.pending.some(isSame)
  if ((isNewSnapshot || isReportAgain) && !isLaunch) {
    all.roundSnapshots = snapshots
    // A round that found nothing had nothing to fix, so its span keeps the last fixing's time.
    if (all.roundFound === true && all.firstResultAt !== undefined) all.lastFixMs = at - all.firstResultAt
    if (skill === 'check-fixes') all.reports = (all.reports ?? 0) + 1
    all.roundIsReport = skill === 'check-fixes'
    all.roundAt = at
    delete all.firstResultAt
    delete all.roundFound
  }
  all.lastTask = { snapshots, at, pathOf }
  if (!one.pending.some(isSame)) {
    one.startedAt ??= at
    one.withdrawnAt = undefined
    const start = isNew ? NONE : await totals()
    one.pending.push({ snapshots, kind, at, ...(one.pending.length === 0 && { start }) })
    one.rounds += 1
  }
  // This session's totals when the review's first task went out, from which its row counts
  if (all.devStart === undefined) {
    all.devIds = known.state?.sessions ?? [await $.session.id()]
    all.devStart = dev ?? (await totalsOf($, all.devIds))
  }
  await writeRounds($)
}

// Where a review session's quiet watch counts from: the start of its oldest task out,
// as `describe` times it, or undefined with none out or no review known.
async function floorOf($: EngineInterface, name: string): Promise<number | undefined> {
  const path = await read($, review)
  if (path === '') return undefined
  const one = (await roundsOf($, path)).reviewers[name]
  const oldest = one?.pending[0]
  return oldest === undefined ? undefined : Math.max(oldest.at, one?.freedAt ?? 0)
}

// Start a review session's quiet watch anew once a send has moved where it counts from,
// as a task to one with none out or the withdrawal of the task under way does,
// but not a task queued behind another or one sent again, as by a resume,
// so that its next notice comes QUIET_MS after that, not at a due doubled before it.
async function unquiet($: EngineInterface, name: string, before: number | undefined): Promise<void> {
  if ((await read($, quietTold))[name] === undefined || (await floorOf($, name)) === before) return
  await update($, quietTold, all => Object.fromEntries(Object.entries(all).filter(([one]) => one !== name)))
}

// End a review session's nudging, if any.
async function unnudge($: EngineInterface, name: string): Promise<void> {
  if ((await read($, nudged))[name] === undefined) return
  await update($, nudged, all => Object.fromEntries(Object.entries(all).filter(([one]) => one !== name)))
}

// Note a review session's result as it reaches this session:
// it ends the oldest task out whose snapshots its first line names, with those before it,
// and gives as new findings those of its own letter whose numbers pass the highest
// that earlier results gave, which every result raises, whether or not it ends a task.
async function noteResult($: EngineInterface, name: string, body: string, at: number): Promise<void> {
  const known = await reviewNow($, { kind: 'result', name, text: body, at })
  if (known === undefined) return
  const all = await roundsOf($, known.path)
  const one = reviewerIn(all, name)
  const first = body.split('\n')[0] ?? ''
  const named = (first.match(new RegExp(COMMIT, 'g')) ?? []).filter(commit =>
    one.pending.some(task => holds(task, commit)),
  )
  let i = one.pending.findIndex(task => named.length > 0 && named.every(commit => holds(task, commit)))
  if (i < 0) {
    const counts = one.pending.map(task => named.filter(commit => holds(task, commit)).length)
    const most = Math.max(0, ...counts)
    i = most > 0 ? counts.lastIndexOf(most) : -1
  }
  const own = NAME.test(name) ? name.slice(-1).toUpperCase() : undefined
  let found = 0
  const highest = { ...all.highest }
  for (const id of new Set([...body.matchAll(RESULT_HEADING)].map(([, id]) => id ?? ''))) {
    const letter = id.slice(0, 1)
    const number = Number(id.slice(1))
    if (letter === own && number > (all.highest[letter] ?? 0)) found += 1
    highest[letter] = Math.max(highest[letter] ?? 0, number)
  }
  all.highest = highest
  if (i < 0) {
    await writeRounds($)
    return
  }
  one.lastRoundAt = at
  // The round ran from when its clock started, as the pane shows it, to the result.
  one.lastRoundMs = at - Math.max(one.pending[0]?.at ?? at, one.freedAt)
  one.totalMs = (one.totalMs ?? 0) + one.lastRoundMs
  // What the round spent, and where the next one starts
  const totals = await totalsOf($, chainIn(all, known.state, name))
  const start = one.pending[0]?.start
  if (start !== undefined) one.lastRoundTotal = since(totals, start)
  else delete one.lastRoundTotal
  // Whether the task the result answers is of the round under way, not a late one of an earlier
  const answered = one.pending[i]
  const isRound = answered !== undefined && (all.roundSnapshots ?? []).every(commit => holds(answered, commit))
  one.pending.splice(0, i + 1)
  if (one.pending[0] !== undefined) one.pending[0].start = totals
  one.freedAt = at
  one.lastFound = found
  one.lastLeft = new Set([...body.matchAll(RESULT_HEADING)].map(([, id]) => id)).size
  // The round's first result, or a late one that gives a finding, which this session then fixes
  if (isRound || one.lastLeft > 0) all.firstResultAt ??= at
  if (one.lastLeft > 0) all.roundFound = true
  await writeRounds($)
}

// Note the session a launch or a resume of a review session started, from the job it printed,
// as `claude agents --json --all` gives that job's session ID.
async function noteLaunched($: EngineInterface, name: string, job: string, at: number): Promise<void> {
  const known = await reviewNow($, { kind: 'launched', name, text: job, at })
  if (known === undefined) return
  const path = known.path
  try {
    const ran = await $.process.run(['claude', 'agents', '--json', '--all'], { timeoutMs: 20000 })
    const agents = JSON.parse(ran.stdout) as Agent[]
    const id = agents.find(agent => agent.id?.startsWith(job))?.sessionId
    if (id === undefined) return
    const one = reviewerIn(await roundsOf($, path), name)
    if (one.sessions.some(session => session.id === id)) return
    one.sessions.push({ id, since: at })
    await writeRounds($)
  } catch (error) {
    $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' })
  }
}

// Return the name of the review session that ran as a session, as this session's review gives it:
// its rounds file, else its state file.
async function nameOf($: EngineInterface, id: string): Promise<string | undefined> {
  const path = await read($, review)
  if (path === '' || id === '') return undefined
  const all = await roundsOf($, path)
  const kept = Object.entries(all.reviewers).find(([, one]) => one.sessions.some(session => session.id === id))
  if (kept !== undefined) return kept[0]
  const state = stateIn(await $.fs.read(path.replace(/\.review$/, '.state.json')).catch(() => ''))
  return state?.reviewers?.find(one => one.session === id)?.name
}

// This session's facts, as its file holds them, once read,
// the session they are of, as an in-process resume changes it,
// the subagents that run now, by their IDs, whether its main loop runs a turn now,
// and the write of its facts file that waits
let facts: SessionFacts | undefined
let factsSession = ''
const running = new Set<string>()
let isInTurn = false
let factsTimer: Timer | undefined
// The session's cost after its last response in this process, from which the next one's rise counts
let lastCost = 0

// Return this session's facts, read from its file the first time, as after a reload.
async function ownFacts($: EngineInterface): Promise<SessionFacts> {
  const id = await $.session.id()
  if (facts !== undefined && factsSession === id) return facts
  const home = (await $.env.get('HOME')) ?? ''
  const kept = factsIn(await $.fs.read(`${home}/${FACTS}/${id}.json`).catch(() => ''))
  factsSession = id
  facts = kept ?? { totals: { input: 0, output: 0, cost: 0 }, turnsMs: 0, subagents: 0 }
  const usd = (await $.session.usage()).cost?.usd
  lastCost = usd ?? 0
  // What the session's whole cost passes the file's count by, as its history before the file
  if (usd !== undefined && usd > facts.totals.cost + (facts.costBefore ?? 0)) {
    facts.costBefore = usd - facts.totals.cost
  }
  running.clear()
  return facts
}

// Write this session's facts file, through a file of its own renamed over it,
// so that no session reads it half written.
async function writeFacts($: EngineInterface): Promise<void> {
  const own = await ownFacts($)
  own.subagents = running.size
  const home = (await $.env.get('HOME')) ?? ''
  const path = `${home}/${FACTS}/${factsSession}.json`
  try {
    await $.fs.write(`${path}.new`, JSON.stringify({ ...own, usage: own.usage && { shape: USAGE_SHAPE, ...own.usage } }))
    await $.process.run(['mv', `${path}.new`, path])
  } catch (error) {
    $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' })
  }
}

// Write this session's facts file soon, or at once.
function keepFacts($: EngineInterface, isNow = false): void {
  if (factsTimer !== undefined && !isNow) return
  factsTimer?.cancel()
  factsTimer = $.clock.after(isNow ? 0 : FACTS_WRITE_MS, () => {
    factsTimer = undefined
    void writeFacts($)
  })
}

// Note that this session or a subagent of its did something now, and return its facts.
async function noteActive($: EngineInterface, agentId?: string): Promise<SessionFacts> {
  const own = await ownFacts($)
  own.activeAt = await $.clock.now()
  if (agentId !== undefined) running.add(agentId)
  return own
}

export const register: Register = on => {
  // Keep this session's facts from its turns, its responses and its tools,
  // for the Cockpit of the session it reviews for.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    await noteActive($, e.agentId)
    if (e.agentId === undefined) isInTurn = true
    keepFacts($)
    return started
  })
  on('turn.step', async function* ($, e, next) {
    const response = yield* next(e)
    const own = await noteActive($, e.agentId)
    const usage = response?.usage
    if (usage) {
      own.totals.input += usage.input_tokens + usage.cache_creation_input_tokens
      own.totals.output += usage.output_tokens
      const cost = (await $.session.usage()).cost?.usd ?? lastCost
      own.totals.cost += Math.max(0, cost - lastCost)
      lastCost = cost
      if (e.agentId === undefined) {
        own.model = usage.model
        own.context = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens
        if (typeof e.effort === 'string') own.effort = e.effort
      }
    }
    keepFacts($)
    return response
  })
  on('turn.complete', async ($, e, next) => {
    // Before anything that may throw, so that the turn's end always shows
    if (e.agentId === undefined) isInTurn = false
    const ended = await next(e)
    const own = await noteActive($)
    if (e.agentId === undefined) own.turnsMs += e.durationMs
    else running.delete(e.agentId)
    keepFacts($, true)
    return ended
  })
  on('tool.call', async ($, e, next) => {
    await noteActive($, e.agentId)
    const ran = await next(e)
    const own = await noteActive($, e.agentId)
    // Its own result, sent to the session it reviews for, ends its talk and its finishing.
    if (e.agentId === undefined && e.tool === 'SendMessage' && RESULT_LINE.test(String(e.message ?? '').trim())) {
      own.resultAt = own.activeAt
    }
    keepFacts($)
    return ran
  })
  // A prompt has it talk or finish its last task: the user's text or a message has it talk,
  // and the notice or hand-back of its own background run has it finish,
  // each from when it began, so not across the idle time before:
  // a prompt that starts a turn, or one queued while the other state is on,
  // starts its own state anew, and one queued while its own state is on goes on with it.
  on('prompt.submit', async ($, e, next) => {
    const submitted = await next(e)
    const kind = e.origin.kind
    const isNotice =
      kind === 'task-notification' ||
      /^(?:Another Claude session sent a message:\n)?<(?:task-notification|agent-message)\b/.test(e.text)
    const isTalk = ['composer', 'bridge', 'sdk', 'peer', 'peer-send-message', 'channel'].includes(kind)
    if (!isNotice && !isTalk) return submitted
    const own = await ownFacts($)
    const at = await $.clock.now()
    const isQueued = e.turnId !== undefined && isInTurn
    const isTalking = own.talkingSince !== undefined && own.talkingSince > (own.resultAt ?? 0)
    if (isNotice) {
      own.talkingSince = undefined
      if (!isQueued || isTalking) own.wokeSince = at
    } else if (!isQueued || !isTalking) own.talkingSince = at
    keepFacts($)
    return submitted
  })
  // Ask for the review sessions now, once the session has started.
  let pollNow: () => Promise<void> = async () => {}
  // Forget the cached trees of the work, as on a snapshot run,
  // so that the next poll builds them again
  let forgetTrees: () => void = () => {}
  // Poll fast until then, in milliseconds since the epoch, after a launch or a message.
  let fastUntil = 0

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // When this handler started, as on a reload, to tell the records written before it
    const handlerStartedAt = await $.clock.now()

    // The command that shows the Autoreview Cockpit, `autoreview-cockpit`,
    // as the autoreview skill takes `autoreview`.
    // If the engine refuses the name, as it does a built-in's,
    // the session goes on without the command,
    // as a throw here would stop the start, and the poll with it.
    await $.command
      .register({
        name: 'autoreview-cockpit',
        description: 'Show the Autoreview Cockpit: the plan\'s usage, this session and its review sessions',
      })
      .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
    // The commands that show the Cockpit's tokens as input and output, or costs in their place
    await $.command
      .register({ name: 'autoreview-tokens', description: 'Show tokens in the Autoreview Cockpit as input and output' })
      .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
    await $.command
      .register({ name: 'autoreview-dollars', description: 'Show costs in the Autoreview Cockpit in place of tokens' })
      .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))

    // A pane keeps the width it was opened with until it is opened again, which sets it anew,
    // and a reload leaves it open, so open it again in place, as after a change to COLUMNS.
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
      await $.ui.open({ id: PANE, title: TITLE, columns: COLUMNS })
    }

    const home = (await $.env.get('HOME')) ?? ''
    // Drop the facts files no session wrote for FACTS_KEPT_MS.
    for (const entry of await $.fs.list(`${home}/${FACTS}`).catch(() => [])) {
      if (entry.kind === 'file' && handlerStartedAt - entry.mtimeMs > FACTS_KEPT_MS) {
        await $.process.run(['rm', '-f', `${home}/${FACTS}/${entry.name}`]).catch(() => undefined)
      }
    }
    // The autoreview skill's snapshot script, which builds the trees this pane compares,
    // the same one the fixing session runs:
    // the installed skill's for a development copy of the plugin,
    // as the session then follows the installed skill, and for a plugin with none beside it,
    // else the one beside the plugin
    const installed = `${home}/.claude/skills/autoreview/snapshot`
    const beside = `${$.plugin.root}/snapshot`
    const isDevelopmentCopy = $.plugin.root.startsWith(`${home}/.claude/dev-mods/`)
    const script =
      !isDevelopmentCopy &&
      (await $.fs.stat(beside).then(
        () => true,
        () => false,
      ))
        ? beside
        : installed

    // Run a command and resolve its trimmed output, or undefined on failure,
    // as when it cannot start or times out.
    const run = async (argv: string[], options: { cwd?: string; timeoutMs?: number } = {}) => {
      try {
        const ran = await $.process.run(argv, { timeoutMs: 20000, ...options })
        return ran.exitCode === 0 ? ran.stdout.trim() : undefined
      } catch {
        return undefined
      }
    }

    // The next poll, and when it is due, in milliseconds since the epoch
    let timer: Timer | undefined
    let timerAt = Infinity
    // Poll in ms, unless a poll is due sooner.
    // A timer whose time has passed is not trusted, since a refused one never fires.
    const schedule = async (ms: number) => {
      const now = await $.clock.now().catch(() => undefined)
      const at = now === undefined ? Infinity : now + ms
      if (timer && now !== undefined && timerAt > now && timerAt <= at) return
      timer?.cancel()
      timerAt = at
      timer = $.clock.after(Math.max(0, ms), () => {
        timer = undefined
        timerAt = Infinity
        void poll()
      })
    }

    // The tree a snapshot taken now would hold, in each directory of the work,
    // cached until a snapshot run forgets it or what it depends on changes:
    // the working tree, HEAD's tree, the changed paths, their sizes, times and executable bits,
    // the target of each that is a link, and the commit of each that holds a repository of its own,
    // such as a submodule.
    // So a tree that fails to build is not tried again
    // until the work changes or the next snapshot run.
    // The build runs in the background, as it may take long, and asks for a poll once it settles;
    // until then the poll takes the cached tree.
    // A build starts at least POLL_MS after the last one ended,
    // so that a file that keeps changing drives no builds back to back:
    // a change the wait holds back gets one build when the wait ends,
    // and the next only at a regular poll.
    // Past the cap of changed paths, it also starts once a period after a build that worked.
    // Per directory of the work, the key and the tree cached for it, whether a build runs,
    // when the last one ended and in which period,
    // and whether a build is due once the wait ends and whether the last build was such a one,
    // and whether git failed on the last try, as against a first build still running
    type TreeCache = {
      key?: string
      tree?: string
      hasFailed?: boolean
      isBuilding: boolean
      builtAt: number
      builtPeriod: number
      isFollowUpDue: boolean
      wasFollowUp: boolean
    }
    const trees = new Map<string, TreeCache>()
    // Counts the times the cached trees were forgotten,
    // so that a build that spans one is not cached
    let generation = 0
    forgetTrees = () => {
      for (const cache of trees.values()) cache.key = undefined
      generation += 1
    }
    const treeNow = async (dir: string, now: number): Promise<string | undefined> => {
      const c = trees.get(dir) ?? {
        isBuilding: false,
        builtAt: 0,
        builtPeriod: 0,
        isFollowUpDue: false,
        wasFollowUp: false,
      }
      trees.set(dir, c)
      const status = await run([script, 'status'], { cwd: dir })
      if (status === undefined) {
        c.hasFailed = true
        return undefined
      }
      const [top = '', , ...entries] = status.split('\0').filter(Boolean)
      const paths = entries.slice(0, MAX_STATS).map(entry => (/^.. /.test(entry) ? entry.slice(3) : entry))
      const stats = await Promise.all(
        paths.map(async path => {
          try {
            const { size, mtimeMs } = await $.fs.stat(`${top}/${path}`)
            return `${size}:${mtimeMs}`
          } catch {
            return '-'
          }
        }),
      )
      const period = Math.floor(now / MAX_STATS_MS)
      const isPeriodDue = entries.length > MAX_STATS && c.tree !== undefined && period !== c.builtPeriod
      const marks =
        paths.length === 0
          ? ''
          : await run([
              'sh',
              '-c',
              'find "$@" -prune -perm -u+x 2>/dev/null; ' +
                'for path; do [ -L "$path" ] && readlink "$path"; ' +
                '[ -e "$path/.git" ] && git -C "$path" rev-parse -q --verify HEAD; done; true',
              'sh',
              ...paths.map(path => `${top}/${path}`),
            ])
      const key = `${dir}\0${status}\0${stats.join(' ')}\0${marks}`
      if ((key === c.key && !isPeriodDue) || c.isBuilding) return c.tree
      // Come back once the last build is far enough behind, rather than at the next scheduled poll,
      // unless the last build came that way.
      if (now - c.builtAt < POLL_MS) {
        if (!c.wasFollowUp) {
          c.isFollowUpDue = true
          void schedule(c.builtAt + POLL_MS - now).catch(() => undefined)
        }
        return c.tree
      }
      c.wasFollowUp = c.isFollowUpDue
      c.isFollowUpDue = false
      c.isBuilding = true
      // A build under way is the last try, whatever failed before it
      c.hasFailed = false
      c.builtPeriod = period
      const builds = generation
      void (async () => {
        try {
          const built = await run([script, 'tree'], { cwd: dir, timeoutMs: 60000 })
          if (generation === builds) {
            c.key = key
            c.tree = built
            c.hasFailed = built === undefined
          }
        } finally {
          c.builtAt = await $.clock.now().catch(() => now)
          c.isBuilding = false
          void pollNow()
        }
      })()
      return c.tree
    }

    // The trees of the snapshots, cached once resolved, since a snapshot's tree never changes
    const snapshotTrees = new Map<string, string>()
    const treeOf = async (snapshot: string, dir: string): Promise<string | undefined> => {
      const cached = snapshotTrees.get(snapshot)
      if (cached !== undefined) return cached
      const resolved = await run(['git', 'rev-parse', `${snapshot}^{tree}`], { cwd: dir })
      if (resolved !== undefined) snapshotTrees.set(snapshot, resolved)
      return resolved
    }

    // What this session's review tells, read again whenever its state file or review file changes:
    // the review file's path, the fixing session's IDs and the review sessions,
    // as the state file gives them, the count of the review file's findings by letter,
    // whether the review is paused, and whether at the 5-hour limit,
    // the shares of the weekly and 5-hour usage at which it pauses,
    // and the snapshots of a change with nothing new to review
    type Parsed = {
      path: string
      ids: string[]
      attached: { name: string; sessionId?: string; startedAt?: number; effort?: string }[]
      findings: Record<string, number>
      isPaused: boolean
      isPausedAtFiveHours: boolean
      weekLimit?: number
      fiveHourLimit?: number
      nothingNewAt: string[]
    }
    let parsed: { stamp: string; file: Parsed } | undefined
    // This session's review, as this session last named it,
    // while its state file lists this session's ID and review sessions,
    // as the end of a review or a merge into another file takes the review sessions out
    const reviewFile = async (): Promise<Parsed | undefined> => {
      const path = await read($, review)
      if (path === '') return undefined
      const statePath = path.replace(/\.review$/, '.state.json')
      const stats = await Promise.all([statePath, path].map(one => $.fs.stat(one).catch(() => undefined)))
      if (stats.some(one => one === undefined)) {
        // Forget a review whose files are gone, as below.
        await update($, review, () => '')
        return undefined
      }
      const stamp = `${path} ${stats.map(one => `${one?.size}:${one?.mtimeMs}`).join(' ')}`
      if (parsed?.stamp === stamp) return parsed.file
      const state = stateIn(await $.fs.read(statePath).catch(() => ''))
      if (!state?.sessions?.includes(await $.session.id()) || !state.reviewers?.length) {
        // Forget it, so that what the hooks see is held for the next review this session names.
        await update($, review, () => '')
        return undefined
      }
      const text = await $.fs.read(path).catch(() => '')
      const findings: Record<string, number> = {}
      for (const [, letter = ''] of text.matchAll(HEADING)) findings[letter] = (findings[letter] ?? 0) + 1
      const file: Parsed = {
        path,
        ids: state.sessions,
        attached: (state.reviewers ?? []).flatMap(one => {
          if (typeof one?.name !== 'string') return []
          const startedAt = one.started === undefined ? Number.NaN : Date.parse(one.started.replace(' ', 'T'))
          return [
            {
              name: one.name,
              ...(typeof one.session === 'string' && { sessionId: one.session }),
              ...(Number.isFinite(startedAt) && { startedAt }),
              ...(typeof one.effort === 'string' && { effort: one.effort }),
            },
          ]
        }),
        findings,
        isPaused: state.paused !== undefined,
        isPausedAtFiveHours: state.paused === 'five-hour',
        ...(typeof state.limits?.week === 'number' && { weekLimit: state.limits.week }),
        ...(typeof state.limits?.fiveHour === 'number' && { fiveHourLimit: state.limits.fiveHour }),
        nothingNewAt: (state.nothingNewAt ?? []).filter(one => typeof one === 'string'),
      }
      parsed = { stamp, file }
      return file
    }
    // Whether a snapshot taken now in a directory would hold another tree than a snapshot,
    // undefined when that is not known; currentOf gives the tree a snapshot taken now would hold
    const isDirty = async (
      snapshot: string,
      where: string | undefined,
      currentOf: (where: string) => Promise<string | undefined>,
    ): Promise<boolean | undefined> => {
      if (where === undefined) return undefined
      const [current, then] = await Promise.all([currentOf(where), treeOf(snapshot, where)])
      return current === undefined || then === undefined ? undefined : current !== then
    }
    // For each worktree's path: its repository's name, the name of its own folder,
    // and its git folder, cached for good once found, as none of them changes.
    // A repository's name is the name of its main worktree's folder.
    const layouts = new Map<string, Promise<{ repo: string; folder: string; gitDir: string } | undefined>>()
    const layoutOf = (where: string) => {
      const known = layouts.get(where)
      if (known !== undefined) return known
      const argv = ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel', '--git-dir']
      const layout = run(argv, { cwd: where }).then(out => {
        const [common, top, gitDir] = out?.split('\n') ?? []
        if (common === undefined || top === undefined || gitDir === undefined) {
          layouts.delete(where)
          return undefined
        }
        // As mainOf finds the main worktree
        const root = common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : common
        const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
        return { repo: nameOf(root), folder: nameOf(top), gitDir }
      })
      layouts.set(where, layout)
      return layout
    }
    // A worktree's repository, and the branch checked out in it now, read from its HEAD file,
    // which names it even before its first commit, or from git when that file is reftable's stub,
    // or the name of its own folder when it is detached
    const worktreeOf = async (where: string) => {
      const layout = await layoutOf(where)
      if (layout === undefined) return undefined
      const head = await $.fs.read(`${layout.gitDir}/HEAD`).catch(() => undefined)
      if (head === undefined) return undefined
      const named = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]
      const branch =
        named === '.invalid' ? await run(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: where }) : named
      return { repo: layout.repo, branch: branch ?? layout.folder }
    }
    // Note a failure of the pane's own on the board, from when it began,
    // which the next poll that writes the rows drops
    const noteError = async (text: string, now: number): Promise<void> => {
      const last = await read($, board)
      if (last.error?.text !== text) await update($, board, one => ({ ...one, error: { text, since: now } }))
    }

    // The sessions that `claude agents` lists, cached while no session's status file changes,
    // since each running session keeps its status in `<pid>.json` there,
    // and for less time while a row is busy or waiting, since a killed session's file stays
    let agentsCache: { key: string; at: number; agents: Agent[] } | undefined
    const listAgents = async (now: number): Promise<Agent[] | undefined> => {
      let key: string | undefined
      try {
        const entries = await $.fs.list(`${home}/.claude/sessions`)
        key = entries
          .filter(one => /^\d+\.json$/.test(one.name))
          .map(one => `${one.name}:${one.size}:${one.mtimeMs}`)
          .sort()
          .join(' ')
      } catch {
        key = undefined
      }
      const maxAge = isLive ? LIVE_AGENTS_MS : AGENTS_MS
      if (key !== undefined && agentsCache?.key === key && now - agentsCache.at < maxAge) return agentsCache.agents
      const listed = await run(['claude', 'agents', '--json', '--all'])
      if (listed === undefined) return undefined
      const agents: Agent[] = JSON.parse(listed)
      agentsCache = key === undefined ? undefined : { key, at: now, agents }
      return agents
    }

    // The facts file of each session, read again once it changes
    const factsFiles = new Map<string, { stamp: string; facts?: SessionFacts }>()
    const sessionFacts = async (id: string): Promise<SessionFacts | undefined> => {
      const path = `${home}/${FACTS}/${id}.json`
      const stat = await $.fs.stat(path).catch(() => undefined)
      if (stat === undefined) return undefined
      const stamp = `${stat.size}:${stat.mtimeMs}`
      const cached = factsFiles.get(id)
      if (cached?.stamp === stamp) return cached.facts
      const facts = factsIn(await $.fs.read(path).catch(() => ''))
      factsFiles.set(id, { stamp, facts })
      return facts
    }

    // The model and the context of a session's last response, from the end of its transcript,
    // for a session that keeps no facts file yet, as one that has done nothing
    // since its copy of the plugin began keeping them, or runs one that keeps none;
    // read again once its transcript changes, whose path is kept,
    // and looked up only while none is kept, or the one kept is gone
    const lastUsages = new Map<string, { path: string; stamp: string; usage?: Partial<SessionFacts> }>()
    const lastUsageOf = async (id: string): Promise<Partial<SessionFacts> | undefined> => {
      if (id === '') return undefined
      const cached = lastUsages.get(id)
      let path = cached?.path
      let stat = path === undefined ? undefined : await $.fs.stat(path).catch(() => undefined)
      if (stat === undefined) {
        const script = 'ls -t "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1'
        path = await run(['sh', '-c', script, 'sh', id])
        stat = path ? await $.fs.stat(path).catch(() => undefined) : undefined
      }
      if (path === undefined || stat === undefined) return undefined
      const stamp = `${stat.size}:${stat.mtimeMs}`
      if (cached?.path === path && cached.stamp === stamp) return cached.usage
      let usage: Partial<SessionFacts> | undefined
      const tail = (await run(['tail', '-c', '262144', path])) ?? ''
      for (const line of tail.split('\n').reverse()) {
        if (!line.includes('"type":"assistant"') || line.includes('"isSidechain":true')) continue
        try {
          const message = JSON.parse(line).message
          const used = message?.usage
          // A line the engine made up, as its model `<synthetic>` says, is no response.
          if (typeof message?.model !== 'string' || message.model.startsWith('<')) continue
          if (typeof used?.input_tokens !== 'number') continue
          const context =
            used.input_tokens + (used.cache_creation_input_tokens ?? 0) + (used.cache_read_input_tokens ?? 0)
          usage = { model: message.model, context }
          break
        } catch {
          // A line the tail cut in two
        }
      }
      lastUsages.set(id, { path, stamp, usage })
      return usage
    }

    // What a review session's rounds and the facts files of the sessions it ran as tell:
    // its oldest task out, timed from when it came or the task before it ended, whichever is later,
    // its rounds and their times, the totals of all those sessions,
    // what its round under way spent, else its last one,
    // when any of them last did anything,
    // and the model, effort, context, talk and subagents of the one it runs as now, `current`,
    // its talk and its finishing only past the end of its last task
    const describe = async (one: Rounds['reviewers'][string] | undefined, chain: string[], current: string) => {
      // Its oldest task and that task's start as they were before the facts are read,
      // as a hook may set a start from fresher facts meanwhile, which these must not reset
      const oldest = one?.pending[0]
      const start = oldest?.start
      const facts = await Promise.all(chain.map(sessionFacts))
      const kept = facts.filter((found): found is SessionFacts => found !== undefined)
      const newest: Partial<SessionFacts> | undefined =
        facts[chain.lastIndexOf(current)] ?? (await lastUsageOf(current))
      const freedAt = one?.freedAt ?? 0
      const activeAt = Math.max(0, ...kept.map(facts => facts.activeAt ?? 0))
      const totals = sumOf(kept.map(facts => facts.totals))
      // Its whole cost, history included, for the tables, while its rounds count the rises alone
      const wholeCost = wholeCostOf(kept)
      // Zero the start only on a reset, not on a session whose facts file is gone
      const isEveryKept = facts.every(found => found !== undefined)
      const isReset = start !== undefined && oldest?.start === start && isEveryKept && isBelow(totals, start)
      if (oldest !== undefined && isReset) {
        oldest.start = NONE
        isRoundsMoved = true
      }
      const round = oldest?.start !== undefined ? since(totals, oldest.start) : oldest ? undefined : one?.lastRoundTotal
      return {
        ...(oldest && { task: { kind: oldest.kind, since: Math.max(oldest.at, freedAt) } }),
        rounds: one?.rounds ?? 0,
        ...(one?.startedAt !== undefined && { startedAt: one.startedAt }),
        ...(one?.lastRoundAt !== undefined && { lastRoundAt: one.lastRoundAt }),
        ...(one?.lastRoundMs !== undefined && { lastRoundMs: one.lastRoundMs }),
        ...(one?.totalMs !== undefined && { totalMs: one.totalMs }),
        ...(one?.lastFound !== undefined && { lastFound: one.lastFound }),
        ...(one?.withdrawnAt !== undefined && { withdrawnAt: one.withdrawnAt }),
        totals,
        wholeCost,
        ...(round !== undefined && { round }),
        ...(activeAt > 0 && { activeAt }),
        ...(newest?.model !== undefined && { modelId: newest.model, model: modelName(newest.model) }),
        ...(newest?.effort !== undefined && { effort: newest.effort }),
        ...(newest?.context !== undefined && { context: newest.context }),
        ...(newest?.talkingSince !== undefined &&
          newest.talkingSince > freedAt && { talkingSince: newest.talkingSince }),
        ...(newest?.wokeSince !== undefined && newest.wokeSince > freedAt && { wokeSince: newest.wokeSince }),
        subagents: newest?.subagents ?? 0,
      }
    }

    // When a review session last did anything, if QUIET_MS ago or more,
    // and no earlier than `floor`,
    // as after a sleep of the machine, a reload, or a wait on a prompt;
    // never for one that keeps no facts file, as one started before facts files were kept
    const quietSinceOf = (activeAt: number | undefined, now: number, floor: number): number | undefined => {
      if (activeAt === undefined) return undefined
      const last = Math.max(floor, activeAt)
      return now - last >= QUIET_MS ? last : undefined
    }

    // By name, the review sessions whose last quiet notice has not entered yet,
    // and by session ID, when the poll saw each session's status change, or first saw it
    const telling = new Set<string>()
    const seenSince = new Map<string, { status: string; at: number }>()
    // The review sessions blocked on their tasks that this session was told of, by session ID,
    // each with when to tell of it again, never but after a notice that did not enter
    const blockedTold = new Map<string, number>()
    // The usage windows whose limit's notice is on its way,
    // and when one that did not enter goes again, by window
    const limitTelling = new Set<string>()
    const limitRetryAt = new Map<string, number>()
    // The HEADs of the rows that a commit has moved past the snapshot their new changes count from,
    // with no task out, and since when, and whether the message about them is on its way
    let behindSince: { key: string; at: number } | undefined
    let isBehindTelling = false
    // Whether a poll moved a start to 0 in the rounds, which it writes once its rows are done
    let isRoundsMoved = false
    // Whether a poll of this load of the plugin has run, and whether one has known a review
    let hasPolled = false
    let hasKnownReview = false
    // When the polls went on after a gap that means the machine slept
    let awakeAt = 0

    // Whether a review session is busy, which keeps the polls fast
    let isActive = false
    // Whether one is busy or waiting, which keeps the list of sessions fresh
    let isLive = false
    // The redraws every tick while a row shows a clock,
    // with the count of ticks, and when a poll last saw it move
    let ticker: Timer | undefined
    let ticks = 0
    let seenTicks = 0
    let seenAt = 0
    const tickWhile = (hasClock: boolean, now: number) => {
      if (ticks !== seenTicks) {
        seenTicks = ticks
        seenAt = now
      }
      // A refused period ends the interval for good, so start another once ticks stop coming.
      if (ticker && (!hasClock || now - seenAt > 2 * TICK_MS)) {
        ticker.cancel()
        ticker = undefined
      }
      if (hasClock && !ticker) {
        seenAt = now
        ticker = $.clock.every(TICK_MS, () => {
          ticks += 1
          $.ui.invalidate('ui.render')
        })
      }
    }
    // When the last poll started, so that a usage window that resets in between redraws the pane
    let polledAt = 0

    // Ask for the review sessions of this session and whether there are changes they have not seen,
    // then schedule the next poll.
    // A call while a poll runs makes that poll run once more when it ends.
    let isPolling = false
    let isPollDue = false
    const poll = async (): Promise<void> => {
      if (isPolling) {
        isPollDue = true
        return
      }
      isPolling = true
      isPollDue = false
      let now = 0
      try {
        now = await $.clock.now()
        const isReset = (await read($, usage)).windows.some(
          one => one.resetsAt !== undefined && one.resetsAt > polledAt && one.resetsAt <= now,
        )
        if (isReset) {
          $.ui.invalidate('ui.render')
        }
        if (polledAt > 0 && now - polledAt > AWAKE_MS) awakeAt = now
        polledAt = now
        const last = await read($, board)
        await recallReview($)
        const file = await reviewFile()
        // Leave the board alone until this load first knows a review,
        // so that a reload shows the rows of before until it finds the review again,
        // and empty it once a review it knew goes away.
        if (!file) {
          await takeUsage($).catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
          isActive = false
          isLive = false
          tickWhile(false, now)
          const isStale = last.reviewers.length > 0 || last.error !== undefined
          if (hasKnownReview && isStale) await update($, board, () => ({ reviewers: [], snapshots: [] }))
          return
        }
        hasKnownReview = true

        const all = await roundsOf($, file.path)
        // Keep each session the state file names among those its review session ran as,
        // as one launched before the rounds file was kept, so that its tokens stay in the sums
        // once the entry moves on to a copy.
        let isAdded = false
        for (const one of file.attached) {
          const ran = reviewerIn(all, one.name).sessions
          if (one.sessionId === undefined || ran.some(session => session.id === one.sessionId)) continue
          ran.unshift({ id: one.sessionId, since: one.startedAt ?? now })
          isAdded = true
        }
        if (isAdded) await writeRounds($)
        // The sessions each review session ran as, the oldest first
        const state = { reviewers: file.attached.map(one => ({ name: one.name, session: one.sessionId })) }
        const chainOf = (one: Parsed['attached'][number]) => chainIn(all, state, one.name)
        // A failure here costs the usage table alone.
        await takeUsage($, file.attached.flatMap(chainOf)).catch(error =>
          $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }),
        )
        // The windows the limits go by, with the review sessions' newest reading taken
        const windows = (await read($, usage)).windows

        // Check the usage limits as soon as the review file is found,
        // so that a listing of the sessions that fails, or a row that fails to build, stops none.
        // Tell this session once a window of the plan's usage reaches its share in the state file,
        // as the autoreview skill pauses the review then:
        // once per window, its reset and its share,
        // kept in the store by the review file for a reload,
        // and for the session the conversation goes on in under a new ID,
        // so that a resume the user asks for holds
        // until the window starts anew or the share changes.
        // While the review is paused by the user or at the weekly limit, which waits for the user,
        // keep the window's notice as told without telling it,
        // so that the user's resume holds alike;
        // while it is paused at the 5-hour limit, tell the weekly limit all the same,
        // as that pause lifts by itself and the weekly one waits for the user.
        // Once the 5-hour window whose limit paused the review starts anew,
        // or the user raised the file's 5-hour limit above the window's usage,
        // tell this session once to resume it, as the skill does while that pause stands.
        // A raise needs a share other than the one the pause was told at,
        // as a reading measured late may fall back under that one,
        // and once its resume enters, the pause's notice is forgotten,
        // so that the share set back tells it again.
        // A notice that does not enter goes again RETRY_MS later.
        // A window's reset is kept by the hour, as readings may give it to the millisecond apart.
        const hourOf = (window: Usage['windows'][number]) =>
          window.resetsAt === undefined ? '' : String(Math.round(window.resetsAt / 3600000))
        const tell = (kind: string, text: string, storeKey: string, key: string) => {
          limitTelling.add(kind)
          void $.prompt
            .submit({ text })
            .then(async ran => {
              if (ran.drop === undefined) await $.store.set(storeKey, key).catch(() => undefined)
              else limitRetryAt.set(kind, now + RETRY_MS)
            })
            .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
            .finally(() => limitTelling.delete(kind))
        }
        // The weekly window first:
        // when a reading shows its limit reached and the 5-hour window's reset,
        // the weekly pause goes before the resume, which the pause's "Paused." then holds back
        for (const { kind, limit, name } of [
          { kind: 'seven_day', limit: file.weekLimit, name: 'weekly' },
          { kind: 'five_hour', limit: file.fiveHourLimit, name: '5-hour' },
        ]) {
          const window = windows.find(one => one.kind === kind)
          if (window === undefined || limitTelling.has(kind) || now < (limitRetryAt.get(kind) ?? 0)) continue
          const hasReset = window.resetsAt !== undefined && window.resetsAt <= now
          const toldKey = `${kind}LimitTold:${file.path}`
          if (kind === 'five_hour' && file.isPausedAtFiveHours) {
            const told = await $.store.get(toldKey).catch(() => undefined)
            const resumeKey = `${kind}ResumeTold:${file.path}`
            // Send no resume with no notice, as the window the pause began in is unknown,
            // or with one a raise's resume emptied, as that resume went already
            if (typeof told !== 'string' || told === '') continue
            const [toldShare, toldHour] = told.split(':')
            const isNewWindow = hasReset || hourOf(window) !== toldHour
            const isRaised = limit !== undefined && window.percentUsed < limit && String(limit) !== toldShare
            if (!isNewWindow && !isRaised) continue
            if ((await $.store.get(resumeKey).catch(() => undefined)) === told) continue
            const text = isNewWindow
              ? 'The 5-hour window whose limit paused the review has started anew: ' +
                'resume the review, per the autoreview skill.'
              : `The plan's 5-hour usage is at ${window.percentUsed}%, ` +
                `under the review's 5-hour limit of ${limit}%: resume the review, per the autoreview skill.`
            tell(kind, text, isNewWindow ? resumeKey : toldKey, isNewWindow ? told : '')
            continue
          }
          if (limit === undefined || hasReset || window.percentUsed < limit) continue
          const key = `${limit}:${hourOf(window)}`
          if ((await $.store.get(toldKey).catch(() => undefined)) === key) continue
          if (file.isPaused && !file.isPausedAtFiveHours) {
            await $.store.set(toldKey, key).catch(() => undefined)
            continue
          }
          const text =
            `The plan's ${name} usage is at ${window.percentUsed}%, ` +
            `at the review's ${name} limit of ${limit}%: pause the review, per the autoreview skill.`
          tell(kind, text, toldKey, key)
        }

        // Keep the rows as they were when the sessions cannot be listed, and say so.
        const agents = await listAgents(now)
        if (agents === undefined) {
          await noteError('claude agents failed', now)
          return
        }
        // Take a review session by its session ID, or by its name for an Attach line with none,
        // where a copy may share it: the one still running wins.
        const pick = ({ name, sessionId }: { name: string; sessionId?: string }): Agent =>
          sessionId !== undefined
            ? (agents.find(agent => agent.sessionId === sessionId) ?? { name, sessionId })
            : (agents.filter(agent => agent.name === name).sort((a, b) => Number(!a.status) - Number(!b.status))[0] ?? {
                name,
              })
        // Busy or waiting while it runs, else blocked or failed as its job ended,
        // and idle otherwise, an ended session included, as its next task resumes it
        const statusOf = (agent: Agent): Reviewer['status'] =>
          agent.status === 'busy' || agent.status === 'waiting'
            ? agent.status
            : agent.state === 'blocked' || agent.state === 'failed'
              ? agent.state
              : 'idle'
        const sessions = file.attached
          .map(one => {
            const chain = chainOf(one)
            // The session its Attach line names, else the last it ran as,
            // as a copy a plain resume started has its task withdrawn while the session goes on
            const sessionId = one.sessionId ?? chain[chain.length - 1]
            const current = sessionId ?? ''
            const agent = pick({ name: one.name, sessionId })
            const label = NAME.test(one.name) ? one.name.slice(-1).toUpperCase() : one.name
            const before = last.reviewers.find(row => row.label === label)
            return {
              label,
              name: one.name,
              agent,
              status: statusOf(agent),
              before,
              attachedStart: one.startedAt,
              launchEffort: one.effort,
              chain,
              current,
            }
          })
          .sort((a, b) => a.label.localeCompare(b.label))

        // The tree a snapshot taken now would hold, cached per directory for the poll
        const currents = new Map<string, Promise<string | undefined>>()
        const currentOf = (where: string) => {
          const current = currents.get(where) ?? treeNow(where, now)
          currents.set(where, current)
          return current
        }
        // The repo and branch of each worktree, cached per directory for the poll
        const worktrees = new Map<string, ReturnType<typeof worktreeOf>>()
        const worktreeAt = (where: string) => {
          const worktree = worktrees.get(where) ?? worktreeOf(where)
          worktrees.set(where, worktree)
          return worktree
        }
        const described = await Promise.all(
          sessions.map(async session => {
            const facts = await describe(all.reviewers[session.name], session.chain, session.current)
            // Idle, not blocked, with no task out,
            // as when its reply ended asking the user something:
            // it has nothing to do until its next task, and the fixing session asks the user.
            const status = session.status === 'blocked' && facts.task === undefined ? 'idle' : session.status
            // Busy, on its task or after its result, as on a background run it left behind,
            // or idle with its task out, as on a background run of its own or once ended
            const id = session.agent.sessionId ?? ''
            const seen = seenSince.get(id)
            if (seen?.status !== status) seenSince.set(id, { status, at: now })
            const isWatched = status === 'busy' || (status === 'idle' && facts.task !== undefined)
            // No earlier than its task's start,
            // as a task sent to one long idle starts its watch anew
            const floor = Math.max(awakeAt, seenSince.get(id)?.at ?? now, facts.task?.since ?? 0)
            const quietSince = isWatched && !file.isPaused ? quietSinceOf(facts.activeAt, now, floor) : undefined
            return { ...session, status, facts, quietSince }
          }),
        )

        // This session's own facts, and how full its context window is, as the engine reads it.
        // A review session's window is this session's when it runs the same model.
        if (isRoundsMoved) {
          isRoundsMoved = false
          await writeRounds($)
        }
        const self = await ownFacts($)
        const { context: ownContext } = await $.session.usage()
        const contextOf = (tokens: number, modelId: string | undefined): Context => ({
          tokens,
          ...(modelId !== undefined &&
            modelId === self.model &&
            ownContext.window > 0 && { percent: Math.round((100 * tokens) / ownContext.window) }),
        })
        const reviewers = described.map(
          ({ label, name, agent, status, facts, attachedStart, launchEffort }): Reviewer => {
            const {
              task,
              totals,
              wholeCost,
              round,
              context,
              modelId,
              withdrawnAt,
              talkingSince,
              wokeSince,
              activeAt,
              subagents,
              ...about
            } = facts
            // When it started finishing its last task:
            // when that task ended, by its result or its withdrawal, or later,
            // when a notice or hand-back of its own background run had it finish anew
            const finishingSince = Math.max(about.lastRoundAt ?? 0, withdrawnAt ?? 0, wokeSince ?? 0) || undefined
            return {
              label,
              name,
              status,
              // On its task while busy, or idle with it out,
              // as while its own background run does it,
              // and on its status alone otherwise, even with a task out
              ...((status === 'busy' || status === 'idle') && task && { task: task.kind, since: task.since }),
              // Busy with no task out: talking since its talk started,
              // else finishing its last task since it started finishing it
              ...(status === 'busy' &&
                !task &&
                (talkingSince !== undefined
                  ? { isTalking: true, since: talkingSince }
                  : finishingSince !== undefined && { since: finishingSince })),
              // Paused while the review is paused and the pause took its task
              ...(file.isPaused &&
                status === 'idle' &&
                !task &&
                withdrawnAt !== undefined && { pausedAt: withdrawnAt }),
              findings: file.findings[label.slice(-1).toUpperCase()] ?? 0,
              ...about,
              // As its Attach line gives it, which a copy of the session keeps,
              // else its first task, as the rounds file holds it,
              // else when its session started
              startedAt: attachedStart ?? about.startedAt ?? agent.startedAt,
              ...(launchEffort !== undefined && { launchEffort }),
              // Its effort as its Attach line gives it, until a facts file of its gives it
              ...(about.effort === undefined && launchEffort !== undefined && { effort: launchEffort }),
              tokens: { ...totals, cost: wholeCost },
              // Itself and its subagents while it runs,
              // as one that ended may leave its count behind
              agents: agent.status === undefined ? 0 : 1 + subagents,
              ...(round !== undefined && { roundTokens: round }),
              ...(context !== undefined && { context: contextOf(context, modelId) }),
            }
          },
        )
        // This session as the developer, with the time its turns took and the tokens it spent
        // since the review began, in every session this conversation ran as,
        // from its totals when the review's first task went out
        const reviewStart = Math.min(...reviewers.map(one => one.startedAt ?? Infinity))
        // The start as it was before the totals are read, for the same reason as in describe,
        // zeroed only on a reset of the sessions it was taken over, each with its facts file,
        // as a session left out of the state file or a facts file gone also drops the totals
        const devBefore = all.devStart
        // A devStart taken before devIds were kept takes the sessions listed now, kept from then on
        if (devBefore !== undefined && all.devIds === undefined) {
          all.devIds = file.ids
          await writeRounds($)
        }
        const devIds = all.devIds ?? file.ids
        const devTotals = await totalsOf($, file.ids)
        const devFacts = (await Promise.all(file.ids.map(id => factsNow($, id)))).filter(
          (found): found is SessionFacts => found !== undefined,
        )
        const devWhole = wholeCostOf(devFacts)
        const startTotals = await totalsOf($, devIds)
        const isEveryKept = (await Promise.all(devIds.map(id => factsNow($, id)))).every(one => one !== undefined)
        if (
          devBefore !== undefined &&
          all.devStart === devBefore &&
          isEveryKept &&
          (isBelow(startTotals, devBefore) || startTotals.ms < devBefore.ms)
        ) {
          all.devStart = NONE_MS
          await writeRounds($)
        }
        const devStart = all.devStart ?? NONE_MS
        // Whether the review counts this session from its start,
        // as one begun before facts files does
        const isFromStart = devStart.input === 0 && devStart.output === 0 && devStart.cost === 0
        // A pause ends the round's fixing, as a report does, as this session listens through it,
        // and keeps its time as the last fixing's when the round found something.
        if (file.isPaused && all.firstResultAt !== undefined) {
          if (all.roundFound === true) all.lastFixMs = now - all.firstResultAt
          delete all.firstResultAt
          delete all.roundFound
          await writeRounds($)
        }
        // What this session does in the round under way,
        // which its first task by message or a resume began:
        // fixing from the round's first result,
        // while a task is still out or a result of the round gave a finding, new or not,
        // and listening, for results and messages, otherwise, as it is never idle nor paused,
        // from the round's first task until a result comes, else from the last result
        const attachedRounds = file.attached.map(one => all.reviewers[one.name])
        const isTaskOut = attachedRounds.some(one => (one?.pending.length ?? 0) > 0)
        // From the round's first task, as a task sent again within it, as by a resume, starts none
        const sentAt = all.roundAt ?? all.lastTask?.at ?? 0
        const results = attachedRounds.filter(one => (one?.lastRoundAt ?? -1) >= sentAt)
        const hasFound = all.roundFound === true || results.some(one => (one?.lastLeft ?? one?.lastFound ?? 0) > 0)
        const lastResultAt = Math.max(0, ...results.map(one => one?.lastRoundAt ?? 0))
        const devRound: Pick<Developer, 'state' | 'since'> =
          all.firstResultAt !== undefined && (isTaskOut || hasFound)
            ? { state: 'fixing', since: all.firstResultAt }
            : isTaskOut
              ? { state: 'listening', since: sentAt }
              : { state: 'listening', ...(lastResultAt > 0 && { since: lastResultAt }) }
        const developer: Developer = {
          ...(self.model !== undefined && { model: modelName(self.model) }),
          ...(self.effort !== undefined && { effort: self.effort }),
          ...(Number.isFinite(reviewStart) && { startedAt: reviewStart }),
          totalMs: Math.max(0, devTotals.ms - devStart.ms),
          // Its whole cost, history included, when the review counts from the session's start,
          // as a start of 0 does
          tokens: isFromStart ? { ...since(devTotals, devStart), cost: devWhole } : since(devTotals, devStart),
          // The agents that work as it now, itself and its subagents
          agents: 1 + running.size,
          ...(all.reports !== undefined && { rounds: all.reports }),
          ...devRound,
          ...(all.lastFixMs !== undefined && { lastFixMs: all.lastFixMs }),
          ...(ownContext.tokens !== undefined && {
            context: {
              tokens: ownContext.tokens,
              ...(ownContext.percent !== undefined && { percent: Math.round(ownContext.percent) }),
            },
          }),
        }

        // The review's repositories, each with its snapshot in the newest task this session sent,
        // as a row each, in the task's order, in the worktree the task names with it,
        // and with the commit at its place in the state file's snapshots of a change
        // with nothing new to review, when it gives one per row
        const sent = all.lastTask
        const named = Object.entries(sent?.pathOf ?? {})
        const pathOf = (commit: string) =>
          named.find(([one]) => one.startsWith(commit) || commit.startsWith(one))?.[1]
        const rows = (sent?.snapshots ?? []).map((commit, i, each) => ({
          commit,
          nothingNew: file.nothingNewAt.length === each.length ? file.nothingNewAt[i] : undefined,
        }))
        const exists = (path: string | undefined) =>
          path === undefined ? Promise.resolve(false) : $.fs.stat(path).then(() => true, () => false)
        const snapshots = await Promise.all(
          rows.map(async ({ commit, nothingNew }): Promise<Snapshot> => {
            // Its worktree: the path the task named with it while that exists
            const path = pathOf(commit)
            const where = (await exists(path)) ? path : undefined
            // A worktree that is gone shows the name of its folder as its repo.
            const gone = path
            // New changes are those past the snapshot sent
            // and past the snapshot of a change with nothing new to review,
            // when the file gives one.
            const isPastSent = await isDirty(commit, where, currentOf)
            const isPastNothingNew =
              isPastSent === true && nothingNew !== undefined ? await isDirty(nothingNew, where, currentOf) : undefined
            const hasNewChanges = isPastNothingNew === false ? false : isPastSent
            // Still checking while the tree a snapshot taken now would hold is first being built
            const cache = where === undefined ? undefined : trees.get(where)
            const isChecking = cache !== undefined && cache.tree === undefined && cache.hasFailed !== true
            return {
              ...(where !== undefined && (await worktreeAt(where))),
              ...(where === undefined &&
                gone !== undefined && { repo: gone.slice(gone.lastIndexOf('/') + 1), isGone: true }),
              commit,
              ...(hasNewChanges !== undefined && { hasNewChanges }),
              ...(hasNewChanges === undefined && where !== undefined && isChecking && { isChecking }),
            }
          }),
        )
        // Writing the rows drops an error that an earlier poll noted.
        const { isPaused, weekLimit, fiveHourLimit } = file
        const rowsNow = { reviewers, developer, snapshots, isPaused, weekLimit, fiveHourLimit }
        if (JSON.stringify(rowsNow) !== JSON.stringify(last)) await update($, board, () => rowsNow)

        // Tell this session once a commit has moved the work past the last snapshot sent,
        // or past the snapshot of a change with nothing new to review, when there is one,
        // as another session's commit does, and it has stayed so for BEHIND_MS
        // with no task out, unless the review is paused,
        // as the autoreview skill then sends a round or marks the change as nothing new to review,
        // or waits for a change of this session's own to be done.
        // Once per set of HEADs, one per repository, kept in the store for a reload,
        // so that this session's own edits after it bring no other.
        // A message that does not enter goes again RETRY_MS later.
        // Out to a review session the state file names, as a rounds file's entries outlive theirs
        const isAnyOut = file.attached.some(one => (all.reviewers[one.name]?.pending.length ?? 0) > 0)
        // A row's HEAD when it is past the snapshot the row's new changes count from,
        // as neither that snapshot nor its parent, the commit it was taken on, when it has one,
        // so that this session's own edits, which go out once done, bring no message
        const headPast = async ({ commit, nothingNew }: (typeof rows)[number], i: number) => {
          const where = pathOf(commit)
          if (snapshots[i]?.hasNewChanges !== true || where === undefined) return undefined
          const base = nothingNew ?? commit
          const lines = (await run(['git', 'rev-parse', 'HEAD', base, `${base}^@`], { cwd: where }))?.split('\n')
          const [head, ...own] = lines ?? []
          return head !== undefined && !own.includes(head) ? head : undefined
        }
        // Not during this session's own turn, which leaves the clock as it is,
        // as the session commits its own changes before it sends them.
        if (!isInTurn) {
          const heads = isAnyOut || file.isPaused ? [] : await Promise.all(rows.map(headPast))
          const behindKey = heads.some(head => head !== undefined) ? heads.join(',') : undefined
          // The clock runs from when the work first moved past, through later commits,
          // and starts anew once the work is back at the snapshot, a task goes out,
          // or a notice goes.
          if (behindKey === undefined) behindSince = undefined
          else if (behindSince === undefined) behindSince = { key: behindKey, at: now }
          else if (now - behindSince.at >= BEHIND_MS && !isBehindTelling) {
            const storeKey = `behindTold:${file.path}`
            if ((await $.store.get(storeKey).catch(() => undefined)) !== behindKey) {
              isBehindTelling = true
              // Kept as told as it is raised,
              // so that a reload while it waits sends it no second time
              await $.store.set(storeKey, behindKey).catch(() => undefined)
              // Each from the snapshot it counted from, the "nothing new" one where there is one
              const moved = rows.flatMap(({ commit, nothingNew }, i) => {
                const head = heads[i]
                const repo = snapshots[i]?.repo
                const from = (nothingNew ?? commit).slice(0, 8)
                return head === undefined ? [] : [`from snapshot ${from} to ${head.slice(0, 8)}${repo ? ` in ${repo}` : ''}`]
              })
              const text =
                `The work has moved ${moved.join(', and ')} with no task out, as when another session commits: ` +
                'send the review sessions a round, or mark the change as nothing new to review, ' +
                'unless it is a change of your own not done yet, per the autoreview skill.'
              const key = behindKey
              void $.prompt
                .submit({ text })
                .then(async ran => {
                  const at = await $.clock.now()
                  if (ran.drop === undefined) behindSince = { key, at }
                  else {
                    await $.store.delete(storeKey).catch(() => undefined)
                    behindSince = { key, at: at - BEHIND_MS + RETRY_MS }
                  }
                })
                .catch(async error => {
                  $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' })
                  await $.store.delete(storeKey).catch(() => undefined)
                  behindSince = { key, at: (await $.clock.now()) - BEHIND_MS + RETRY_MS }
                })
                .finally(() => {
                  isBehindTelling = false
                })
            }
          }
        }

        // Tell this session of a review session quiet on its task, or busy after its result,
        // as the autoreview skill checks on it then,
        // unless the review is paused, or the last notice for it has not entered yet.
        // A notice that does not enter, as while a Stop stands, goes again RETRY_MS later.
        // A quiet stretch is the same while the session has done nothing since,
        // by when it last did anything, which a floor or a reload leaves alone,
        // and what was told of it is kept in the state, which a reload keeps.
        const toldNow = await read($, quietTold)
        const setTold = (id: string, one: { activeAt: number; due: number } | undefined) =>
          update($, quietTold, all => {
            const { [id]: _, ...rest } = all
            return one === undefined ? rest : { ...rest, [id]: one }
          })
        for (const { agent, label, status, facts, quietSince } of described) {
          const id = agent.name ?? label
          const activeAt = facts.activeAt
          const isOn = facts.task !== undefined || status === 'busy'
          // What was told goes once the stretch ends, as the session did something since
          // or is no longer on its task nor busy, and not while a floor hides its quiet time.
          let kept = toldNow[id]
          if (kept !== undefined && (!isOn || activeAt !== kept.activeAt)) {
            await setTold(id, undefined)
            kept = undefined
          }
          if (quietSince === undefined || activeAt === undefined || !isOn) continue
          if (telling.has(id)) continue
          const notice = quietNotice(kept, activeAt, now - quietSince)
          if (notice === undefined) continue
          await setTold(id, notice)
          telling.add(id)
          // Its state as its row names it: its task while one is out,
          // else talking or finishing the task its last result or withdrawal ended
          const doing =
            facts.task !== undefined
              ? TASKS[facts.task.kind]
              : facts.talkingSince !== undefined
                ? 'talking'
                : 'finishing its last task'
          const text =
            `${agent.name ?? label} has been ${doing}, with nothing done by it or its subagents ` +
            `for ${elapsedInTwoUnits(now - quietSince)}: check on it, per the autoreview skill.`
          void $.prompt
            .submit({ text })
            .then(async ran => {
              // One that entered after a long turn restarts the doubling from then.
              if (ran.drop === undefined) {
                const entered = await $.clock.now()
                if ((await read($, quietTold))[id]?.activeAt === activeAt) {
                  await setTold(id, { activeAt, due: 2 * (entered - quietSince) })
                }
                return
              }
              await setTold(id, { activeAt, due: now - quietSince + RETRY_MS })
              $.ui.log(`reviewers: the notice about ${agent.name ?? label} did not enter`, { to: 'debug' })
            })
            .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
            .finally(() => telling.delete(id))
        }

        // Tell this session once of a review session blocked on its task,
        // as its turn ended on a question or it waits on a prompt only the user can answer,
        // as the autoreview skill answers it or asks the user then, unless the review is paused.
        // One the board shows blocked from before a reload was told of then.
        for (const { agent, label, status, facts, before } of described) {
          const id = agent.sessionId ?? label
          if ((status !== 'blocked' && status !== 'waiting') || facts.task === undefined || file.isPaused) {
            blockedTold.delete(id)
            continue
          }
          if (!hasPolled && before?.status === status) blockedTold.set(id, Infinity)
          if (now < (blockedTold.get(id) ?? 0)) continue
          blockedTold.set(id, Infinity)
          const name = agent.name ?? label
          const text =
            status === 'waiting'
              ? `${name} is blocked on its task by a prompt only the user can answer, ` +
                `in claude attach ${id.slice(0, 8)}: tell the user, per the autoreview skill.`
              : `${name} is blocked on its task, as its turn ended needing an answer: ` +
                `read the end of its transcript, and answer it or ask the user, per the autoreview skill.`
          void $.prompt
            .submit({ text })
            .then(ran => {
              if (ran.drop === undefined) return
              blockedTold.set(id, now + RETRY_MS)
              $.ui.log(`reviewers: the notice about ${agent.name ?? label} did not enter`, { to: 'debug' })
            })
            .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
        }

        hasPolled = true
        isActive = reviewers.some(one => one.status === 'busy')
        isLive = reviewers.some(one => one.status === 'busy' || one.status === 'waiting')
        const nudges = await read($, nudged)
        tickWhile(
          reviewers.some(one => one.since !== undefined || nudgedAtOf(one, nudges, file.isPaused) !== undefined),
          now,
        )

        // Keep the pane up while the session has review sessions, as after an unload closed it,
        // unless the user closed it by hand: then it stays closed until `/autoreview-cockpit`.
        if (!(await read($, closed)) && !(await $.ui.panes()).some(pane => pane.id === PANE)) {
          await $.ui.open({ id: PANE, title: TITLE, columns: COLUMNS })
        }
      } catch (error) {
        $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' })
        await noteError(`the poll failed: ${String(error).split('\n')[0]}`, now).catch(() => undefined)
      } finally {
        isPolling = false
        if (isPollDue) void poll()
        else void schedule(isActive || now < fastUntil ? POLL_MS : IDLE_POLL_MS).catch(() => undefined)
      }
    }
    pollNow = poll

    void poll()
    // A refused timer never fires, and nothing tells of it,
    // so look every so often, which replaces a pending poll that is overdue.
    $.clock.every(IDLE_POLL_MS, () => void schedule(IDLE_POLL_MS).catch(() => undefined))

    return started
  })

  on('command.run', { command: 'autoreview-cockpit' }, async $ => {
    await update($, closed, () => false)
    await $.ui.open({ id: PANE, title: TITLE, columns: COLUMNS })
    return { text: 'Autoreview Cockpit opened.' }
  })
  on('command.run', { command: 'autoreview-tokens' }, async $ => {
    await update($, unit, () => 'tokens')
    return { text: 'The Autoreview Cockpit shows tokens as input and output.' }
  })
  on('command.run', { command: 'autoreview-dollars' }, async $ => {
    await update($, unit, () => 'dollars')
    return { text: 'The Autoreview Cockpit shows costs in place of tokens.' }
  })

  // Keep this session's review and its rounds from what its own loop does as it goes:
  // a write, a message or a command that names the review learns where it is,
  // a task or a withdrawal sent to a review session, by message or by a command
  // that launches or resumes one, starts or ends its rounds,
  // and such a command adds the session the job it printed runs as.
  // A nudge that went through starts its review session's nudging,
  // unless one it has not answered has, and a task or a withdrawal ends it.
  // A message that reached no session, as one to a name no session has, counts for nothing.
  // Look at the review sessions right after a call that may start or wake one,
  // a command or a message that names one,
  // and after the snapshot script, so that the pane follows the work at once.
  on('tool.call', { tool: ['Bash', 'SendMessage', 'Write', 'Edit'] }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined || ran.isError === true) return ran
    // The result's own `success` field, as the record repeats the call's summary further on
    if (e.tool === 'SendMessage' && /^"?\{\\?"success\\?":false\b/.test(JSON.stringify(ran.result ?? ''))) return ran
    const at = await $.clock.now()
    const named =
      e.tool === 'Bash' ? e.command : e.tool === 'SendMessage' ? String(e.message ?? '') : String(e.file_path ?? '')
    await learnReview($, named)
    // A name that two sessions share takes a ref, as `autoreview-rw-a [b1a663]`.
    const to = e.tool === 'SendMessage' ? String(e.to ?? '').replace(/ \[\w+\]$/, '') : ''
    if (e.tool === 'SendMessage') {
      const message = String(e.message ?? '').trim()
      const before = await floorOf($, to)
      await noteSent($, to, message, at)
      if (NUDGE.test(message)) await update($, nudged, all => (all[to] === undefined ? { ...all, [to]: at } : all))
      if (SENT.test(message) || WITHDRAWAL.test(message)) {
        await unnudge($, to)
        await unquiet($, to, before)
      }
    }
    if (e.tool === 'Bash' && LAUNCH.test(e.command)) {
      const name = e.command.match(LAUNCH_NAME)?.[1] ?? (await nameOf($, e.command.match(RESUMED)?.[1] ?? ''))
      // The prompt, as the command's last quoted argument that opens a task or a withdrawal
      const i = e.command.search(/'(?:Snapshots? |Withdraw snapshots? )/)
      if (name !== undefined && i >= 0) {
        const isNew = LAUNCH_NAME.test(e.command) && !RESUMED.test(e.command)
        const before = await floorOf($, name)
        // A new session's launch starts no round of this session's, while a resume's task may
        await noteSent($, name, e.command.slice(i + 1), at, isNew, undefined, isNew)
        await unnudge($, name)
        await unquiet($, name, before)
      }
      const job = JSON.stringify(ran.result ?? '').match(BACKGROUNDED)?.[1]
      if (name !== undefined && job !== undefined) await noteLaunched($, name, job, at)
    }
    if (e.tool === 'Bash' && /(?:autoreview|add-review)\/snapshot/.test(e.command)) {
      forgetTrees()
      void pollNow()
    }
    if (to.includes(INFIX) || (e.tool === 'Bash' && e.command.includes(INFIX))) {
      fastUntil = at + FAST_MS
      void pollNow()
    }
    return ran
  })

  // Keep the plan's usage from every measurement in this session's facts file,
  // which the engine takes after each turn and whenever a window moves a whole point,
  // whichever request moved it, since the windows are the account's.
  on('session.measure', async ($, e, next) => {
    const reading = readingOf(e.rateLimits, await $.clock.now())
    if (reading.windows.length > 0) {
      ;(await ownFacts($)).usage = reading
      keepFacts($)
      await takeUsage($).catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
    }
    return next(e)
  })

  // A message from a review session ends its nudging, as it answers a nudge once it goes on,
  // and one that opens with a result ends its round.
  on('session.receive', async ($, e, next) => {
    const from = e.agentId === undefined ? FROM.exec(e.text)?.[1] : undefined
    if (from !== undefined) {
      await unnudge($, from)
      const opened = e.text.indexOf('>', e.text.indexOf('<cross-session-message'))
      const body = e.text.slice(opened + 1).replace(/<\/cross-session-message>[\s\S]*$/, '').trim()
      if (RESULT_LINE.test(body)) await noteResult($, from, body, await $.clock.now())
    }
    return next(e)
  })

  // Remember a close by the user's hand, and only that: an unload closes it too.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await update($, closed, () => true)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const { reviewers, developer, snapshots, error, isPaused, weekLimit, fiveHourLimit } = await read($, board)
    const nudges = await read($, nudged)
    const nudgedAt = (one: Reviewer | undefined) => nudgedAtOf(one, nudges, isPaused)
    // How long a state has lasted, as " for 2h 12m", if it says since when
    const lasting = (since: number | undefined) => (since === undefined ? '' : ` for ${elapsedInTwoUnits(now - since)}`)
    // The plan's usage, a row per window that has a reading or a limit:
    // the share used, 0% once the window has reset since the reading, until a new one;
    // when it next resets, empty once it has reset; and the share at which the review pauses.
    // A window with a limit but no reading shows only that share.
    const readings = (await read($, usage)).windows
    const limitOf: Record<string, number | undefined> = { five_hour: fiveHourLimit, seven_day: weekLimit }
    const usageRows = Object.keys(WINDOWS).flatMap(kind => {
      const one = readings.find(reading => reading.kind === kind)
      const limit = limitOf[kind]
      if (one === undefined && limit === undefined) return []
      const hasReset = one?.resetsAt !== undefined && one.resetsAt <= now
      return [
        [
          WINDOWS[kind] ?? kind,
          one === undefined ? '' : `${hasReset ? 0 : Math.round(one.percentUsed)}%`,
          one?.resetsAt === undefined || hasReset ? '' : shortDateTime(one.resetsAt, now),
          limit === undefined ? '' : `${limit}%`,
        ],
      ]
    })
    // The window, a share such as 100%, a time such as 11-19 03:03, and a share such as 98%
    const usageLines = linesOf(
      [['window', 'used', 'resets', 'pause at'], ...usageRows],
      [{ width: 5 }, { isNumber: true, width: 4 }, { width: 11 }, { isNumber: true, width: 4 }],
    )
    const hasUsage = usageRows.length > 0
    // The tokens of the whole review: the developer's since it began, and the review sessions'
    const total = [developer?.tokens, ...reviewers.map(one => one.tokens)].reduce<Tokens>(
      (sum, one) => plus(sum, one),
      { input: 0, output: 0, cost: 0 },
    )
    // Tokens as input and output, or costs in their place,
    // as `/autoreview-tokens` and `/autoreview-dollars` set
    const inDollars = (await read($, unit)) === 'dollars'
    const tokenHeads = inDollars ? ['cost'] : ['in', 'out']
    const tokenCells = (tokens: Tokens | undefined) =>
      inDollars
        ? [tokens?.cost === undefined ? '' : costText(tokens.cost)]
        : tokens === undefined
          ? ['', '']
          : [tokensText(tokens.input), tokensText(tokens.output)]
    const tokenColumns = inDollars
      ? [{ isNumber: true, width: 5 }]
      : [
          { isNumber: true, width: 4 },
          { isNumber: true, width: 4 },
        ]
    // A line under a table's header, as wide as its widest row
    const ruleOf = (lines: string[]) => '─'.repeat(Math.max(0, ...lines.map(line => Array.from(line).length)))
    // The sessions as two tables.
    // The first gives each session as a whole, the developer, the fixing session, first,
    // with its review sessions drawn under it as a tree:
    // its model and effort, when it started,
    // how many agents work as it now, itself and its subagents, the findings that carry its letter,
    // how long all its rounds took, each from when its clock started to its result,
    // so counting any time it spent stuck or idle with its task out,
    // the tokens it and its subagents used since its facts file started, input and output,
    // or its whole cost, its history before its facts file included,
    // and how full its context window is,
    // and for the developer, the time its turns took and its tokens from when the review began,
    // or its cost from then, its whole cost when the review counts it from its start.
    // A review session's label in the sessions table,
    // as a branch of a tree under DEV, which started it, when DEV has a row
    const labelOf = (one: Reviewer, i: number) =>
      developer === undefined ? one.label : `${i === reviewers.length - 1 ? '└' : '├'}╴${one.label}`
    const sessionLines = linesOf(
      [
        ['name', 'model', 'effort', 'started', 'ags', 'found', 'time', ...tokenHeads, 'ctx'],
        ...(developer === undefined
          ? []
          : [
              [
                'DEV',
                developer.model ?? '',
                developer.effort ?? '',
                developer.startedAt !== undefined ? shortDateTime(developer.startedAt, now) : '',
                developer.agents !== undefined ? String(developer.agents) : '',
                '',
                developer.totalMs !== undefined ? elapsed(developer.totalMs) : '',
                ...tokenCells(developer.tokens),
                contextText(developer.context),
              ],
            ]),
        ...reviewers.map((one, i) => [
          labelOf(one, i),
          one.model ?? '',
          one.effort ?? '',
          one.startedAt !== undefined ? shortDateTime(one.startedAt, now) : '',
          one.agents !== undefined ? String(one.agents) : '',
          String(one.findings),
          one.totalMs !== undefined ? elapsed(one.totalMs) : '',
          ...tokenCells(one.tokens),
          contextText(one.context),
        ]),
        // The totals of the whole review, under the sessions:
        // the agents, the findings, the time and the tokens, input and output,
        // under `total` written across the four empty cells before them, as one cell
        [
          '',
          '',
          '',
          '',
          String(reviewers.reduce((sum, one) => sum + (one.agents ?? 0), developer?.agents ?? 0)),
          String(reviewers.reduce((sum, one) => sum + one.findings, 0)),
          elapsed(reviewers.reduce((sum, one) => sum + (one.totalMs ?? 0), developer?.totalMs ?? 0)),
          ...tokenCells(total),
          '',
        ],
      ],
      // The label, a model such as Sonnet 5.5, an effort such as medium,
      // a start such as 11-19 03:03, a count of agents to 999, the findings to 99999,
      // a duration such as 12m, token counts such as 1.2M,
      // and a share of the context window such as 34%, or its tokens
      [
        { width: 2 },
        { width: 10 },
        { width: 6 },
        { width: 11 },
        { isNumber: true, width: 3 },
        { isNumber: true, width: 5 },
        { isNumber: true, width: 4 },
        ...tokenColumns,
        { isNumber: true, width: 4 },
      ],
    )
    // The second gives each its round under way, else its last:
    // its number, the state it is in, as a phrase with how long or since when,
    // how long its last round took, how many new findings its last result gave, as found,
    // and the tokens of its round.
    // DEV's row, first, gives its reports as its rounds, what it does in the round under way,
    // as "fixing for 4m 10s" or "listening for 1h 05m",
    // and how long its last fixing took, from the first result of a round that found something
    // to its next report or a pause.
    const roundLines = linesOf(
      [
        ['name', '#', 'state', 'last', 'found', ...tokenHeads],
        ...(developer === undefined
          ? []
          : [
              [
                'DEV',
                developer.rounds !== undefined ? String(developer.rounds) : '',
                developer.state === undefined ? '' : `${developer.state}${lasting(developer.since)}`,
                developer.lastFixMs !== undefined ? elapsedInTwoUnits(developer.lastFixMs) : '',
                '',
                ...tokenCells(undefined),
              ],
            ]),
        ...reviewers.map(one => [
          one.label,
          String(one.rounds),
          // The state and its time: how long it has been on its task,
          // as "reviewing fully for 2h 12m",
          // or since this session first nudged it, as "nudging for 15m 04s";
          // busy with no task out, talking since it took up a message or the user's text,
          // as "talking for 1m 05s", else finishing its last task since it ended,
          // or since its background run's notice or hand-back had it finish anew,
          // as "finishing for 3m 12s";
          // when a pause took its task, as "paused at 19:02";
          // when it finished its last round, as "finished at 14:05"; else the state alone,
          // with waiting shown as blocked, as both wait on the user.
          nudgedAt(one) !== undefined
            ? `nudging${lasting(nudgedAt(one))}`
            : one.task !== undefined
              ? `${TASKS[one.task]}${lasting(one.since)}`
              : one.status === 'busy'
                ? `${one.isTalking ? 'talking' : 'finishing'}${lasting(one.since)}`
                : one.status === 'waiting'
                  ? 'blocked'
                  : one.pausedAt !== undefined
                    ? `paused at ${shortDateTime(one.pausedAt, now)}`
                    : one.status === 'idle' && one.lastRoundAt !== undefined
                      ? `finished at ${shortDateTime(one.lastRoundAt, now)}`
                      : one.status,
          one.lastRoundMs !== undefined ? elapsedInTwoUnits(one.lastRoundMs) : '',
          one.lastFound !== undefined ? String(one.lastFound) : '',
          ...tokenCells(one.roundTokens),
        ]),
      ],
      // The label, the round's number to 999, a state such as reviewing fully for 99d 23h,
      // a duration such as 99d 23h, the new findings to 99999,
      // and token counts such as 1.2M, or a cost such as $45.6
      [
        { width: 2 },
        { isNumber: true, width: 3 },
        { width: 27 },
        { isNumber: true, width: 7 },
        { isNumber: true, width: 5 },
        ...tokenColumns,
      ],
    )
    // The third gives each repository of the review, as the newest task names it:
    // its repo, by the name of the repository's main worktree's folder,
    // and the branch of its worktree, or the name of its folder when it is detached,
    // or when its worktree is gone, the name of its folder and gone,
    // its snapshot in the newest task, and whether the work there has changed since,
    // past any change the state file says has nothing new to review:
    // yes or no, wait while the pane first works that out,
    // error when git fails at it or the task named no worktree,
    // and nothing when the worktree is gone.
    // Its cells are cut to keep its rows within the pane:
    // the branch to the room left, and the repo too when the branch is down to 6 characters.
    // The room for the repo and the branch,
    // left by the gaps and the `snapshot` and `behind` columns
    const room = COLUMNS - 2 - (2 + 2 + 8 + 2 + 6)
    const longest = Math.max(...snapshots.map(one => (one.repo ?? '').length))
    const repoWidth = Math.max(4, Math.min(longest, room - 6))
    const branchWidth = Math.max(6, room - repoWidth)
    // By characters, as linesOf pads them, so that no cut splits a character of two UTF-16 units
    const cut = (text: string, width: number) => {
      const characters = Array.from(text)
      return characters.length > width ? `${characters.slice(0, width - 1).join('')}…` : text
    }
    const snapshotLines = linesOf(
      [
        ['repo', 'branch', 'snapshot', 'behind'],
        ...snapshots.map(one => [
          cut(one.repo ?? '', repoWidth),
          cut(one.isGone ? 'gone' : (one.branch ?? ''), branchWidth),
          one.commit.slice(0, 8),
          one.isGone
            ? ''
            : one.hasNewChanges === true
              ? 'yes'
              : one.hasNewChanges === false
                ? 'no'
                : one.isChecking
                  ? 'wait'
                  : 'error',
        ]),
      ],
      [{ width: 4 }, { width: 6 }, { width: 8 }, { width: 6 }],
    )
    // A round's row is bold while busy, waiting or blocked, or on its task,
    // yellow when nudging, red when failed, and gray otherwise.
    const styleOf = (one: Reviewer | undefined) => {
      const isWorking =
        one?.status === 'busy' || one?.status === 'waiting' || one?.status === 'blocked' || one?.task !== undefined
      const hasFailed = one?.status === 'failed'
      const isNudged = nudgedAt(one) !== undefined
      return {
        bold: isWorking || hasFailed || isNudged,
        dimColor: !isWorking && !hasFailed && !isNudged,
        color: hasFailed ? 'error' : isNudged ? 'warning' : undefined,
      } as const
    }
    // A snapshot's row is bold while it is behind the work there, as another round will follow,
    // red when git failed at telling, and gray otherwise, as a round's row is.
    const snapshotStyleOf = (one: Snapshot | undefined) => {
      const isShown = one !== undefined && one.isGone !== true
      const isBehind = isShown && one.hasNewChanges === true
      const hasFailed = isShown && !isBehind && one.hasNewChanges === undefined && one.isChecking !== true
      return {
        bold: isBehind || hasFailed,
        dimColor: !isBehind && !hasFailed,
        color: hasFailed ? 'error' : undefined,
      } as const
    }
    const hasRows = reviewers.length > 0
    // At least one session's row, besides the header and the totals
    const hasSessions = sessionLines.length > 2

    return (
      <Box flexDirection="column">
        <Text bold>AUTOREVIEW COCKPIT</Text>
        <Text> </Text>
        {hasUsage && <Text>{usageLines[0]}</Text>}
        {hasUsage && <Text dimColor>{ruleOf(usageLines)}</Text>}
        {hasUsage && usageLines.slice(1).map(line => <Text dimColor>{line}</Text>)}
        {hasUsage && <Text> </Text>}
        {hasUsage && <Text> </Text>}
        <Text>DEV AND REVIEWERS{isPaused ? ' (PAUSED)' : ''}</Text>
        <Text> </Text>
        {!hasSessions && <Text dimColor>none</Text>}
        {hasSessions && <Text>{sessionLines[0]}</Text>}
        {hasSessions && <Text dimColor>{ruleOf(sessionLines)}</Text>}
        {hasSessions &&
          sessionLines.slice(1, -1).map((line, i) => {
            // A review session running at another effort than it was launched with,
            // as when a resume left out its flags,
            // shows in yellow until its next resume puts its flags back.
            const one = reviewers[i - (developer === undefined ? 0 : 1)]
            const isOff =
              one?.launchEffort !== undefined && one.effort !== undefined && one.effort !== one.launchEffort
            return isOff ? <Text color="warning">{line}</Text> : <Text dimColor>{line}</Text>
          })}
        {hasSessions && <Text dimColor>{ruleOf(sessionLines)}</Text>}
        {hasSessions && <Text>{sessionLines.at(-1)?.replace(/^ {5}/, 'total')}</Text>}
        {hasRows && <Text> </Text>}
        {hasRows && <Text> </Text>}
        {hasRows && <Text>ROUNDS</Text>}
        {hasRows && <Text> </Text>}
        {hasRows && <Text>{roundLines[0]}</Text>}
        {hasRows && <Text dimColor>{ruleOf(roundLines)}</Text>}
        {hasRows &&
          roundLines.slice(1).map((line, i) => {
            // DEV's row is bold while it fixes, as a review session's is while on its task.
            const devRows = developer === undefined ? 0 : 1
            const style =
              i < devRows
                ? { bold: developer?.state === 'fixing', dimColor: developer?.state !== 'fixing', color: undefined }
                : styleOf(reviewers[i - devRows])
            return (
              <Text bold={style.bold} dimColor={style.dimColor} color={style.color}>
                {line}
              </Text>
            )
          })}
        {snapshots.length > 0 && <Text> </Text>}
        {snapshots.length > 0 && <Text> </Text>}
        {snapshots.length > 0 && <Text>REVIEW SNAPSHOTS</Text>}
        {snapshots.length > 0 && <Text> </Text>}
        {snapshots.length > 0 && <Text>{snapshotLines[0]}</Text>}
        {snapshots.length > 0 && <Text dimColor>{ruleOf(snapshotLines)}</Text>}
        {snapshots.length > 0 &&
          snapshotLines.slice(1).map((line, i) => {
            const style = snapshotStyleOf(snapshots[i])
            return (
              <Text bold={style.bold} dimColor={style.dimColor} color={style.color}>
                {line}
              </Text>
            )
          })}
        {error !== undefined && <Text> </Text>}
        {error !== undefined && (
          <Text color="error">
            Error: {error.text} since {shortDateTime(error.since, now)}
          </Text>
        )}
      </Box>
    )
  })
}
