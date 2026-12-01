import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Board, Context, Developer, Reviewer, Snapshot, Tokens, Usage } from '../types'

const PANE = 'reviewers'
const TITLE = 'Cockpit'
// The width the pane opens at, as a dock may be as narrow as 24 columns, which would wrap its rows:
// 2 columns past its longest row, 68 columns,
// a row of the snapshots table, whose branch is cut to fit, to 44 characters with a repo of 4,
// or a row of the sessions table, 68 columns at most, with its label column's header of 4
const COLUMNS = 70

// Change a tag when its value's fields change:
// it declines what an earlier version stored, which outlives a reload.
const board = atom({ plugin: 'reviewers', key: 'board' } as const, { reviewers: [], snapshots: [] } as Board, {
  shape: 'board-33',
})
const closed = atom({ plugin: 'reviewers', key: 'closed' } as const, false, { shape: 'closed-1' })
const usage = atom({ plugin: 'reviewers', key: 'usage' } as const, { at: 0, windows: [] } as Usage, {
  shape: 'usage-4',
})
const workDir = atom({ plugin: 'reviewers', key: 'workDir' } as const, '', { shape: 'work-dir-1' })

// The name the pane gives each usage window, in the pane's order
const WINDOWS: Record<string, string> = { five_hour: '5h', seven_day: 'week', spend_limit: 'spend' }

// A commit as git prints it, from an abbreviation to a full SHA-256 ID
const COMMIT = '[0-9a-f]{7,64}'
// The snapshots of a task, one per repository, as the autoreview skill lists them
const COMMITS = `${COMMIT}(?:, ${COMMIT})*`
// The opening of a task the autoreview skill hands a review session, with its snapshots
const opening = (commits: string) => `Snapshots? ${commits}: run /`
// A task by its opening line, which starts a prompt or a message from another session,
// and nothing that only quotes one:
// the snapshots and the skill it runs
const TASK = new RegExp(`(?:^|<cross-session-message[^>]*>\\s*)${opening(`(${COMMITS})`)}(code-review|check-fixes)`)
// The opening of a withdrawal of the tasks whose snapshots it names, one or several
const withdrawal = (commits: string) => `Withdraw snapshots? ${commits}\\.`
// A withdrawal by its opening line, as the autoreview skill sends one
const WITHDRAWAL = new RegExp(`(?:^|<cross-session-message[^>]*>\\s*)${withdrawal(`(${COMMITS})`)}`)
// A task the fixing session sent,
// as the opening of a message or of a launch's or a resume's prompt:
// the snapshots and the skill it runs
const SENT = new RegExp(`${opening(`(${COMMITS})`)}(code-review|check-fixes)`)
// A line of a task below its opening that names a repository's path and its snapshot,
// maybe as a list item, or as the last line of a command's quoted prompt
const PATH = new RegExp(`^(?:- )?(/[^\\n:]*): (${COMMIT})(?:'\\s*\\)?)?$`, 'gm')
// The transcript lines that may hold a task, a withdrawal or a result
const TASK_OR_RESULT = new RegExp(`${opening(COMMITS)}|${withdrawal(COMMITS)}|"name":"SendMessage"`)
// A line's time, and the opening of a line the engine writes as it queues a message for the session
const TIMESTAMP = /"timestamp":"([^"]+)"/
const QUEUED = '{"type":"queue-operation"'
// What a turn takes up as it starts or goes on, at once or queued while a turn runs:
// the user's text, a message, the notice of a background run,
// or a subagent's hand-back of its report.
// The engine writes a message and a hand-back as meta, as it does a reminder, which is no prompt.
const PROMPT = /"type":"user","message":\{"role":"user","content":"|"type":"queued_command","prompt":"/
const MESSAGE = /"(?:content|prompt)":"(?:Another Claude session sent a message:\\n)?<cross-session-message /
const NOTICE =
  /"(?:content|prompt)":"(?:Another Claude session sent a message:\\n)?(?:<task-notification>|<agent-message [^>]*>\\n\[Subagent hand-back\])/
const NOT_ITS_OWN = /"(?:isSidechain|isCompactSummary)":true/
// The model and the effort a transcript records for each request
const MODEL_OR_EFFORT = /"model":"(claude-[^"]*)"|"effort":"(low|medium|high|xhigh|max)"/g
// The ID of the message an assistant line holds a part of,
// as every line of it repeats it with its usage
const MESSAGE_ID = /"id":"(msg_[0-9A-Za-z]+)"/
// A result's first line names the autoreview skill, whatever the case,
// or the add-review skill, as one sent under the rules from before its rename does,
// and not as part of a session's name, which may hold it,
// as `autoreview-rw-a` or `autoreview-2-rw-a`
const RESULT = /\b(?:autoreview|add-review)\b(?!-)/i
// A finding's heading in a result, such as `### A12.`, or `## A12.` per the format-findings skill
const RESULT_HEADING = /^#{2,3} ([A-Z]\d+)\. /gm
// A subagent's ID, which a message to a subagent may name, unlike one to a session
const SUBAGENT = /^a[0-9a-f]{16}$/
// The infix of a review session's name, `<session name>-rw-<letter>`, per the autoreview skill
const INFIX = '-rw-'
const NAME = new RegExp(`${INFIX}[a-z]$`)

// The review file's lines that name sessions, in its header, per the review-file skill:
// the resume line of its fixing session and an Attach line per review session,
// which may break the line before "session", "from", the directory it was started in,
// "started", when it started, in local time, as `2026-11-24 13:47`,
// "effort", the level it was launched with, or "model"
const RESUME = /claude -r ([0-9a-f-]{36})/g
const ATTACH =
  /^Attach `([^`]+)`(?:,\s+session `([0-9a-f-]+)`)?(?:,\s+from `[^`]*`)?(?:,\s+started `([^`]+)`)?(?:,\s+effort `([a-z]+)`)?(?:,\s+model `[^`]*`)?:/gm
// The review file's findings, by the letter of their numbers, which is their review session's
const HEADING = /^### ([A-Z])\d+\./gm
// A checkout line of the review file's header, one per repository, with the directory it enters,
// also when reworded, as after a merge, and broken before its command
const CHECKOUT = /^Check out what was reviewed\b.*?(?:\n.*?)??`cd ([^`]+?)(?: && [^`]*)?`/gm
// The lines of the review file's header that give the share of the plan's weekly usage
// and of its 5-hour usage at which the review pauses, per the autoreview skill
const WEEK_LIMIT = /^The review pauses at (\d{1,3})% of the week's usage\.$/m
const FIVE_HOUR_LIMIT = /^The review pauses at (\d{1,3})% of the 5-hour window's usage\.$/m
// The lines that say the review is paused, and the one of them the 5-hour limit's pause writes
const PAUSED = /^Paused(?: at the 5-hour limit)?\.$/m
const PAUSED_AT_FIVE_HOURS = /^Paused at the 5-hour limit\.$/m
// The line that gives the snapshot of a change with nothing new to review,
// which went to no review session, as a commit per repository in the order of the checkout lines
const NOTHING_NEW = new RegExp(`^Nothing new to review at (\`${COMMIT}\`(?:, \`${COMMIT}\`)*)\\.$`, 'm')

// A row with a clock redraws every tick.
// Polls come every few seconds while a review session is busy, else rarely,
// and right after a command or a message that may start or wake one.
const TICK_MS = 1000
const POLL_MS = 3000
const IDLE_POLL_MS = 30000
// How long the fast polls go on after a launch or a message, before a new review session shows busy
const FAST_MS = 30000
// How long the list of a review session's transcript files stays cached,
// and how long a lookup that found no successor stays cached
const TRANSCRIPTS_MS = 60000
// What finds in a transcript the session it was copied from and when it began, as originOf has it:
// the time of the last prompt up to the line that first names its own session ID,
// and the last other session ID before that line, printing - for either one not found
const ORIGIN_AWK = [
  '/"type":"user"/ && match($0, /"timestamp":"[^"]*"/) { prompt = substr($0, RSTART + 13, RLENGTH - 14) }',
  '{',
  '  line = $0',
  '  while (match(line, /"session_id":"[0-9a-f-]*"/)) {',
  '    id = substr(line, RSTART + 14, RLENGTH - 15)',
  '    if (id == me) {',
  '      found = 1',
  '      exit',
  '    }',
  '    last = id',
  '    line = substr(line, RSTART + RLENGTH)',
  '  }',
  '}',
  'END { print (last == "" ? "-" : last), (found && prompt != "" ? prompt : "-") }',
].join('\n')
// How many times a session may go on under a new session ID and keep what came before:
// a fixing session its review file, a review session its rounds, time and tokens
const MAX_SUCCESSORS = 5
// How many main worktrees where fixing sessions found their review files all sessions keep
const MAX_FILE_ROOTS = 10
// How long a changed transcript's facts stay cached while its review session's status holds
const FACTS_MS = 15000
// How long the list of sessions stays cached while no session's status file changes,
// and for less time while a row is busy or waiting
const AGENTS_MS = 300000
const LIVE_AGENTS_MS = 30000
// How long a gap between polls means the machine slept, whose time counts as no quiet time
const AWAKE_MS = 120000
// How long a review session, busy or idle with its task out,
// goes without writing to its transcript or its subagents'
// before its row shows it nudging and this session gets a message, unless the review is paused,
// as it may be stuck, or only on a long command
const QUIET_MS = 600000
// How long after a notice that did not enter it goes again
const RETRY_MS = 60000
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
// How the pane and the nudges name a task
const TASKS: Record<Kind, string> = { reviewing: 'reviewing fully', verifying: 'verifying' }
// What a review session's transcript tells,
// with how many new findings its last result gave each letter
type Facts = Pick<
  Reviewer,
  'model' | 'effort' | 'rounds' | 'startedAt' | 'lastRoundAt' | 'lastRoundMs' | 'totalMs'
> & {
  task?: { kind: Kind; since: number }
  lastFound?: Record<string, number>
  // The newest task it got, withdrawn or not
  lastTask?: Sent
  // What it and its subagents spent, as a list of times and tokens, per Spend
  spent: number[]
  // The input tokens its last response was answered over, and the ID of the model it last ran
  context?: number
  modelId?: string
  // When a withdrawal took the last of its tasks out, until it gets another,
  // as a result frees no task while none is out
  withdrawnAt?: number
  // When it last took up a message or the user's text, past its last result or withdrawal,
  // as it then talks rather than finishes its task
  talkingSince?: number
}
// A task as sent: its snapshots, one per repository, when it was sent,
// and the path of each snapshot's worktree that it names, by the snapshot's commit
type Sent = { snapshots: string[]; at: number; pathOf: Record<string, string> }
// The tokens of a transcript's responses read so far:
// for each response done, its time, its input tokens, cache writes included, and its output tokens,
// three numbers in a row, and in each file, the response whose lines are being read,
// with its input tokens, cache reads included, as well, as two subagents write their files at once
type Spend = {
  spent: number[]
  reading: Record<string, { id: string; at: number; input: number; output: number; context: number }>
}
type Task = { snapshots: string[]; kind: Kind; at: number }
// What the lines of a transcript read so far tell:
// the tasks whose results have not come, less those withdrawn,
// when the task before the current one ended, by its result or its withdrawal,
// the results sent whose tool results have not come, by their tool uses' IDs,
// the highest number its results gave each letter, the time of its last line,
// the time of its last turn's last line: a prompt, a tool's result or a response,
// the tokens of its responses,
// the time at or before which it leaves lines out,
// as those that a copy repeats of the session it was copied from,
// or those a fork has from before its first turn,
// and the rest of the facts
type Tally = Omit<Facts, 'task' | 'spent'> & {
  pending: Task[]
  freedAt: number
  sends: { id: string; at: number; message: string }[]
  highest: Record<string, number>
  lastWriteAt?: number
  lastTurnAt?: number
  spend: Spend
  cutoff?: number
}
// The session a copy was copied from and when the copy began, in milliseconds since the epoch
type Copied = { origin?: string; since?: number }
type Part = {
  type?: string
  text?: string
  id?: string
  name?: string
  input?: { message?: unknown; to?: unknown }
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
}

// Return the parts of a message's content, a string or a list of parts.
function partsOf(content: unknown): Part[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
}

function textOf(content: unknown): string {
  return partsOf(content)
    .map(part => part.text ?? '')
    .join('')
}

// Whether a task names a commit among its snapshots, either of the two maybe abbreviated
function holds(task: Task, commit: string): boolean {
  return isSameCommit(task.snapshots, commit)
}

// Whether a list of commits holds a commit, either of the two maybe abbreviated
function isSameCommit(commits: string[], commit: string): boolean {
  return commits.some(one => one.startsWith(commit) || commit.startsWith(one))
}

// Add the tokens of a line of a transcript file to a spend, when it is a line of a response,
// and return the input tokens that response was answered over, cache reads included.
// Every line of a response repeats its usage,
// so a response counts once, when the next one in its file starts.
// A line's own usage and time come after its content, so take the last of each,
// past any that a tool's input in it holds.
function addSpend(spend: Spend, line: string, file = ''): number | undefined {
  if (!line.includes('"type":"assistant"')) return undefined
  const usage = line.slice(line.lastIndexOf('"usage":{'))
  const id = MESSAGE_ID.exec(line)?.[1]
  const stamp = line.slice(line.lastIndexOf('"timestamp":"')).match(TIMESTAMP)?.[1]
  const count = (name: string) => Number(usage.match(new RegExp(`"${name}":(\\d+)`))?.[1] ?? 0)
  if (!usage.startsWith('"usage":{') || id === undefined || stamp === undefined) return undefined
  const input = count('input_tokens') + count('cache_creation_input_tokens')
  const message = {
    id,
    at: Date.parse(stamp) || 0,
    input,
    output: count('output_tokens'),
    context: input + count('cache_read_input_tokens'),
  }
  const done = spend.reading[file]
  if (done !== undefined && done.id !== id) spend.spent.push(done.at, done.input, done.output)
  spend.reading[file] = message
  return message.context
}

// Return the times and tokens of a spend's responses, those being read included.
function spentOf(spend: Spend): number[] {
  return [...spend.spent, ...Object.values(spend.reading).flatMap(one => [one.at, one.input, one.output])]
}

// Return the tokens of the responses that came from a time on, up to another, both included.
function tokensIn(spent: number[], from = 0, to = Infinity): Tokens {
  const tokens = { input: 0, output: 0 }
  for (let i = 0; i + 2 < spent.length; i += 3) {
    const at = spent[i] ?? 0
    if (at < from || at > to) continue
    tokens.input += spent[i + 1] ?? 0
    tokens.output += spent[i + 2] ?? 0
  }
  return tokens
}

// Return the task a tool use of the fixing session sends, if any:
// a message whose opening is a task's,
// or a command that launches or resumes a review session with a task as its prompt.
function sentBy(part: Part, at: number): Sent | undefined {
  if (part.type !== 'tool_use') return undefined
  const input = part.input as { message?: unknown; command?: unknown } | undefined
  const text =
    part.name === 'SendMessage'
      ? String(input?.message ?? '')
      : part.name === 'Bash' && /\bclaude\b[^\n]*--bg\b/.test(String(input?.command ?? ''))
        ? String(input?.command ?? '')
        : ''
  const [, listed] = (part.name === 'SendMessage' ? text.match(TASK) : text.match(SENT)) ?? []
  if (listed === undefined) return undefined
  const pathOf: Record<string, string> = {}
  for (const [, path = '', commit = ''] of text.matchAll(PATH)) pathOf[commit] = path
  return { snapshots: listed.split(/, /), at, pathOf }
}

// Add what the complete lines of a review session's transcript tell to a tally:
// the model and the effort of its requests,
// the tasks the fixing session sent, as a prompt, a message, or a message queued mid-turn,
// and the results it sent back,
// whose first line names the autoreview skill and the task's snapshots, or one of them.
// A task that comes again before its result, as when a resume repeats it, counts once:
// one that names the same snapshots,
// as tasks in a row share those of the repositories that kept theirs.
// A result frees the oldest task that holds every snapshot it names, and every older one,
// else, as when it names the snapshots of two tasks, up to the newest task that holds the most,
// since a review session does its tasks in order,
// once its tool result says the send went through,
// as a send to a name no session has, such as the fixing session's old one, frees nothing.
// A withdrawal drops the tasks all of whose snapshots it names, which then count as no round.
// A message to a subagent's ID is no result,
// and the rules keep any other message from opening like one.
// Every response adds its tokens, and one of the session's own,
// not of a subagent whose lines it holds, tells how full its context window is.
function tally(sum: Tally, lines: string[]): void {
  for (const line of lines) {
    // The time of the session's last line,
    // less one the engine queued for it, as a message on its way
    const [, stamp] = line.startsWith(QUEUED) ? [] : (line.match(TIMESTAMP) ?? [])
    if (stamp !== undefined && sum.cutoff !== undefined && (Date.parse(stamp) || 0) <= sum.cutoff) continue
    if (stamp !== undefined) sum.lastWriteAt = Math.max(sum.lastWriteAt ?? 0, Date.parse(stamp) || 0)
    if (stamp !== undefined && (line.includes('"type":"user"') || line.includes('"type":"assistant"'))) {
      sum.lastTurnAt = Math.max(sum.lastTurnAt ?? 0, Date.parse(stamp) || 0)
    }
    // A message or the user's text makes it talk, past the task it last ended,
    // and the notice or hand-back of its own background run has it finish that task.
    if (stamp !== undefined && PROMPT.test(line) && !NOT_ITS_OWN.test(line)) {
      if (NOTICE.test(line)) sum.talkingSince = undefined
      else if (MESSAGE.test(line) || !line.includes('"isMeta":true')) sum.talkingSince = Date.parse(stamp) || 0
    }
    const context = addSpend(sum.spend, line)
    if (context !== undefined && !line.includes('"isSidechain":true')) sum.context = context
    for (const [, model, effort] of line.matchAll(MODEL_OR_EFFORT)) {
      if (model !== undefined) sum.model = model
      if (effort !== undefined) sum.effort = effort
    }
    // The tool result of a result sent, which names its tool use's ID
    const isSent = sum.sends.some(send => line.includes(send.id))
    if (!isSent && !TASK_OR_RESULT.test(line)) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    // A compaction summary quotes the tasks, so it is no task.
    if (entry.isSidechain || entry.isCompactSummary) continue
    const at = Date.parse(entry.timestamp)
    if (entry.type === 'assistant') {
      for (const part of partsOf(entry.message?.content)) {
        if (part.type !== 'tool_use' || part.name !== 'SendMessage') continue
        if (SUBAGENT.test(String(part.input?.to ?? ''))) continue
        const message = String(part.input?.message ?? '')
        if (part.id !== undefined && RESULT.test(message.split('\n')[0] ?? '')) sum.sends.push({ id: part.id, at, message })
      }
      continue
    }
    if (isSent && entry.type === 'user') {
      for (const part of partsOf(entry.message?.content)) {
        const k = part.type === 'tool_result' ? sum.sends.findIndex(send => send.id === part.tool_use_id) : -1
        const [send] = k < 0 ? [] : sum.sends.splice(k, 1)
        if (send === undefined || part.is_error === true || /"success":\s*false/.test(textOf(part.content))) continue
        const first = send.message.split('\n')[0] ?? ''
        // Of the commits it names, those no pending task holds, as the start of a range,
        // count for none.
        const named = (first.match(new RegExp(COMMIT, 'g')) ?? []).filter(one =>
          sum.pending.some(task => holds(task, one)),
        )
        let i = sum.pending.findIndex(task => named.length > 0 && named.every(one => holds(task, one)))
        if (i < 0) {
          const counts = sum.pending.map(task => named.filter(one => holds(task, one)).length)
          const most = Math.max(0, ...counts)
          i = most > 0 ? counts.lastIndexOf(most) : -1
        }
        if (i < 0) continue
        sum.lastRoundAt = send.at
        // The round ran from when its clock started, as the pane shows it, to the result.
        sum.lastRoundMs = send.at - Math.max(sum.pending[0]?.at ?? send.at, sum.freedAt)
        sum.totalMs = (sum.totalMs ?? 0) + sum.lastRoundMs
        sum.pending.splice(0, i + 1)
        sum.freedAt = send.at
        // A finding is new when its number passes the highest that earlier results gave its letter.
        const highest = { ...sum.highest }
        const found: Record<string, number> = {}
        for (const id of new Set([...send.message.matchAll(RESULT_HEADING)].map(([, id]) => id ?? ''))) {
          const letter = id.slice(0, 1)
          const number = Number(id.slice(1))
          if (number > (sum.highest[letter] ?? 0)) found[letter] = (found[letter] ?? 0) + 1
          highest[letter] = Math.max(highest[letter] ?? 0, number)
        }
        sum.highest = highest
        sum.lastFound = found
      }
      continue
    }
    const text =
      entry.type === 'attachment' && entry.attachment?.type === 'queued_command'
        ? textOf(entry.attachment.prompt)
        : entry.type === 'user'
          ? textOf(entry.message?.content)
          : ''
    // The skill text that follows a task may repeat it in its arguments.
    if (text.startsWith('Base directory for this skill:')) continue
    const [, withdrawnList] = text.match(WITHDRAWAL) ?? []
    if (withdrawnList !== undefined) {
      const withdrawn = withdrawnList.split(/, /)
      const isWithdrawn = (task: Task) =>
        task.snapshots.every(snapshot => withdrawn.some(one => snapshot.startsWith(one) || one.startsWith(snapshot)))
      const kept = sum.pending.filter(task => !isWithdrawn(task))
      // The task under way ends with its withdrawal, and the next one starts then, as on a result.
      if (sum.pending[0] !== undefined && isWithdrawn(sum.pending[0])) sum.freedAt = at
      if (kept.length === 0 && sum.pending.length > 0) sum.withdrawnAt = at
      sum.rounds -= sum.pending.length - kept.length
      sum.pending = kept
      continue
    }
    const [, listed, skill] = text.match(TASK) ?? []
    if (listed === undefined) continue
    const snapshots = listed.split(/, /)
    const pathOf: Record<string, string> = {}
    for (const [, path = '', commit = ''] of text.matchAll(PATH)) pathOf[commit] = path
    sum.lastTask = { snapshots, at, pathOf }
    const kind: Kind = skill === 'code-review' ? 'reviewing' : 'verifying'
    const isSame = (task: Task) =>
      task.kind === kind &&
      task.snapshots.length === snapshots.length &&
      snapshots.every(one => holds(task, one))
    if (sum.pending.some(isSame)) continue
    sum.startedAt ??= at
    sum.withdrawnAt = undefined
    sum.pending.push({ snapshots, kind, at })
    sum.rounds += 1
  }
}

// Return the facts a tally tells, with its oldest task,
// timed from when it arrived or the task before it ended, whichever is later,
// and the times and tokens of its responses and of those its subagents' lines told.
function factsOf(
  { pending, freedAt, sends, highest, lastWriteAt, lastTurnAt, spend, cutoff, talkingSince, ...facts }: Tally,
  subagents: Spend,
): Facts {
  const oldest = pending[0]
  return {
    ...facts,
    ...(talkingSince !== undefined && talkingSince > freedAt && { talkingSince }),
    spent: [...spentOf(spend), ...spentOf(subagents)],
    task: oldest && { kind: oldest.kind, since: Math.max(oldest.at, freedAt) },
  }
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

// Return how full a context window is, in whole percent when its window is known, as `34%`,
// else in tokens, as `143k`.
function contextText(context: Context | undefined): string {
  if (context === undefined) return ''
  return context.percent !== undefined ? `${context.percent}%` : tokensText(context.tokens)
}

// Return when to tell next of a review session quiet since a given time, if it is due now,
// by when it was last told of: once it is quiet for QUIET_MS, then each time that time doubles
function quietNotice(
  told: { quietSince: number; due: number } | undefined,
  quietSince: number,
  now: number,
): { quietSince: number; due: number } | undefined {
  const due = told?.quietSince === quietSince ? told.due : QUIET_MS
  const quiet = now - quietSince
  return quiet < due ? undefined : { quietSince, due: 2 * quiet }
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

// The file where every session shares its newest reading of the plan's usage,
// since a session reads it only from its own responses,
// and the windows are the account's, whatever the model:
// so the pane stays current while the review sessions work and this session waits.
// Its name holds the layout's shape, so that another version of the plugin keeps its own.
let usageFile = ''

// Tell whether a value read from the shared file is a reading of this layout.
function isReading(value: unknown): value is Usage {
  const reading = value as Usage | undefined
  return (
    typeof reading?.at === 'number' &&
    Array.isArray(reading.windows) &&
    reading.windows.every(one => typeof one?.kind === 'string' && typeof one?.percentUsed === 'number')
  )
}

// Take the newest reading of the plan's usage:
// this session's own, which it shares when newer, else the one any session shared last.
async function takeUsage($: EngineInterface, own?: Usage): Promise<void> {
  if (usageFile === '') return
  let shared: Usage | undefined
  try {
    const parsed: unknown = JSON.parse(await $.fs.read(usageFile))
    if (isReading(parsed)) shared = parsed
  } catch {
    // No session has shared a reading yet.
  }
  const mine = own && own.windows.length > 0 ? own : undefined
  if (mine && (!shared || mine.at > shared.at)) {
    // Write a file of this session's own and rename it over the shared one,
    // so that no session reads the shared one half written.
    // A failure costs the sharing alone, and the file of this session's own goes.
    const written = `${usageFile}.${await $.session.id()}`
    let isMoved = false
    try {
      await $.fs.write(written, JSON.stringify(mine))
      isMoved = (await $.process.run(['mv', written, usageFile])).exitCode === 0
    } catch {
      // The shared file stays as it was.
    } finally {
      if (!isMoved) await $.process.run(['rm', written]).catch(() => undefined)
    }
    shared = mine
  }
  const last = await read($, usage)
  const newest = shared && shared.at > last.at ? shared : last
  if (newest !== last) await update($, usage, () => newest)
}

// The store's key for the directory of this session's work, which a resume keeps
async function workKey($: EngineInterface): Promise<string> {
  return `workDir:${await $.session.id()}`
}

// Keep the directory where the work is, in the state for a reload and in the store for a resume.
async function keepWorkDir($: EngineInterface, dir: string): Promise<void> {
  await update($, workDir, () => dir)
  await $.store.set(await workKey($), dir).catch(() => undefined)
}

// Return how many bytes a text takes in UTF-8.
function bytesOf(text: string): number {
  return new TextEncoder().encode(text).length
}

// Return a share a header line gives, 0 included, or undefined when it gives none.
function shareOf(share: string | undefined): number | undefined {
  return share === undefined ? undefined : Number(share)
}

// Return the end of a text that ends a line, up to 200 characters,
// enough to tell that line from the others of a transcript, where each holds IDs and a time.
function endOf(text: string): string {
  const end = text.slice(-200)
  // Leave out half of a character that the cut split.
  return /^[\uDC00-\uDFFF]/.test(end) ? end.slice(1) : end
}

export const register: Register = on => {
  // Ask for the review sessions now, once the session has started.
  let pollNow: () => Promise<void> = async () => {}
  // Poll fast until then, in milliseconds since the epoch, after a launch or a message.
  let fastUntil = 0

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // When this handler started, as on a reload, to tell the records written before it
    const handlerStartedAt = await $.clock.now()

    // The command that shows the Cockpit, named after the autoreview skill,
    // as the engine refuses a name that a skill or a built-in takes;
    // one it refuses goes without, rather than stop the start, and the poll with it.
    await $.command
      .register({
        name: 'autoreview-cockpit',
        description: 'Show the Autoreview Cockpit: the plan\'s usage, this session and its review sessions',
      })
      .catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))

    // A pane keeps the width it was opened with until it is opened again, which sets it anew,
    // and a reload leaves it open, so open it again in place, as after a change to COLUMNS.
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
      await $.ui.open({ id: PANE, title: TITLE, columns: COLUMNS })
    }

    const home = (await $.env.get('HOME')) ?? ''
    usageFile = `${home}/.claude/reviewers-usage-4.json`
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

    // Run a command and resolve all it prints, which may pass the 4 MiB that `run` keeps,
    // or undefined on failure.
    const output = async (argv: string[]): Promise<string | undefined> => {
      try {
        const child = $.process.spawn({ argv })
        let out = ''
        for (;;) {
          const step = await child.next()
          if (step.done) return step.value.code === 0 ? out : undefined
          if (step.value.stream === 'stdout') out += step.value.text
        }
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
    // Forget the cached trees of the work, so that the next poll builds them again.
    const forgetTree = () => {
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

    // What the review files tell, each cached until its size or time changes, with its path:
    // the sessions their headers name, the count of their findings by letter,
    // whether the review is paused, and whether at the 5-hour limit,
    // the shares of the weekly and 5-hour usage at which it pauses,
    // the directories of the reviewed repositories,
    // and the snapshots of a change with nothing new to review
    type Parsed = {
      path: string
      size: number
      mtimeMs: number
      ids: string[]
      attached: { name: string; sessionId?: string; startedAt?: number; effort?: string }[]
      findings: Record<string, number>
      isPaused: boolean
      isPausedAtFiveHours: boolean
      weekLimit?: number
      fiveHourLimit?: number
      repos: string[]
      nothingNewAt: string[]
    }
    const files = new Map<string, Parsed>()
    // The directory where the work is, as the state keeps it, else the store, which a resume keeps,
    // as an in-process one empties the state without a session start;
    // empty when neither keeps one, or when it is gone, as a merged worktree is
    const workDirNow = async (): Promise<string> => {
      let dir = await read($, workDir)
      if (dir === '') {
        const stored = await $.store.get(await workKey($)).catch(() => undefined)
        if (typeof stored !== 'string' || stored === '') return ''
        dir = stored
        await update($, workDir, () => stored)
      }
      return (await $.fs.stat(dir).then(
        () => true,
        () => false,
      ))
        ? dir
        : ''
    }
    // Follow where the snapshot script last ran for this session, as it records on every run,
    // whenever the record changes, however the script ran, as by a quoted path or in a subshell,
    // and build the tree again, which may now build where it failed before.
    // The store keeps the time of the record last followed,
    // so that a reload or a resume leaves alone where the session went since, as into a worktree;
    // with none kept, a record written before this handler started, as before a reload,
    // counts as followed for a session that has a work directory,
    // as one kept before the store had these times, since that directory may be newer.
    let followed: { id: string; mtimeMs?: number } | undefined
    const followRecord = async (): Promise<void> => {
      const id = await $.session.id()
      if (followed?.id !== id) {
        const stored = await $.store.get(`workRecord:${id}`).catch(() => undefined)
        followed = { id, mtimeMs: typeof stored === 'number' ? stored : undefined }
      }
      const path = `${home}/.claude/reviewers-work/${id}`
      const stat = await $.fs.stat(path).catch(() => undefined)
      if (stat === undefined || stat.mtimeMs === followed.mtimeMs) return
      const isFirst = followed.mtimeMs === undefined
      followed = { id, mtimeMs: stat.mtimeMs }
      await $.store.set(`workRecord:${id}`, stat.mtimeMs).catch(() => undefined)
      if (isFirst && stat.mtimeMs < handlerStartedAt && (await workDirNow()) !== '') return
      forgetTree()
      const recorded = (await $.fs.read(path).catch(() => '')).trim()
      if (recorded !== '') await keepWorkDir($, recorded)
    }
    // Where the work was for the latest session that has one,
    // of those that went on in this one from one whose ID the review file still names,
    // as the store keeps it, else as the snapshot script recorded it, kept for this session too;
    // empty when none of them has one that still exists
    const workDirBefore = async (file: Parsed, now: number): Promise<string> => {
      const id = await $.session.id()
      for (const one of file.ids) {
        // The sessions from the named one up to this one, the latest first
        const chain: string[] = []
        let at: string | undefined = one
        for (let step = 0; at !== undefined && at !== id && step <= MAX_SUCCESSORS; step += 1) {
          chain.unshift(at)
          at = await successorOf(at, now)
        }
        if (at !== id) continue
        for (const before of chain) {
          const stored = await $.store.get(`workDir:${before}`).catch(() => undefined)
          const recorded = await $.fs.read(`${home}/.claude/reviewers-work/${before}`).catch(() => '')
          for (const dir of [typeof stored === 'string' ? stored : '', recorded.trim()]) {
            if (dir === '' || !(await $.fs.stat(dir).then(() => true, () => false))) continue
            await keepWorkDir($, dir)
            return dir
          }
        }
      }
      return ''
    }
    // The main worktree of a directory's repository, cached for the last directory asked,
    // the work's on every poll
    let main: { dir: string; root: string } | undefined
    const mainOf = async (dir: string): Promise<string | undefined> => {
      if (main?.dir === dir) return main.root
      const common = await run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir })
      if (common === undefined) return undefined
      // As git worktree list prints it: the folder of a .git folder,
      // else the git folder itself, as of a bare repository, a submodule or a separate git folder
      main = { dir, root: common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : common }
      return main.root
    }
    // Where the review file of several repositories lives for each session, cached once found:
    // the directory it was started in, as the first records of its transcript hold it,
    // or that directory's main worktree
    const startDirs = new Map<string, string>()
    const startDirOf = async (sessionId: string): Promise<string | undefined> => {
      const known = startDirs.get(sessionId)
      if (known !== undefined) return known
      const script =
        'f=$(ls -t "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1) && head -n 50 "$f" | grep -m 1 -o \'"cwd":"[^"]*"\''
      const found = (await run(['sh', '-c', script, 'sh', sessionId]))?.match(/"cwd":"([^"]*)"/)?.[1]
      if (found === undefined) return undefined
      const root = (await mainOf(found)) ?? found
      startDirs.set(sessionId, root)
      return root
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
    // The main worktree where this session's review file was last found,
    // with the session it was for, kept in the store for a resume,
    // so that the file is still found while the work and the shell are outside its repository
    let fileRoot: { id: string; root?: string } | undefined
    // Find this session's review file in the main worktree of the work, else of the session,
    // else in the directory it was started in, or that directory's main worktree,
    // else where it was last found, else where any session last found its own,
    // as a session that went on under a new ID,
    // a new process whose store holds nothing under that ID, may have no other root that holds it
    const reviewFile = async (dir: string): Promise<Parsed | undefined> => {
      const id = await $.session.id()
      // An in-process /resume keeps this handler's variables for another session.
      if (fileRoot?.id !== id) {
        const stored = await $.store.get(`fileRoot:${id}`).catch(() => undefined)
        fileRoot = { id, root: typeof stored === 'string' && stored !== '' ? stored : undefined }
      }
      const shared = await $.store.get('fileRoots').catch(() => undefined)
      const anyRoots = Array.isArray(shared) ? shared.filter((one): one is string => typeof one === 'string') : []
      const start = await startDirOf(id)
      const roots = [
        dir === '' ? undefined : await mainOf(dir),
        (await $.session.repo())?.root,
        start,
        fileRoot.root,
        ...anyRoots,
      ]
      for (const root of new Set(roots)) {
        if (root === undefined) continue
        const file = await reviewFileIn(root)
        if (!file) continue
        if (root !== fileRoot.root) {
          fileRoot = { id, root }
          await $.store.set(`fileRoot:${id}`, root).catch(() => undefined)
        }
        // Add a root the list lacks, and leave the order of those it holds alone,
        // so that two fixing sessions in different repositories do not rewrite it on every poll.
        if (!anyRoots.includes(root)) {
          const kept = [root, ...anyRoots].slice(0, MAX_FILE_ROOTS)
          await $.store.set('fileRoots', kept).catch(() => undefined)
        }
        return file
      }
      return undefined
    }
    // Find this session's review file in a main worktree,
    // the newest file in its review folder whose header's resume line names this session
    // and which has Attach lines, as only the autoreview skill's file has,
    // else the newest whose resume line names a session that went on in this one.
    const reviewFileIn = async (root: string): Promise<Parsed | undefined> => {
      const folder = `${root}/.claude/reviews`
      const id = await $.session.id()
      let entries
      try {
        entries = await $.fs.list(folder)
      } catch {
        return undefined
      }
      const present = new Set<string>()
      // The files of the autoreview skill, which alone have Attach lines
      const added: Parsed[] = []
      for (const entry of entries) {
        if (entry.kind !== 'file' || !entry.name.endsWith('.review')) continue
        const path = `${folder}/${entry.name}`
        present.add(path)
        let file = files.get(path)
        if (!file || file.size !== entry.size || file.mtimeMs !== entry.mtimeMs) {
          let text
          try {
            text = await $.fs.read(path)
          } catch {
            continue
          }
          // The header ends at the first finding, which may quote a resume or an Attach line.
          const end = text.search(/^### /m)
          const header = end < 0 ? text : text.slice(0, end)
          const findings: Record<string, number> = {}
          for (const [, letter = ''] of text.matchAll(HEADING)) findings[letter] = (findings[letter] ?? 0) + 1
          file = {
            path,
            size: entry.size,
            mtimeMs: entry.mtimeMs,
            ids: [...header.matchAll(RESUME)].map(([, one = '']) => one),
            attached: [...header.matchAll(ATTACH)].map(([, name = '', sessionId, started, effort]) => {
              const startedAt = started === undefined ? Number.NaN : Date.parse(started.replace(' ', 'T'))
              return {
                name,
                sessionId,
                ...(Number.isFinite(startedAt) && { startedAt }),
                ...(effort !== undefined && { effort }),
              }
            }),
            findings,
            // As the autoreview skill writes it while the review is paused
            isPaused: PAUSED.test(header),
            isPausedAtFiveHours: PAUSED_AT_FIVE_HOURS.test(header),
            weekLimit: shareOf(WEEK_LIMIT.exec(header)?.[1]),
            fiveHourLimit: shareOf(FIVE_HOUR_LIMIT.exec(header)?.[1]),
            repos: [...header.matchAll(CHECKOUT)].map(([, dir = '']) => dir),
            nothingNewAt: [...(NOTHING_NEW.exec(header)?.[1] ?? '').matchAll(/[0-9a-f]+/g)].map(([one]) => one),
          }
          files.set(path, file)
        }
        if (file.attached.length > 0) added.push(file)
      }
      for (const path of files.keys()) if (path.startsWith(`${folder}/`) && !present.has(path)) files.delete(path)
      const newestOf = (list: Parsed[]) =>
        list.reduce<Parsed | undefined>((one, file) => (!one || file.mtimeMs > one.mtimeMs ? file : one), undefined)
      const named = newestOf(added.filter(file => file.ids.includes(id)))
      if (named) return named
      // A conversation that went on under a new session ID leaves its resume line on the old one.
      const now = await $.clock.now()
      const led: Parsed[] = []
      for (const file of added) {
        for (const one of file.ids) {
          if (await leadsTo(one, id, now)) {
            led.push(file)
            break
          }
        }
      }
      return newestOf(led)
    }
    // The session each session went on in, as the last records of its transcript say,
    // as after the user leaves a terminal session for the agents view:
    // cached once found, and looked for again after TRANSCRIPTS_MS as long as there is none,
    // until this session has run for two of them,
    // since a conversation goes on in a new session only as that session starts
    const successors = new Map<string, { successor?: string; at: number }>()
    // When this handler first saw each session ID, by its own clock
    const firstSeen = new Map<string, number>()
    const successorOf = async (sessionId: string, now: number): Promise<string | undefined> => {
      const known = successors.get(sessionId)
      const id = await $.session.id()
      const seen = firstSeen.get(id) ?? now
      firstSeen.set(id, seen)
      const isSettled = now - seen > 2 * TRANSCRIPTS_MS
      if (known && (known.successor !== undefined || isSettled || now - known.at < TRANSCRIPTS_MS)) {
        return known.successor
      }
      const script =
        'f=$(ls -t "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1) && tail -n 20 "$f" | grep -F \'"continued-in"\''
      const tail = await run(['sh', '-c', script, 'sh', sessionId])
      let successor: string | undefined
      for (const line of tail?.split('\n') ?? []) {
        try {
          const entry = JSON.parse(line)
          if (entry.type === 'continued-in' && typeof entry.continuedInSessionId === 'string') {
            successor = entry.continuedInSessionId
          }
        } catch {
          // A line cut by the tail, or no JSON at all
        }
      }
      successors.set(sessionId, { successor, at: now })
      return successor
    }
    // Whether a session is this one, or went on in it within a few steps
    const leadsTo = async (sessionId: string, id: string, now: number): Promise<boolean> => {
      let at: string | undefined = sessionId
      for (let step = 0; at !== undefined && step <= MAX_SUCCESSORS; step += 1) {
        if (at === id) return true
        at = await successorOf(at, now)
      }
      return false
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

    // Transcript files read on from where the last read ended,
    // with the sum of what their lines told:
    // the files, the oldest first, and when they were listed,
    // how many bytes of each were read, up to the end of its last complete line,
    // the end of that line, and each file's size then,
    // their sizes and times as one stamp, and when they were read
    type Followed<S> = {
      paths: string[]
      listedAt: number
      offsets: number[]
      ends: string[]
      sizes: number[]
      stamp: string
      readAt: number
      sum: S
    }
    // What lines tell: a sum that starts empty, a copy of one,
    // and how complete lines of a file add to it
    type Reader<S> = { init: () => S; copy: (sum: S) => S; add: (sum: S, lines: string[], file: string) => void }
    const fresh = <S,>(paths: string[], now: number, reader: Reader<S>): Followed<S> => ({
      paths,
      listedAt: now,
      offsets: paths.map(() => 0),
      ends: paths.map(() => ''),
      sizes: paths.map(() => 0),
      stamp: '',
      readAt: 0,
      sum: reader.init(),
    })
    // Read on in the files that a shell script lists, the oldest first, given a session ID.
    // Claude Code moves a session's transcript to the project folder of its new directory,
    // as when it enters or leaves a worktree,
    // so the list is cached for a minute, or until a file is gone,
    // and not at all while there is none when `isNoneOdd`, as for a session's own transcript;
    // a list that only gains files, as a session's subagents' does,
    // keeps what was read of the others.
    // Each file is read from the byte where the last read ended, the end of its last complete line,
    // unless the entry it holds after listing is throttled;
    // a new entry, as after a file moved, never is.
    const follow = async <S,>(
      cache: Map<string, Followed<S>>,
      sessionId: string,
      script: string,
      isNoneOdd: boolean,
      reader: Reader<S>,
      now: number,
      isThrottled: (entry: Followed<S>) => boolean,
    ): Promise<Followed<S>> => {
      let cached = cache.get(sessionId)
      const stat = async (paths: string[]) =>
        Promise.all(
          paths.map(path =>
            $.fs.stat(path).then(
              ({ size, mtimeMs }) => ({ size, mtimeMs }),
              () => undefined,
            ),
          ),
        )
      let stats = cached ? await stat(cached.paths) : []
      if (
        !cached ||
        (isNoneOdd && cached.paths.length === 0) ||
        now - cached.listedAt >= TRANSCRIPTS_MS ||
        stats.includes(undefined)
      ) {
        const listed = await run(['sh', '-c', script, 'sh', sessionId])
        const paths = listed?.split('\n').filter(Boolean) ?? []
        const from = cached
        if (!from) cached = fresh(paths, now, reader)
        else if (listed === undefined || paths.join('\n') === from.paths.join('\n')) cached = { ...from, listedAt: now }
        else if (from.paths.every(path => paths.includes(path))) {
          const was = (path: string) => from.paths.indexOf(path)
          cached = {
            ...from,
            paths,
            listedAt: now,
            offsets: paths.map(path => from.offsets[was(path)] ?? 0),
            ends: paths.map(path => from.ends[was(path)] ?? ''),
            sizes: paths.map(path => from.sizes[was(path)] ?? 0),
            stamp: '',
          }
        } else cached = fresh(paths, now, reader)
        cache.set(sessionId, cached)
        stats = await stat(cached.paths)
      }
      const stamp = stats.map(one => one && `${one.size}:${one.mtimeMs}`).join(' ')
      if (cached.paths.length > 0 && stats.every(Boolean) && stamp !== cached.stamp && !isThrottled(cached)) {
        const at = cached
        // Read what each file gained, from the end of the last line read, as cached,
        // so as to tell a file written anew, as when the engine cuts a message out of it,
        // where that end no longer comes right before the offset:
        // then read them all again from the start.
        // Resolve undefined on a failure, to keep the cached sum and stamp,
        // so that the next poll reads the files again.
        const readOn = async (from: Followed<S>): Promise<Followed<S> | 'anew' | undefined> => {
          const sum = reader.copy(from.sum)
          const offsets = [...from.offsets]
          const ends = [...from.ends]
          for (const [i, path] of from.paths.entries()) {
            // A file of the same size as at the last read gained nothing.
            if (from.readAt > 0 && stats[i]?.size === from.sizes[i]) continue
            const offset = offsets[i] ?? 0
            const end = ends[i] ?? ''
            const text = await output(['tail', '-c', `+${offset - bytesOf(end) + 1}`, path])
            if (text === undefined) return undefined
            if (!text.startsWith(end)) return 'anew'
            const gained = text.slice(end.length)
            // The part after the last newline is a line still being written, or nothing.
            const complete = gained.slice(0, gained.lastIndexOf('\n') + 1)
            reader.add(sum, complete.split('\n').slice(0, -1), path)
            offsets[i] = offset + bytesOf(complete)
            ends[i] = endOf(end + complete)
          }
          return { ...from, offsets, ends, sizes: stats.map(one => one?.size ?? 0), stamp, readAt: now, sum }
        }
        // A file that shrank was written anew too.
        const hasShrunk = stats.some((one, i) => (one?.size ?? 0) < (at.sizes[i] ?? 0))
        let reading = await readOn(hasShrunk ? fresh(at.paths, now, reader) : at)
        if (reading === 'anew') reading = await readOn(fresh(at.paths, now, reader))
        if (reading !== undefined && reading !== 'anew') {
          cache.set(sessionId, reading)
          cached = reading
        }
      }
      return cached
    }
    // The scripts that list a session's transcript files and its subagents', the oldest first
    const OWN = 'ls -tr "$HOME"/.claude/projects/*/"$1".jsonl'
    const SUBAGENTS = 'ls -tr "$HOME"/.claude/projects/*/"$1"/subagents/*.jsonl 2>/dev/null; true'
    const copySpend = (spend: Spend): Spend => ({ spent: [...spend.spent], reading: { ...spend.reading } })
    const spendReader: Reader<Spend> = {
      init: () => ({ spent: [], reading: {} }),
      copy: copySpend,
      add: (sum, lines, file) => {
        for (const line of lines) addSpend(sum, line, file)
      },
    }

    // What each review session's transcript tells, and the tokens its subagents' tell.
    // The facts are cached until a file changes,
    // and while the session's status holds, for at least FACTS_MS,
    // since a busy session writes to its transcript between most polls.
    const transcripts = new Map<string, Followed<Tally>>()
    const subagentSpends = new Map<string, Followed<Spend>>()
    const copyTally = (sum: Tally): Tally => ({
      ...sum,
      pending: [...sum.pending],
      sends: [...sum.sends],
      spend: copySpend(sum.spend),
    })
    // A tally that starts empty, or for a copy, from its origin's,
    // whose tasks, withdrawals, results and finding numbers carry on, less its tokens,
    // reading only the lines past the cutoff given, as a copy's past its origin's last turn
    const tallyReaderFrom = (origin: Tally | undefined, cutoff: number | undefined): Reader<Tally> => ({
      init: () => ({
        ...(origin === undefined
          ? { pending: [], freedAt: 0, rounds: 0, sends: [], highest: {} }
          : copyTally(origin)),
        spend: { spent: [], reading: {} },
        ...(cutoff !== undefined && { cutoff }),
      }),
      copy: copyTally,
      add: tally,
    })
    // The session a copy was copied from, as a resume with flags makes one under a new ID,
    // and when the copy began:
    // the last other session ID that its transcript's lines name before its own,
    // as a copy of a copy repeats the first session's lines before those of the copy between,
    // and the time of the last prompt up to the line that first names its own,
    // the one its first turn starts with,
    // cached for good once that line is found, or once its transcript names no other session,
    // as neither changes
    const origins = new Map<string, Copied>()
    const originOf = async (sessionId: string): Promise<Copied | undefined> => {
      const cached = origins.get(sessionId)
      if (cached) return cached
      const script =
        'f=$(ls -tr "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1) && [ -n "$f" ] && ' +
        'awk -v me="$1" "$2" "$f"'
      const found = await run(['sh', '-c', script, 'sh', sessionId, ORIGIN_AWK])
      if (found === undefined) return undefined
      const [origin = '-', at = '-'] = found.trim().split(' ')
      const since = Date.parse(at)
      const copied: Copied = {
        ...(origin !== '-' && { origin }),
        ...(Number.isFinite(since) && { since }),
      }
      if (copied.origin === undefined || copied.since !== undefined) origins.set(sessionId, copied)
      return copied
    }
    // What a review session's transcripts tell, its subagents' included,
    // of every session it ran as, the first first:
    // those it was copied from, as far back as their transcripts go, then this one.
    // A copy of one that took a turn after the copy began is no later self of it
    // but a fork of a session that runs on, such as the user's own, which the user may hand over,
    // so its tally starts anew, from the prompt that starts its first turn.
    // A session idle in the background takes no turn,
    // though it may write lines, as the notice of a plugin's reload.
    // A copy repeats the lines of the session it was copied from past that one's last compaction,
    // so each session goes on from the tally of the one before it,
    // whose tasks, withdrawals, results and finding numbers carry on,
    // reading only its lines past that one's last turn, and adds its tokens to that one's;
    // it is read anew should that time change, as once its origin turns up.
    // An earlier session that has stopped is read once and then only stat'ed,
    // while one a fork came from is read as it grows.
    const describe = async (agent: Agent, now: number, hasStatusChanged: boolean): Promise<Facts> => {
      const sessionId = agent.sessionId ?? ''
      const isThrottled = (entry: { readAt: number }) => !hasStatusChanged && now - entry.readAt < FACTS_MS
      const chain = [sessionId]
      for (let step = 0; step < MAX_SUCCESSORS; step += 1) {
        const origin = (await originOf(chain[0] ?? ''))?.origin
        if (origin === undefined || chain.includes(origin)) break
        chain.unshift(origin)
      }
      // Each session's tally goes on from the one before it, and its tokens add to theirs.
      let origin: Tally | undefined
      let own: Followed<Tally> | undefined
      let subagents: Followed<Spend> | undefined
      const spent: number[] = []
      for (const id of chain) {
        const since = origins.get(id)?.since
        const isFork = since !== undefined && (origin?.lastTurnAt ?? 0) > since
        if (isFork) {
          origin = undefined
          spent.length = 0
        }
        const cutoff = isFork ? since - 1 : origin?.lastTurnAt
        if (transcripts.get(id)?.sum.cutoff !== cutoff) transcripts.delete(id)
        const reader = tallyReaderFrom(origin, cutoff)
        own = await follow(transcripts, id, OWN, id === sessionId, reader, now, isThrottled)
        subagents = await follow(subagentSpends, id, SUBAGENTS, false, spendReader, now, isThrottled)
        spent.push(...spentOf(own.sum.spend), ...spentOf(subagents.sum))
        // A session with no transcript left, as one deleted, passes the one before it on.
        if (own.paths.length > 0) origin = own.sum
      }
      const facts: Facts = {
        ...factsOf(origin ?? tallyReaderFrom(undefined, undefined).init(), { spent: [], reading: {} }),
        spent,
      }
      // A background session that has not run yet has only the flags its job was started with.
      if ((facts.model === undefined || facts.effort === undefined) && agent.id !== undefined) {
        try {
          const state = JSON.parse(await $.fs.read(`${home}/.claude/jobs/${agent.id}/state.json`))
          const flags: string[] = state.respawnFlags ?? []
          const flag = (name: string) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : undefined)
          facts.model ??= flag('--model')
          facts.effort ??= flag('--effort')
        } catch {
          // A job with no state file has no flags to read.
        }
      }
      return { ...facts, modelId: facts.model, model: facts.model && modelName(facts.model) }
    }

    // What this session's own transcript tells, and the tokens its subagents' tell:
    // the model and the effort it last ran with, the last task it sent,
    // when it last sent each session a message with text that is no task and no withdrawal,
    // as a nudge, where a subscription to its idle sends it none,
    // the tokens of its responses,
    // and for each of its turns, when it ended and how long it took, two numbers in a row
    type SelfTally = {
      spend: Spend
      model?: string
      effort?: string
      lastTask?: Sent
      nudged: Record<string, number>
      turns: number[]
    }
    const selfReader: Reader<SelfTally> = {
      init: () => ({ spend: { spent: [], reading: {} }, nudged: {}, turns: [] }),
      copy: sum => ({ ...sum, spend: copySpend(sum.spend), nudged: { ...sum.nudged }, turns: [...sum.turns] }),
      add: (sum, lines) => {
        for (const line of lines) {
          addSpend(sum.spend, line)
          // The line the engine writes as a turn ends, with how long the turn took
          if (line.includes('"subtype":"turn_duration"')) {
            const took = Number(line.match(/"durationMs":(\d+)/)?.[1] ?? Number.NaN)
            const at = Date.parse(line.match(TIMESTAMP)?.[1] ?? '')
            if (Number.isFinite(took) && Number.isFinite(at)) sum.turns.push(at, took)
          }
          for (const [, model, effort] of line.matchAll(MODEL_OR_EFFORT)) {
            if (model !== undefined) sum.model = model
            if (effort !== undefined) sum.effort = effort
          }
          if (!line.includes('"type":"assistant"')) continue
          if (!SENT.test(line) && !line.includes('"name":"SendMessage"')) continue
          let entry
          try {
            entry = JSON.parse(line)
          } catch {
            continue
          }
          if (entry.isSidechain) continue
          const at = Date.parse(entry.timestamp)
          for (const part of partsOf(entry.message?.content)) {
            const task = sentBy(part, at)
            sum.lastTask = task ?? sum.lastTask
            if (task !== undefined || part.type !== 'tool_use' || part.name !== 'SendMessage') continue
            const to = String(part.input?.to ?? '')
            const message = String(part.input?.message ?? '').trim()
            if (to === '' || message === '' || /^Withdraw snapshots? /.test(message)) continue
            sum.nudged[to] = Math.max(sum.nudged[to] ?? 0, at)
          }
        }
      },
    }
    const ownTranscripts = new Map<string, Followed<SelfTally>>()
    const ownSubagentSpends = new Map<string, Followed<Spend>>()
    // The sessions this conversation ran as, the first first:
    // from the first one found before, kept in the store by the review file,
    // or else one the review file's resume line names, through each it went on in, to this one.
    // The first is kept, as the resume line names only the latest once the session rewrites it,
    // and no transcript names the session it went on from.
    const chainOf = async (file: Parsed, now: number): Promise<string[]> => {
      const id = await $.session.id()
      const firstKey = `firstSession:${file.path}`
      const kept = await $.store.get(firstKey).catch(() => undefined)
      for (const one of [...(typeof kept === 'string' ? [kept] : []), ...file.ids]) {
        const chain: string[] = []
        let at: string | undefined = one
        for (let step = 0; at !== undefined && at !== id && step <= MAX_SUCCESSORS; step += 1) {
          chain.push(at)
          at = await successorOf(at, now)
        }
        if (at !== id) continue
        if (chain[0] !== undefined && chain[0] !== kept) await $.store.set(firstKey, chain[0]).catch(() => undefined)
        return [...chain, id]
      }
      return [id]
    }
    // What the sessions this conversation ran as tell, each read as this session's own is:
    // a session that went on in another stops changing, so it is read once and then only stat'ed.
    // A session repeats the responses and turns of the one before it with their times,
    // all before its first new one, so each counts only past the last of the one before.
    const describeSelf = async (
      now: number,
      chain: string[],
    ): Promise<Omit<SelfTally, 'spend'> & { spent: number[] }> => {
      const isThrottled = (entry: { readAt: number }) => now - entry.readAt < FACTS_MS
      const spent: number[] = []
      const turns: number[] = []
      let told: Omit<SelfTally, 'spend' | 'turns'> = { nudged: {} }
      let until = -Infinity
      for (const id of chain) {
        const own = await follow(ownTranscripts, id, OWN, true, selfReader, now, isThrottled)
        const subagents = await follow(ownSubagentSpends, id, SUBAGENTS, false, spendReader, now, isThrottled)
        const { spend, turns: itsTurns, ...rest } = own.sum
        const itsSpent = [...spentOf(spend), ...spentOf(subagents.sum)]
        let last = until
        for (let i = 0; i + 2 < itsSpent.length; i += 3) {
          const at = itsSpent[i] ?? 0
          last = Math.max(last, at)
          if (at > until) spent.push(at, itsSpent[i + 1] ?? 0, itsSpent[i + 2] ?? 0)
        }
        for (let i = 0; i + 1 < itsTurns.length; i += 2) {
          const at = itsTurns[i] ?? 0
          last = Math.max(last, at)
          if (at > until) turns.push(at, itsTurns[i + 1] ?? 0)
        }
        const nudged = { ...told.nudged }
        for (const [to, at] of Object.entries(rest.nudged)) nudged[to] = Math.max(nudged[to] ?? 0, at)
        told = {
          model: rest.model ?? told.model,
          effort: rest.effort ?? told.effort,
          lastTask:
            (rest.lastTask?.at ?? -Infinity) >= (told.lastTask?.at ?? -Infinity) ? rest.lastTask : told.lastTask,
          nudged,
        }
        until = last
      }
      return { ...told, turns, spent }
    }

    // When a review session or a subagent of its last wrote to a transcript,
    // if QUIET_MS ago or more:
    // the later of the session's last line, less one the engine queued for it,
    // and its subagents' newest file, listed only once that line is as old,
    // and no earlier than `floor`, as after a sleep of the machine, a reload, or a wait on a prompt
    const quietSinceOf = async (sessionId: string, now: number, floor: number): Promise<number | undefined> => {
      const cached = transcripts.get(sessionId)
      const own = Math.max(floor, cached?.sum.lastWriteAt ?? 0)
      if (now - own < QUIET_MS) return undefined
      const times = await Promise.all(
        (cached?.paths ?? []).map(path =>
          $.fs.list(path.replace(/\.jsonl$/, '/subagents')).then(
            entries => Math.max(0, ...entries.filter(one => one.name.endsWith('.jsonl')).map(one => one.mtimeMs)),
            () => 0,
          ),
        ),
      )
      const last = Math.max(own, ...times)
      return now - last >= QUIET_MS ? last : undefined
    }

    // When each review session quiet on its task, or busy after its result, was last told of,
    // by its session ID, the sessions whose last notice has not entered yet,
    // and when the poll saw each session's status change, or first saw it
    const told = new Map<string, { quietSince: number; due: number }>()
    const telling = new Set<string>()
    const seenSince = new Map<string, { status: string; at: number }>()
    // The review sessions blocked on their tasks that this session was told of, by session ID,
    // each with when to tell of it again, never but after a notice that did not enter
    const blockedTold = new Map<string, number>()
    // The usage windows whose limit's notice is on its way,
    // and when one that did not enter goes again, by window
    const limitTelling = new Set<string>()
    const limitRetryAt = new Map<string, number>()
    // Whether a poll of this load of the plugin has run
    let hasPolled = false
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
        // A failure here costs the usage table alone.
        await takeUsage($).catch(error => $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }))
        now = await $.clock.now()
        const windows = (await read($, usage)).windows
        if (windows.some(one => one.resetsAt !== undefined && one.resetsAt > polledAt && one.resetsAt <= now)) {
          $.ui.invalidate('ui.render')
        }
        if (polledAt > 0 && now - polledAt > AWAKE_MS) awakeAt = now
        polledAt = now
        const last = await read($, board)
        await followRecord()
        let work = await workDirNow()
        const file = await reviewFile(work)
        if (!file) {
          isActive = false
          isLive = false
          tickWhile(false, now)
          if (last.reviewers.length > 0 || last.error !== undefined) await update($, board, () => ({ reviewers: [], snapshots: [] }))
          return
        }

        if (work === '') work = await workDirBefore(file, now)

        // Check the usage limits as soon as the review file is found,
        // so that a listing of the sessions that fails, or a row that fails to build, stops none.
        // Tell this session once a window of the plan's usage reaches its share in the review file,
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
            const agent = pick(one)
            const label = NAME.test(one.name) ? one.name.slice(-1).toUpperCase() : one.name
            const before = last.reviewers.find(row => row.label === label)
            return {
              label,
              agent,
              status: statusOf(agent),
              before,
              attachedStart: one.startedAt,
              launchEffort: one.effort,
            }
          })
          .sort((a, b) => a.label.localeCompare(b.label))

        const dir = work || (await $.session.cwd())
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
            const facts = await describe(session.agent, now, session.status !== session.before?.status)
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
            const floor = Math.max(awakeAt, seenSince.get(id)?.at ?? now)
            const quietSince = isWatched && !file.isPaused ? await quietSinceOf(id, now, floor) : undefined
            return { ...session, status, facts, quietSince }
          }),
        )

        // This session's own facts, and how full its context window is, as the engine reads it.
        // A review session's window is this session's when it runs the same model.
        const self = await describeSelf(now, await chainOf(file, now))
        const { context: ownContext } = await $.session.usage()
        const contextOf = (tokens: number, modelId: string | undefined): Context => ({
          tokens,
          ...(modelId !== undefined &&
            modelId === self.model &&
            ownContext.window > 0 && { percent: Math.round((100 * tokens) / ownContext.window) }),
        })
        const reviewers = described.map(
          ({ label, agent, status, facts, quietSince, attachedStart, launchEffort }): Reviewer => {
            const { task, lastFound, lastTask, spent, context, modelId, withdrawnAt, talkingSince, ...about } =
              facts
            // The tokens of its round under way, from when its clock started, else of its last one
            const round =
              task !== undefined
                ? tokensIn(spent, task.since)
                : about.lastRoundAt !== undefined && about.lastRoundMs !== undefined
                  ? tokensIn(spent, about.lastRoundAt - about.lastRoundMs, about.lastRoundAt)
                  : undefined
            return {
              label,
              status,
              // On its task while busy, or idle with it out,
              // as while its own background run does it,
              // and on its status alone otherwise, even with a task out
              ...((status === 'busy' || status === 'idle') && task && { task: task.kind, since: task.since }),
              // Nudging only once this session has nudged it since it went quiet,
              // as the silence alone has the plugin ask this session to check on it
              ...(quietSince !== undefined &&
                (self.nudged[agent.name ?? ''] ?? 0) >= quietSince && { quietSince }),
              // Busy with no task out,
              // having taken up a message or the user's text since its last result or withdrawal
              ...(status === 'busy' && !task && talkingSince !== undefined && { isTalking: true }),
              // Paused while the review is paused and the pause took its task
              ...(file.isPaused &&
                status === 'idle' &&
                !task &&
                withdrawnAt !== undefined && { pausedAt: withdrawnAt }),
              findings: file.findings[label.slice(-1).toUpperCase()] ?? 0,
              ...(lastFound !== undefined && { lastFound: lastFound[label.slice(-1).toUpperCase()] ?? 0 }),
              ...about,
              // As its Attach line gives it, which a copy of the session keeps,
              // else its first task, as the transcripts of the sessions it ran as hold it,
              // else when its session started
              startedAt: attachedStart ?? about.startedAt ?? agent.startedAt,
              ...(launchEffort !== undefined && { launchEffort }),
              tokens: tokensIn(spent),
              ...(round !== undefined && { roundTokens: round }),
              ...(context !== undefined && { context: contextOf(context, modelId) }),
            }
          },
        )
        // This session as the developer, with the time its turns took and the tokens it spent
        // since the review began, when its first review session got its first task, or started
        const reviewStart = Math.min(...reviewers.map(one => one.startedAt ?? Infinity))
        const developer: Developer = {
          ...(self.model !== undefined && { model: modelName(self.model) }),
          ...(self.effort !== undefined && { effort: self.effort }),
          ...(Number.isFinite(reviewStart) && { startedAt: reviewStart }),
          totalMs: self.turns.reduce(
            (ms, took, i) => (i % 2 === 1 && (self.turns[i - 1] ?? 0) >= reviewStart ? ms + took : ms),
            0,
          ),
          tokens: tokensIn(self.spent, reviewStart),
          ...(ownContext.tokens !== undefined && {
            context: {
              tokens: ownContext.tokens,
              ...(ownContext.percent !== undefined && { percent: Math.round(ownContext.percent) }),
            },
          }),
        }

        // The review's repositories, each as a checkout line of the review file names it,
        // with its snapshot in the newest of these tasks:
        // the last one this session's transcript shows it sending,
        // and the newest each review session got,
        // as a launch or a resume may pass its prompt from a file,
        // which that transcript does not show,
        // and this session may have gone on under a new ID, whose transcript holds no task yet.
        // That is the task's snapshot whose path is the line's directory,
        // else the one in the line's place when the task names one per line.
        // With no checkout line, each snapshot of that task is a row of its own.
        // Each row also takes the commit at its place in the review file's line
        // of a change with nothing new to review, when that line gives one per row.
        const sent = [self.lastTask, ...described.map(one => one.facts.lastTask)]
          .filter((one): one is Sent => one !== undefined)
          .sort((a, b) => b.at - a.at)[0]
        const named = Object.entries(sent?.pathOf ?? {})
        const pathOf = (commit: string) =>
          named.find(([one]) => one.startsWith(commit) || commit.startsWith(one))?.[1]
        const nothingNewOf = (i: number, count: number) =>
          file.nothingNewAt.length === count ? file.nothingNewAt[i] : undefined
        const rows: { line?: string; commit?: string; nothingNew?: string }[] =
          file.repos.length > 0
            ? file.repos.map((line, i) => ({
                line,
                commit:
                  named.find(([, path]) => path === line)?.[0] ??
                  (sent?.snapshots.length === file.repos.length ? sent.snapshots[i] : undefined),
                nothingNew: nothingNewOf(i, file.repos.length),
              }))
            : (sent?.snapshots ?? []).map((commit, i, all) => ({
                line: all.length === 1 ? dir : undefined,
                commit,
                nothingNew: nothingNewOf(i, all.length),
              }))
        const exists = (path: string | undefined) =>
          path === undefined ? Promise.resolve(false) : $.fs.stat(path).then(() => true, () => false)
        const snapshots = await Promise.all(
          rows.map(async ({ line, commit, nothingNew }): Promise<Snapshot> => {
            // Its worktree: the path the task named with it while that exists,
            // else the line's directory,
            // or for a review of one repository whose task named no path,
            // where the snapshot script last ran for this session,
            // which may be a worktree of its own
            const path = commit === undefined ? undefined : pathOf(commit)
            const place = path === undefined && file.repos.length === 1 ? dir : line
            const where = (await exists(path)) ? path : (await exists(place)) ? place : undefined
            // A worktree that is gone shows the name of its folder as its repo.
            const gone = path ?? place
            // New changes are those past the snapshot sent
            // and past the snapshot of a change with nothing new to review,
            // when the file gives one.
            const isPastSent = commit === undefined ? undefined : await isDirty(commit, where, currentOf)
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
              ...(commit !== undefined && {
                commit,
                ...(hasNewChanges !== undefined && { hasNewChanges }),
                ...(hasNewChanges === undefined && where !== undefined && isChecking && { isChecking }),
              }),
            }
          }),
        )
        // Writing the rows drops an error that an earlier poll noted.
        const { isPaused, weekLimit, fiveHourLimit } = file
        const rowsNow = { reviewers, developer, snapshots, isPaused, weekLimit, fiveHourLimit }
        if (JSON.stringify(rowsNow) !== JSON.stringify(last)) await update($, board, () => rowsNow)

        // Tell this session of a review session quiet on its task, or busy after its result,
        // as the autoreview skill checks on it then,
        // unless the review is paused, or the last notice for it has not entered yet.
        // A notice that does not enter, as while a Stop stands, goes again RETRY_MS later.
        for (const { agent, label, status, facts, quietSince } of described) {
          const id = agent.sessionId ?? label
          if (quietSince === undefined || (facts.task === undefined && status !== 'busy')) {
            told.delete(id)
            continue
          }
          if (telling.has(id)) continue
          const notice = quietNotice(told.get(id), quietSince, now)
          if (notice === undefined) continue
          told.set(id, notice)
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
            `${agent.name ?? label} has been ${doing}, with no write to its transcript ` +
            `or its subagents' for ${elapsedInTwoUnits(now - quietSince)}: check on it, per the autoreview skill.`
          void $.prompt
            .submit({ text })
            .then(async ran => {
              // One that entered after a long turn restarts the doubling from then.
              if (ran.drop === undefined) {
                const entered = await $.clock.now()
                if (told.get(id)?.quietSince === quietSince) {
                  told.set(id, { quietSince, due: 2 * (entered - quietSince) })
                }
                return
              }
              told.set(id, { quietSince, due: now - quietSince + RETRY_MS })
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
        tickWhile(
          reviewers.some(one => one.since !== undefined || one.quietSince !== undefined),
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

  // Look at the review sessions right after a call of this session's own loop
  // that may start or wake one: a command or a message that names one.
  // A command that names the snapshot script polls too, so that the pane follows the work at once,
  // as the poll reads where the script recorded it ran.
  on('tool.call', { tool: ['Bash', 'SendMessage'] }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined) return ran
    const text = e.tool === 'Bash' ? e.command : e.tool === 'SendMessage' ? String(e.to ?? '') : ''
    if (e.tool === 'Bash' && /(?:autoreview|add-review)\/snapshot/.test(text)) void pollNow()
    if (text.includes(INFIX)) {
      fastUntil = (await $.clock.now()) + FAST_MS
      void pollNow()
    }
    return ran
  })

  // Note where the work is when this session enters or leaves a worktree, as its result says:
  // the worktree it steps out of, keeping it, as to write the review file,
  // and otherwise where the session goes.
  on('tool.call', { tool: ['ExitWorktree', 'EnterWorktree'] }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined || ran.isError === true) return ran
    const result = ran.result as { worktreePath?: string; originalCwd?: string; restoredCwd?: string } | undefined
    const dir =
      e.tool === 'ExitWorktree' && e.action !== 'keep'
        ? (result?.restoredCwd ?? result?.originalCwd)
        : result?.worktreePath
    if (dir !== undefined) {
      await keepWorkDir($, dir)
      void pollNow()
    }
    return ran
  })

  // Take and share the plan's usage from every measurement,
  // which the engine takes after each turn and whenever a window moves a whole point,
  // whichever request moved it, since the windows are the account's.
  on('session.measure', async ($, e, next) => {
    await takeUsage($, readingOf(e.rateLimits, await $.clock.now())).catch(error =>
      $.ui.log(`reviewers: ${String(error)}`, { to: 'debug' }),
    )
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
      (sum, one) => ({ input: sum.input + (one?.input ?? 0), output: sum.output + (one?.output ?? 0) }),
      { input: 0, output: 0 },
    )
    const tokenCells = (tokens: Tokens | undefined) =>
      tokens === undefined ? ['', ''] : [tokensText(tokens.input), tokensText(tokens.output)]
    // A line under a table's header, as wide as its widest row
    const ruleOf = (lines: string[]) => '─'.repeat(Math.max(0, ...lines.map(line => Array.from(line).length)))
    // The sessions as two tables.
    // The first gives each session as a whole, the developer, the fixing session, first:
    // its model and effort, when it started, the findings that carry its letter,
    // how long all its rounds took, each from when its clock started to its result,
    // so counting any time it spent stuck or idle with its task out,
    // the tokens it and its subagents used, input and output, and how full its context window is,
    // and for the developer, the time its turns took and its tokens from when the review began.
    const sessionLines = linesOf(
      [
        ['name', 'model', 'effort', 'started', 'found', 'time', 'in', 'out', 'ctx'],
        ...(developer === undefined
          ? []
          : [
              [
                'DEV',
                developer.model ?? '',
                developer.effort ?? '',
                developer.startedAt !== undefined ? shortDateTime(developer.startedAt, now) : '',
                '',
                developer.totalMs !== undefined ? elapsed(developer.totalMs) : '',
                ...tokenCells(developer.tokens),
                contextText(developer.context),
              ],
            ]),
        ...reviewers.map(one => [
          one.label,
          one.model ?? '',
          one.effort ?? '',
          one.startedAt !== undefined ? shortDateTime(one.startedAt, now) : '',
          String(one.findings),
          one.totalMs !== undefined ? elapsed(one.totalMs) : '',
          ...tokenCells(one.tokens),
          contextText(one.context),
        ]),
        // The totals of the whole review, under the sessions:
        // the findings, the time and the tokens, input and output,
        // under `total` written across the four empty cells before them, as one cell
        [
          '',
          '',
          '',
          '',
          String(reviewers.reduce((sum, one) => sum + one.findings, 0)),
          elapsed(reviewers.reduce((sum, one) => sum + (one.totalMs ?? 0), developer?.totalMs ?? 0)),
          tokensText(total.input),
          tokensText(total.output),
          '',
        ],
      ],
      // The label, a model such as Sonnet 5.5, an effort such as medium,
      // a start such as 11-19 03:03, the findings to 99999, a duration such as 12m,
      // token counts such as 1.2M, and a share of the context window such as 34%, or its tokens
      [
        { width: 2 },
        { width: 10 },
        { width: 6 },
        { width: 11 },
        { isNumber: true, width: 5 },
        { isNumber: true, width: 4 },
        { isNumber: true, width: 4 },
        { isNumber: true, width: 4 },
        { isNumber: true, width: 4 },
      ],
    )
    // The second gives each its round under way, else its last:
    // its number, the state it is in, as a phrase with how long or since when,
    // how long its last round took, how many new findings its last result gave, as found,
    // and the tokens of its round.
    const roundLines = linesOf(
      [
        ['rw', '#', 'state', 'last', 'found', 'in', 'out'],
        ...reviewers.map(one => [
          one.label,
          String(one.rounds),
          // The state and its time: how long it has been on its task,
          // as "reviewing fully for 2h 12m", or quiet, as "nudging for 15m 04s";
          // busy with no task out, talking once it took up a message or the user's text,
          // else finishing its last task,
          // as after its result, or on its background run's notice or hand-back;
          // when a pause took its task, as "paused at 19:02";
          // when it finished its last round, as "finished at 14:05"; else the state alone,
          // with waiting shown as blocked, as both wait on the user.
          one.quietSince !== undefined
            ? `nudging for ${elapsedInTwoUnits(now - one.quietSince)}`
            : one.task !== undefined
              ? `${TASKS[one.task]}${one.since === undefined ? '' : ` for ${elapsedInTwoUnits(now - one.since)}`}`
              : one.status === 'busy'
                ? one.isTalking
                  ? 'talking'
                  : 'finishing'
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
      // a duration such as 99d 23h, the new findings to 99999, and token counts such as 1.2M
      [
        { width: 2 },
        { isNumber: true, width: 3 },
        { width: 27 },
        { isNumber: true, width: 7 },
        { isNumber: true, width: 5 },
        { isNumber: true, width: 4 },
        { isNumber: true, width: 4 },
      ],
    )
    // The third gives each repository of the review,
    // as a checkout line of the review file names it:
    // its repo, by the name of the repository's main worktree's folder,
    // and the branch of its worktree, or the name of its folder when it is detached,
    // or when its worktree is gone, the name of its folder and gone,
    // its snapshot in the newest task, or unsent when no task has named one,
    // and whether the work there has changed since,
    // past any change the review file says has nothing new to review:
    // yes, which it has when no snapshot was sent,
    // or no, wait while the pane first works that out, error when git fails at it,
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
          one.commit?.slice(0, 8) ?? 'unsent',
          one.isGone
            ? ''
            : one.commit === undefined || one.hasNewChanges === true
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
      const isQuiet = one?.quietSince !== undefined
      return {
        bold: isWorking || hasFailed || isQuiet,
        dimColor: !isWorking && !hasFailed && !isQuiet,
        color: hasFailed ? 'error' : isQuiet ? 'warning' : undefined,
      } as const
    }
    // A snapshot's row is bold while it is behind the work there, as another round will follow,
    // red when git failed at telling, and gray otherwise, as a round's row is.
    const snapshotStyleOf = (one: Snapshot | undefined) => {
      const isShown = one !== undefined && one.isGone !== true
      const isBehind = isShown && (one.commit === undefined || one.hasNewChanges === true)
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
            const style = styleOf(reviewers[i])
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
