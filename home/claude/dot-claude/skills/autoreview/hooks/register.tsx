import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Board, Context, Developer, Reviewer, Snapshot, Tokens, Usage } from '../types'

const PANE = 'autoreview'
const TITLE = 'Autoreview Cockpit'
// The width the pane asks for, as a dock may be as narrow as 24 columns,
// though a dock gets at most 45% of the terminal's columns, and a width the user gave it wins:
// that of its longest row, a row of the rounds table, with its label column's header of 5,
// 82 characters in tokens, and 77 in dollars, filled to 82 by its label column,
// as a row of the agents table is at most 75 characters with a model name of 11,
// such as Sonnet 5.10, and its label column's header of 5,
// though a model name past 18 characters, or 30 in dollars, makes it the longest,
// as modelName keeps an ID of another form, as a gateway's, but for a leading `claude-`,
// and a row of the snapshots table is cut to COLUMNS characters, or a narrower pane's down to 30.
// The terminal may draw a row in more columns than its characters, or in fewer,
// as it draws some two columns wide and some, as a combining accent, in none.
// In a narrower pane, every table of the panes scrolls sideways rather than wrapping its rows,
// and the terminal and VS Code, which cannot scroll sideways, cut its rows at the pane's edge
const COLUMNS = 82
// The findings pane, a tab beside the Cockpit, which asks for the Cockpit's width,
// as the two share the dock, which each open makes as wide as it asks,
// and whose findings and categories tables fill that width, as the rounds table does
const FINDINGS_PANE = 'autoreview-findings'
const FINDINGS_TITLE = 'Autoreview Findings'

// Change a tag when its value's fields change:
// it declines what an earlier version stored, which outlives a reload.
const board = atom({ plugin: 'autoreview', key: 'board' } as const, { reviewers: [], snapshots: [] } as Board, {
  shape: 'board-58',
})
const closed = atom({ plugin: 'autoreview', key: 'closed' } as const, false, { shape: 'closed-1' })
const findingsClosed = atom({ plugin: 'autoreview', key: 'findingsClosed' } as const, false, {
  shape: 'findings-closed-1',
})
const usage = atom({ plugin: 'autoreview', key: 'usage' } as const, { at: 0, windows: [] } as Usage, {
  shape: 'usage-4',
})
const review = atom({ plugin: 'autoreview', key: 'review' } as const, '', { shape: 'review-1' })
const unit = atom({ plugin: 'autoreview', key: 'unit' } as const, 'tokens' as 'tokens' | 'dollars', {
  shape: 'unit-1',
})
const quietTold = atom(
  { plugin: 'autoreview', key: 'quietTold' } as const,
  {} as Record<string, { activeAt: number; due: number }>,
  { shape: 'quiet-told-1' },
)
const nudged = atom({ plugin: 'autoreview', key: 'nudged' } as const, {} as Record<string, number>, {
  shape: 'nudged-1',
})
const notedTurn = atom({ plugin: 'autoreview', key: 'notedTurn' } as const, 0, { shape: 'noted-turn-1' })
const rendererRefusedIn = atom({ plugin: 'autoreview', key: 'rendererRefusedIn' } as const, null as string | null, {
  shape: 'renderer-refused-in-1',
})

// The name the pane gives each usage window, in the pane's order
const WINDOWS: Record<string, string> = { five_hour: '5h', seven_day: 'week', spend_limit: 'spend' }

// A commit as git prints it, from an abbreviation to a full SHA-256 ID
const COMMIT = '[0-9a-f]{7,64}'
// The snapshots of a task, one per repository, as the autoreview skill lists them
const COMMITS = `${COMMIT}(?:, ${COMMIT})*`
// The opening of a task the autoreview skill hands a reviewer, with its snapshots
const opening = (commits: string) => `Snapshots? ${commits}: run /`
// A withdrawal of the tasks whose snapshots it names, one or several, by its opening line,
// as the autoreview skill sends one
const WITHDRAWAL = new RegExp(`^Withdraw snapshots? (${COMMITS})\\.`)
// A nudge by its opening line, as the autoreview skill sends one
const NUDGE = /^Go on\./
// A task the fixing session sent, by its opening,
// which starts a message or a line of a launch's prompt: the snapshots and the skill it runs
const SENT = new RegExp(`^${opening(`(${COMMITS})`)}(code-review|check-fixes)`)
// The line of a launch's prompt that opens its first task, after the rules
const FIRST_TASK = new RegExp(`^${opening(COMMITS)}`, 'm')
// A line of a task below its opening that names a repository's path and its snapshot,
// maybe as a list item
const PATH = new RegExp(`^(?:- )?(/[^\\n:]*): (${COMMIT})$`, 'gm')
// A task's line that names the review file, per the autoreview skill
const REVIEW_LINE = /^The review file is (`?)(\/.+?)\1\.\s*$/m
// A usage limit's pause notice, which the limit loop sends,
// by its window's name, its usage and its limit
const pauseNotice = (name: string, percent: number, limit: number) =>
  `The plan's ${name} usage is at ${percent}%, ` +
  `at the review's ${name} limit of ${limit}%: pause the review, per the autoreview skill.`
// The first line a reviewer opens its result with, per the autoreview skill,
// "Result for snapshot <commit>.", as a reviewer may word it a little otherwise:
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
// A result line as the rules give it, maybe in marks, as `**`, or with its commits in backticks,
// as the one after a warning the engine put first must be
const MARKED_COMMIT = `\`?${COMMIT}\`?`
const EXACT_RESULT_LINE = new RegExp(`^\\W*Results? for snapshots? ${MARKED_COMMIT}(?:, ${MARKED_COMMIT})*\\.\\W*$`)
// A finding's heading in a result, such as `### A12.`, or `## A12.` per the format-findings skill,
// with a colon after the number in place of the period, as `## A12:`,
// or with an outside finding's label, as `### XIG1.`, per the review-file skill
const RESULT_HEADING = /^#{2,3} (([A-Z]+)(\d+))[.:] ([^\n]*)/gm
// A reviewer's name, `rw-<letter>`, per the autoreview skill,
// which its Agent call gives as its description
const NAME = /^rw-[a-z]$/

// A finding of the review file: its letter or label and number, as XIG for XIG1,
// and its heading's text
const FINDING = /^### (([A-Z]+)\d+)\.([^\n]*)/gm
// A finding's severity, in its `- Severity:` field, as `- Severity: major`,
// per the review-file skill,
// or before a judgment call or plausible mark, as an older review file gives it,
// as `- Severity: minor, judgment call` or `- Severity: major, plausible`
const SEVERITY_FIELD = /^- Severity: (critical|major|minor)(?:,[^\n]*)?\s*$/m
// A finding's severity, after its category at the end of its heading, as `(correctness, major)`,
// or before a judgment call or plausible mark,
// as `(style, minor, judgment call)` or `(correctness, major, plausible)`,
// as the format-findings skill gives it in a reply, and as older review files did
const SEVERITY = /, (critical|major|minor)(?:, [^()]*)?\)\s*$/
// The severities, worst first,
// by the names the rounds table and the findings table give their columns, of 3 or 4 characters,
// so that both tables fit COLUMNS
const SEVERITIES: Record<string, string> = { critical: 'crit', major: 'maj', minor: 'min' }
// A finding's category, in its `- Category:` field, as `- Category: correctness`,
// per the review-file skill
const CATEGORY_FIELD = /^- Category: ([a-z-]+)\s*$/m
// A finding's category, first at the end of its heading, as `(correctness, major)`,
// as the format-findings skill gives it in a reply, and as older review files did
const CATEGORY = /\(([a-z-]+)(?:, [^()]*)?\)\s*$/
// A finding's category and severity, from its fields, else from its heading's end,
// its block running from its heading to the next finding's
function ratingOf(heading: string, block: string): { category?: string; severity?: string } {
  const fields = fieldsOf(block)
  return {
    category: CATEGORY_FIELD.exec(fields)?.[1] ?? CATEGORY.exec(heading)?.[1],
    severity: SEVERITY_FIELD.exec(fields)?.[1] ?? SEVERITY.exec(heading)?.[1],
  }
}
// A finding's fields as the review-file skill puts them, right under its heading:
// the run of `- Name:` lines, a name of one word or more, as `- Judgment call:`,
// after the heading's line and any blank lines,
// so that a field quoted in its Details counts as none of its own
export function fieldsOf(block: string): string {
  const lines = block.split('\n').slice(1)
  const from = lines.findIndex(line => line.trim() !== '')
  const to = lines.findIndex((line, i) => i >= from && !/^- [A-Z][A-Za-z ]*:/.test(line))
  return from < 0 ? '' : lines.slice(from, to < 0 ? lines.length : to).join('\n')
}
// A text with each line of its fenced code, fences included, blanked to spaces,
// keeping its length and its line breaks, so that a heading quoted in a fence starts no finding.
// As in CommonMark, a fence of backticks opens only at a line with no backtick after its mark,
// unlike a line that starts with inline code, and a fence ends only at a line of its own character,
// at least as long, with nothing else on it, so that a fence quoted in a longer one ends nothing,
// or, for an indented fence, as in a finding's field, where the list item that holds it ends,
// at a line indented less, so that a fence left open there hides no later finding,
// though a closing line closes it at any indent, as its writer means.
// A fence at a line's start that never closes is blanked nowhere,
// so that the findings after it still count.
function unfenced(text: string): string {
  const lines = text.split('\n')
  const blank = new Set<number>()
  let opened: { at: number; mark: string; indent: number } | undefined
  for (const [i, line] of lines.entries()) {
    const indent = line.length - line.trimStart().length
    const [, mark = '', after = ''] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? []
    const closes =
      opened !== undefined &&
      mark[0] === opened.mark[0] &&
      mark.length >= opened.mark.length &&
      after.trim() === ''
    if (opened !== undefined && !closes && opened.indent > 0 && line.trim() !== '' && indent < opened.indent) {
      for (let k = opened.at; k < i; k++) blank.add(k)
      opened = undefined
    }
    if (mark === '') continue
    if (opened === undefined) {
      if (!(mark[0] === '`' && after.includes('`'))) opened = { at: i, mark, indent }
    } else if (closes) {
      for (let k = opened.at; k <= i; k++) blank.add(k)
      opened = undefined
    }
  }
  return lines.map((line, i) => (blank.has(i) ? ' '.repeat(line.length) : line)).join('\n')
}
// The categories in the order of the format-findings skill's list,
// by the names the categories table gives their columns, words of 4 to 11 characters,
// so that the table fits COLUMNS, as all eight in full take 94 columns even at gaps of one space
const CATEGORIES: Record<string, string> = {
  correctness: 'correct', robustness: 'robust', efficiency: 'efficiency', simplification: 'simplify',
  consistency: 'consistency', style: 'style', 'test-coverage': 'tests', docs: 'docs',
}
// The statuses in the order of the review file's status lines, per the review-file skill,
// by the names the findings table gives their columns, of 4 to 6 characters,
// so that the table keeps its gaps of two spaces at COLUMNS but for posted,
// as with all seven in full it fits only by narrowing its gaps to one space
const STATUSES: Record<string, string> = {
  open: 'open', question: 'quest', disputed: 'disput', fixed: 'fixed', accepted: 'accept', declined: 'declin',
  posted: 'posted',
}
// The sentence that the review-human skill puts in a review file's header
// when its findings are comments for an MR,
// which marks a review of a colleague's MR, the only kind whose findings get posted
const HUMAN_REVIEW = 'Each open finding is one comment to paste on its anchor line.'
// A review file's header, the text before its first heading of a finding,
// so that the sentence quoted in a finding marks nothing,
// its whitespace runs made single spaces, so that the sentence wrapped over lines reads whole
function headerOf(text: string): string {
  const at = unfenced(text).search(/^### [A-Z]*\d+\. /m)
  return (at < 0 ? text : text.slice(0, at)).replace(/\s+/g, ' ')
}

// A path to a review file or its state file, `<review>.review` or `<review>.state.json`,
// as a write, a message, a launch or a command names it: the review's path without the extension
const REVIEW_PATH = /(\/[^\s'"`]*\/\.claude\/reviews\/[^\s'"`/]+?)\.(?:review|state\.json)(?![\w-]|\.\w)/g

// A row with a clock redraws every tick.
// Polls come every few seconds while a reviewer is busy, else rarely,
// and right after a launch or a message that may start or wake one.
const TICK_MS = 1000
const POLL_MS = 3000
const IDLE_POLL_MS = 30000
// How long the fast polls go on after a launch or a message, before a reviewer shows busy
const FAST_MS = 30000
// How long a gap between polls means the machine slept, whose time counts as no quiet time
const AWAKE_MS = 120000
// How long a reviewer, busy or idle with its task out,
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
// How long the review file leaves the same findings out of its counts between this session's turns
// before this session gets a message, so that a file caught in the middle of an edit brings none
const LACKS_MS = 60000
// Stat at most this many changed paths for the key of the tree,
// so that a tree with many untracked files costs no more than this,
// and past them build the tree again once a minute, since their edits change nothing the key holds
const MAX_STATS = 1000
const MAX_STATS_MS = 60000

// The states of an agent's loop while it works, as the agent list gives them
const LIVE: AgentInfo['status'][] = ['pending', 'running', 'waiting']

// A review file's counts of its findings by status, severity and category, each by letter,
// and what it leaves out of a count
type Counts = {
  statuses: Record<string, Record<string, number>>
  severities: Record<string, Record<string, number>>
  categories: Record<string, Record<string, number>>
  uncounted: string[]
}

// Return a review file's counts of its findings and what it leaves out of a count
export function countsOf(text: string): Counts {
  const statuses: Record<string, Record<string, number>> = {}
  const severities: Record<string, Record<string, number>> = {}
  const categories: Record<string, Record<string, number>> = {}
  // The findings of each lack, as "no `- Status:` field under its heading",
  // in the order the file first gives each, after the headings in a code fence
  const lacking = new Map<string, string[]>()
  // A finding counts under its status, its severity and its category alone,
  // as the review-file skill has the fixing session give every finding them.
  // One with any of them missing from its place,
  // as fieldsOf's, SEVERITY_FIELD's and CATEGORY_FIELD's comments give it,
  // or the parentheses at its heading's end, as an older review file has them,
  // or outside the skills' lists,
  // has its lack named, as below,
  // and counts nowhere for want of a status, else in no column of what it lacks,
  // so that the counts stay those of what the file says, with nothing counted as unknown.
  // A finding written as a comment to paste on an MR, per the review-human skill,
  // is headed by its number and its `path:line` anchor alone, whatever its status,
  // and lacks no severity or category, as it carries none.
  // A heading quoted in fenced code starts no finding,
  // but is named as a lack, so that one a fence left open swallows shows,
  // as an MR comment's `suggestion` block at a line's start can.
  const plain = unfenced(text)
  const findings = [...plain.matchAll(FINDING)]
  // The IDs counted or already named
  const known = new Set(findings.map(one => one[1]))
  for (const [, id = ''] of text.matchAll(FINDING)) {
    // A quote of a counted finding's heading leaves out nothing, and a heading is named once
    if (known.has(id)) continue
    known.add(id)
    const lack = 'its heading in a code fence'
    lacking.set(lack, [...(lacking.get(lack) ?? []), id])
  }
  for (const [i, [, id = '', letter = '', heading = '']] of findings.entries()) {
    const block = plain.slice(findings[i]?.index, findings[i + 1]?.index ?? plain.length)
    // Its status in its fields, which the review-file skill puts first,
    // as the other fields are read,
    // so that a blank line under the heading, which Markdown draws as none, loses it nothing
    const name = /^- Status: (.+)$/m.exec(fieldsOf(block))?.[1]?.trim().toLowerCase()
    const { severity, category } = ratingOf(heading, block)
    const isComment = /^\s*`?[^\s`]+:\d+`?\s*$/.test(heading)
    const lacks = [
      name === undefined ? 'no `- Status:` field under its heading' : !Object.hasOwn(STATUSES, name) ? `status ${name}` : '',
      severity === undefined && !isComment ? 'no `- Severity:` field of the list' : '',
      (category === undefined || !Object.hasOwn(CATEGORIES, category)) && !isComment
        ? 'no `- Category:` field of the list'
        : '',
    ].filter(Boolean)
    for (const lack of lacks) lacking.set(lack, [...(lacking.get(lack) ?? []), id])
    if (name === undefined || !Object.hasOwn(STATUSES, name)) continue
    const counts = (statuses[name] ??= {})
    counts[letter] = (counts[letter] ?? 0) + 1
    if (severity !== undefined) {
      const ofSeverity = (severities[severity] ??= {})
      ofSeverity[letter] = (ofSeverity[letter] ?? 0) + 1
    }
    if (category !== undefined && Object.hasOwn(CATEGORIES, category)) {
      const ofCategory = (categories[category] ??= {})
      ofCategory[letter] = (ofCategory[letter] ?? 0) + 1
    }
  }
  // Each lack once, with the first three findings that have it and how many more do,
  // as "A1, A2, A3 and 642 more have no `- Status:` field under its heading",
  // so that a lack's length does not grow with its findings
  const namesOf = (ids: string[]) =>
    ids.length > 3 ? `${ids.slice(0, 3).join(', ')} and ${ids.length - 3} more` : ids.join(', ')
  return {
    statuses,
    severities,
    categories,
    uncounted: [...lacking].map(([lack, ids]) => `${namesOf(ids)} ${ids.length > 1 ? 'have' : 'has'} ${lack}`),
  }
}

// The message that tells this session what the review file leaves out of its counts,
// as the findings pane names it
export function lacksNotice(uncounted: string[]): string {
  return (
    `The review file leaves findings out of the Autoreview Findings pane's counts: ${uncounted.join('; ')}. ` +
    'Fix the review file per the review-file skill.'
  )
}

// Return the stretch for which the review file has left the same findings out of its counts,
// by the key of what it leaves out, and whether this session's message about it is due:
// a stretch starts anew at another key, and ends with none or during this session's turn,
// and its message is due once it has stood LACKS_MS, unless that key was told already
export function lacksStep(
  since: { key: string; at: number } | undefined,
  key: string | undefined,
  now: number,
  isInTurn: boolean,
  told: string | undefined,
): { since: { key: string; at: number } | undefined; isDue: boolean } {
  if (key === undefined || isInTurn) return { since: undefined, isDue: false }
  if (since?.key !== key) return { since: { key, at: now }, isDue: false }
  return { since, isDue: now - since.at >= LACKS_MS && told !== key }
}

type Kind = NonNullable<Reviewer['task']>
// How the pane and the notices name a task
const TASKS: Record<Kind, string> = { reviewing: 'full review', verifying: 'verifying' }
// A task as sent: its snapshots, one per repository, when it was sent,
// and the path of each snapshot's worktree that it names, by the snapshot's commit
type Sent = { snapshots: string[]; at: number; pathOf: Record<string, string> }
// Tokens, input with cache writes and output,
// and the cost in US dollars, as Claude Code estimates it, of every request of an agent,
// which takes in what the token counts leave out,
// as cache reads, fees and requests that are no step, as a web tool's or auto mode's classifier's,
// or for the developer, the session's cost that no reviewer's tree took,
// every mod's `$.model` calls among it,
// or, where the agent list gives no agent's cost,
// the session's cost as it rose up to each of the agent's responses, other loops' requests among it
type Total = { input: number; output: number; cost: number }
const NONE: Total = { input: 0, output: 0, cost: 0 }
// A task out: its snapshots, its kind, when it came,
// the totals of the reviewer it is for when its round started, once it has,
// and when it goes on with a withdrawn task's round,
// how long that round ran before the withdrawal and when it began
type Task = { snapshots: string[]; kind: Kind; at: number; start?: Total; carriedMs?: number; roundAt?: number }
// Whether a task names a commit among its snapshots, either of the two maybe abbreviated
function holds(task: Task, commit: string): boolean {
  return isSameCommit(task.snapshots, commit)
}

// Whether two lists of snapshots name the same commits, each maybe abbreviated
function isSameSnapshots(one: string[], other: string[]): boolean {
  return one.length === other.length && other.every(commit => isSameCommit(one, commit))
}

// Start a round of this session's at a task sent at `at`, a report when it runs /check-fixes,
// which ends the fixing of the round before
function startRound(all: Rounds, snapshots: string[], at: number, isReport: boolean): void {
  all.roundSnapshots = snapshots
  delete all.withdrawnReport
  // A round that found nothing had nothing to fix, so its span keeps the last fixing's time.
  endFixing(all, at)
  if (isReport) all.reports = (all.reports ?? 0) + 1
  all.roundIsReport = isReport
  all.roundAt = at
}

// End the round's fixing, keeping its time as the last fixing's when the round found something.
function endFixing(all: Rounds, at: number): void {
  if (all.firstResultAt !== undefined) {
    if (all.lastFixMs !== undefined) all.prevFixMs = all.lastFixMs
    all.lastFixMs = fixedMsAt(all, at)
  }
  delete all.firstResultAt
  delete all.fixedMs
}

// Return how long this session has fixed in the round at a time:
// the time of its turns since the round's first result that gave a finding,
// the turn under way up to that time included.
function fixedMsAt(all: Rounds, at: number): number {
  if (all.firstResultAt === undefined) return 0
  const from = all.turnAt === undefined ? undefined : Math.max(all.turnAt, all.firstResultAt)
  return (all.fixedMs ?? 0) + (from === undefined ? 0 : Math.max(0, at - from))
}

// Note the start of a turn of this session's at a time, from which its fixing counts,
// counting first the fixing of a turn whose end is not noted yet,
// as one this turn was queued after.
export function turnStartIn(all: Rounds, at: number): void {
  if (all.turnAt !== undefined && all.firstResultAt !== undefined) all.fixedMs = fixedMsAt(all, at)
  all.turnAt = at
}

// Return what the poll does with the turn start the rounds hold,
// by whether a turn of this session's runs and whether it is noted:
// forget one other than the noted turn's between turns,
// note late a turn under way that is not noted, as one that started before the review was known,
// and keep a noted turn's, whose start this process notes as it goes.
export function turnNoteOf(isInTurn: boolean, isTurnNoted: boolean): 'forget' | 'late' | 'keep' {
  if (!isInTurn) return 'forget'
  return isTurnNoted ? 'keep' : 'late'
}

// Note late, at its start, a turn of this session's that started before the review was known,
// forgetting first the start of a turn other than the one noted, as one an earlier process left.
export function turnLateIn(all: Rounds, noted: number, startedAt: number): void {
  forgetStaleTurnIn(all, noted)
  turnStartIn(all, startedAt)
}

// Note the end of a turn of this session's at a time, counting its fixing,
// from its start, else from the time given, as for a turn that started before the review was known.
// A turn not noted gives the turn noted, so that a start other than it, an earlier process's,
// is forgotten first.
export function turnEndIn(all: Rounds, at: number, startedAt: number | undefined, noted?: number): void {
  if (noted !== undefined) forgetStaleTurnIn(all, noted)
  // A turn queued after it that started before its end was noted, as late as that end,
  // counted it up to that start, and runs on from it
  if (all.turnAt !== undefined && all.turnAt !== startedAt && all.turnAt >= at) return
  all.turnAt ??= startedAt
  if (all.firstResultAt !== undefined) all.fixedMs = fixedMsAt(all, at)
  delete all.turnAt
}

// Whether a reviewer the state file names has a task out, as the DEV row counts them,
// since a rounds file's entries outlive theirs,
// and a state file it cannot read, as while it is rewritten, counts as one with a task out,
// which counts the time between turns as fixing rather than leaving it out by mistake
function isTaskOutIn(all: Rounds, state: StateFile | undefined): boolean {
  if (state === undefined) return true
  return (state.reviewers ?? []).some(one => (all.reviewers[one.name]?.pending.length ?? 0) > 0)
}

// Whether a list of commits holds a commit, either of the two maybe abbreviated
function isSameCommit(commits: string[], commit: string): boolean {
  return commits.some(one => one.startsWith(commit) || commit.startsWith(one))
}

// Return a model ID of `claude-`, a family and a version the way Anthropic writes it,
// such as `Opus 5.5` for `claude-opus-5-5`, and `Opus 4` for `claude-opus-4-20250514`,
// whose last part is a date,
// and any other ID less a leading `claude-`, with a capital first letter.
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
// else in tokens, as `143k`, with `~` before an estimate, as `~13%`.
function contextText(context: Context | undefined): string {
  if (context === undefined) return ''
  const text = context.percent !== undefined ? `${context.percent}%` : tokensText(context.tokens)
  return context.isEstimate ? `~${text}` : text
}

// Return the next notice of a reviewer quiet for a given time, if one is due now,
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

// Return when this session first nudged a reviewer it has had no report from since,
// while it is busy, or idle with its task out, and the review runs,
// so that failed and paused show over a nudge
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

// Return a table's rows as lines, two spaces between its columns, or one beside a column of lines,
// each cell padded to its column's width, from the left in a column of numbers,
// and each column at least as wide as its caller expects its widest value to be,
// so that a change of a cell within that, as of a state from idle to verifying, moves no column.
// Given a width, a narrower table gives the spare columns to its first column,
// so that its other columns keep their widths,
// and a wider one narrows its gaps of two spaces to one, from the right, while it is wider,
// and stays wider once none is left.
type Column = { isNumber?: boolean; isLine?: boolean; width: number }
function linesOf(rows: string[][], columns: Column[], width?: number): string[] {
  const lengthOf = (cell: string) => Array.from(cell).length
  const widths = columns.map((one, i) => Math.max(one.width, ...rows.map(row => lengthOf(row[i] ?? ''))))
  const gaps = columns.map((one, i) => (i === 0 ? 0 : one.isLine || columns[i - 1]?.isLine ? 1 : 2))
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const spare = width === undefined ? 0 : width - sum(widths) - sum(gaps)
  if (spare > 0) widths[0] = (widths[0] ?? 0) + spare
  for (let i = gaps.length - 1, over = -spare; i > 0 && over > 0; i--) {
    if (gaps[i] === 2) {
      gaps[i] = 1
      over--
    }
  }
  return rows.map(row =>
    row
      .map((cell, i) => {
        const pad = ' '.repeat((widths[i] ?? 0) - lengthOf(cell))
        return ' '.repeat(gaps[i] ?? 0) + (columns[i]?.isNumber ? pad + cell : cell + pad)
      })
      .join('')
      .trimEnd(),
  )
}

// Return the line under a table's header, of as many characters as its longest line.
function ruleOf(lines: string[]): string {
  return '─'.repeat(Math.max(0, ...lines.map(line => Array.from(line).length)))
}

// Split a table's total row into three parts: its label, in place of its first cell's padding,
// its leader, the blank from there to its first figure or dotted line, and the rest of the row.
// The leader has its first dot two columns after the label, then a dot every three columns,
// its last one at least three columns before where it ends,
// so that a pane draws the dots dim and the eye follows the row across its empty cells.
// A row with no room for the label, its first cell under five wide, is its rest alone.
function totalRowOf(line: string | undefined): [string, string, string] {
  const match = /^ {5}( *)(.*)$/su.exec(line ?? '')
  if (match === null) return ['', '', line ?? '']
  const [, blank = '', rest = ''] = match
  const leader = Array.from(blank, (_, i) => (i >= 2 && (i - 2) % 3 === 0 && i <= blank.length - 3 ? '·' : ' '))
  return ['total', leader.join(''), rest]
}

// Return the Cockpit's title, which says whether the review is paused, as its heading does,
// since its tab stands in for the heading.
async function titleOf($: EngineInterface): Promise<string> {
  return (await read($, board)).isPaused === true ? `${TITLE} (paused)` : TITLE
}

// Return whether the surface draws the panes' tabs, which name them,
// as it does while more than one pane is open, so that a pane draws no heading of its own,
// only the empty line that follows the heading, under the tabs.
// It counts this plugin's panes that are drawn, as one that waits undrawn may have no tab,
// and cannot count another plugin's, beside which a pane still draws its heading under its tab.
async function hasTabs($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes()).filter(pane => pane.isPlaced).length > 1
}

// Retitle the Cockpit when it is open and its title no longer says whether the review is paused.
async function retitleCockpit($: EngineInterface): Promise<void> {
  const title = await titleOf($)
  const cockpit = (await $.ui.panes()).find(pane => pane.id === PANE)
  if (cockpit !== undefined && cockpit.title !== title) await $.ui.open({ id: PANE, title, columns: COLUMNS })
}

// Whether the terminal runs Claude Code's fullscreen renderer,
// the only one that docks the panes beside the transcript, and so the only one they work in,
// as the terminal's drawing tells, which holds for the whole session; undefined until it tells
let fullscreen: boolean | undefined
// What a command that opens a pane answers in another renderer
const FULLSCREEN_ONLY =
  "The Autoreview panes work only in Claude Code's fullscreen renderer. " +
  'Switch with /tui fullscreen, which Claude Code refuses while a reviewer runs: ' +
  'if one does, pause the review, and switch once every reviewer has dropped its task.'
// Why the plugin refuses a launch of a reviewer in another renderer
const RENDERER_REFUSAL =
  "The Autoreview panes work only in Claude Code's fullscreen renderer, " +
  'and this session runs the classic one, ' +
  'which Claude Code refuses to switch from with /tui fullscreen while a reviewer runs. ' +
  'Tell the user so and ask whether to switch first, starting no reviewer meanwhile, ' +
  'as this plugin refuses every launch of one for the rest of this turn. ' +
  'Once the user has switched, which restarts this session, or chosen to stay in this renderer, ' +
  'start the reviewer again with the same Agent call, its letter and worktree as they stand.'

// Return whether the terminal runs the fullscreen renderer for a command that opens a pane,
// as its drawing told, else as the command tells, before any drawing, else assuming it does,
// as a host that tells neither may dock the panes.
// The terminal's drawing goes before the command,
// which may come from another surface, which reports a layout of its own,
// and what the command tells holds for its answer alone.
function isFullscreenAt(e: { presentation?: { isFullscreen: boolean } }): boolean {
  return (fullscreen ?? e.presentation?.isFullscreen) !== false
}

// Open the Cockpit and the findings pane in the fullscreen renderer, once a drawing tells it,
// the Cockpit first, as tabs follow the order panes are placed in,
// each unless it is up or the user closed it by hand,
// and retitle the Cockpit once the review pauses or resumes.
// The pane placed last shows, so the findings pane shows when both are placed together.
export async function keepPanesUp($: EngineInterface, isFullscreen = fullscreen): Promise<void> {
  const up = await $.ui.panes()
  if (up.some(pane => pane.id === PANE)) await retitleCockpit($)
  if (isFullscreen !== true) return
  if (!up.some(pane => pane.id === PANE) && !(await read($, closed))) {
    await $.ui.open({ id: PANE, title: await titleOf($), columns: COLUMNS })
  }
  if (!(await read($, findingsClosed)) && !up.some(pane => pane.id === FINDINGS_PANE)) {
    await $.ui.open({ id: FINDINGS_PANE, title: FINDINGS_TITLE, columns: COLUMNS })
  }
}

// Put the Cockpit's tab before the findings pane's, once the Cockpit has opened,
// by closing the findings pane and opening it again when it was placed first,
// as a pane that is open already only takes a new title from an open.
// Only the user's commands call it, as a pane they open is placed at any width,
// where one this plugin opens by itself waits for a wide enough terminal.
// A close of this plugin's own leaves the user's choice to have the pane closed as it is.
async function putCockpitFirst($: EngineInterface): Promise<void> {
  const placed = (await $.ui.panes()).filter(pane => pane.isPlaced)
  const cockpit = placed.findIndex(pane => pane.id === PANE)
  const findings = placed.findIndex(pane => pane.id === FINDINGS_PANE)
  if (cockpit < 0 || findings < 0 || findings > cockpit) return
  await $.ui.close({ id: FINDINGS_PANE })
  await $.ui.open({ id: FINDINGS_PANE, title: FINDINGS_TITLE, columns: COLUMNS })
}

// Show the pane a command of the user's asked for, when another tab hides it,
// by opening it again with the keys, which raises it unless the engine refuses,
// as over text in the composer, and answer the command:
// when it raised the pane, that Esc gives the keys back to the prompt, else that it stays behind.
async function showPane($: EngineInterface, id: string, title: string, name: string): Promise<string> {
  const paneOf = async () => (await $.ui.panes()).find(each => each.id === id)
  const pane = await paneOf()
  if (pane === undefined || !pane.isPlaced || pane.isShown) return `${name} opened.`
  await $.ui.open({ id, title, columns: COLUMNS, focus: true })
  if ((await paneOf())?.isShown === true) return `${name} opened. Esc gives the keys back to the prompt.`
  return `${name} opened behind another tab.`
}

// The endpoint that `/usage` reads the plan's usage of the whole account from,
// with the session's sign-in.
// No doc names it, so it may change, and a fetch that fails leaves the readings be.
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
// The windows a fetch of the plan's usage gives
const FETCHED_WINDOWS = ['five_hour', 'seven_day']
// How often the plan's usage is fetched while a review is known,
// and how far the fetches back off while they fail, as the endpoint limits their rate
const USAGE_MS = 60000
const USAGE_MAX_MS = 600000
// How long a fetch of the plan's usage waits for its answer, past the host's own limit of 30 s,
// before it counts as failed, so that one the host never settles stops none after it
const USAGE_READ_MS = 40000
let usageDueAt = 0
let usageEveryMs = USAGE_MS
let isFetchingUsage = false

// Fetch the plan's usage of the whole account about once a minute,
// so that the pane and the limits follow what other sessions spend while this one is idle:
// none while a response measured it within the minute, none without a claude.ai sign-in,
// and backed off up to USAGE_MAX_MS while fetches fail.
// The reading is kept only when no measurement came while it was on the way,
// and the windows it gives replace theirs, the rest, as the spend limit, staying as last measured.
// A window it gives as null runs no more, or the account has none,
// and so the measurements leave it out:
// it counts as reset at the fetch, at 0%, while the reading holds it,
// or for the window at whose limit the review is paused,
// so that the pause lifts even after a restart,
// and is left out otherwise.
async function fetchUsage(
  $: EngineInterface,
  now: number,
  pausedWindow: string | undefined,
): Promise<void> {
  if (isFetchingUsage || now < usageDueAt) return
  const last = await read($, usage)
  if (now - last.at < USAGE_MS) {
    usageDueAt = last.at + USAGE_MS
    return
  }
  isFetchingUsage = true
  let dueIn = usageEveryMs
  try {
    const auth = await within($, $.session.authorize())
    if (auth === undefined) throw new Error('the sign-in did not answer')
    if (auth === null || auth.kind !== 'bearer') {
      dueIn = Infinity
      return
    }
    const headers = { 'anthropic-beta': 'oauth-2025-04-20' }
    const request = $.http.fetch(USAGE_URL, { auth: auth.handle, headers })
    const response = await within($, request, USAGE_READ_MS)
    if (response === undefined) throw new Error('the usage endpoint did not answer')
    if (!response.ok) throw new Error(`the usage endpoint answered ${response.status}`)
    const body = JSON.parse(response.text) as Record<string, unknown>
    const given = (kind: string) => body[kind] !== undefined
    await update($, usage, current => {
      if (current.at > now) return current
      const isPaused = (kind: string) => kind === pausedWindow
      const isHeld = (kind: string) =>
        current.windows.some(one => one.kind === kind) || isPaused(kind)
      // Each window's share to a tenth, as responses measure it,
      // else the share rounded up, from `utilization`
      const windows = FETCHED_WINDOWS.filter(given).flatMap(kind => {
        const one = body[kind] as Record<string, unknown> | null
        if (one === null) return isHeld(kind) ? [{ kind, percentUsed: 0, resetsAt: now }] : []
        const precise = one.utilization_precise
        const percentUsed = typeof precise === 'number' ? precise : one.utilization
        if (typeof percentUsed !== 'number') return []
        const resetsAt = typeof one.resets_at === 'string' ? Date.parse(one.resets_at) : NaN
        return [{ kind, percentUsed, ...(!Number.isNaN(resetsAt) && { resetsAt }) }]
      })
      const isFetched = (kind: string) =>
        windows.some(one => one.kind === kind) || body[kind] === null
      const others = current.windows.filter(one => !isFetched(one.kind))
      return { at: now, windows: [...windows, ...others] }
    })
    usageEveryMs = dueIn = USAGE_MS
  } catch (error) {
    $.ui.log(`autoreview: fetching the plan's usage failed: ${String(error)}`, { to: 'debug' })
    usageEveryMs = dueIn = Math.min(usageEveryMs * 2, USAGE_MAX_MS)
  } finally {
    usageDueAt = now + dueIn
    isFetchingUsage = false
  }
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

// How long a change that steps, turns or tools make waits before the rounds file is written,
// as a turn's steps come close together
const WRITE_MS = 2000

// What the rounds file tells of an agent of this session that ran while the review was known,
// a reviewer, a subagent or a subagent's own:
// the tokens of its responses and the cost of all its requests, as the agent list gives it,
// or, where the list gives no agent's cost,
// the session's cost as it rose up to each of its responses,
// and those of its children the agent list dropped,
// the agent that spawned it, '' for the main loop,
// once known, the model and the input tokens, cache reads included, of its last response,
// and when it last made a request, got a response, or started or ended a tool or a turn
type AgentFacts = Total & { parent?: string; model?: string; context?: number; activeAt?: number }

// What the rounds file tells of this session's main loop since the review began:
// the tokens of its responses and the session's cost that no listed agent took,
// every mod's `$.model` calls among it,
// or, where the list gives no agent's cost,
// the session's cost as it rose up to each of its responses,
// how long its turns took, in milliseconds,
// and the model and the effort it last ran with
type DevFacts = Total & { ms: number; model?: string; effort?: string }

// The agents whose last run an error of the API or an interrupt ended,
// having handed back no report,
// as one gone from the agent list with its task out failed only then,
// while a run that reports its worktree gone ends with its task out by design
const failedRuns = new Set<string>()

// The session's cost after its last response, from which the next one's rise counts, once read,
// and each agent's own cost as the agent list last gave it, from which its next rise counts
let lastCost: number | undefined
const agentCosts = new Map<string, number>()
// What the agents' listed rises ran ahead of the session's, as a response lands between the reads,
// which the next rise of the session's pays before the main loop takes any
let costDebt = 0
// The report each agent last handed back by its SubagentHandback call, by its ID,
// which its turn's end reads in place of its answer
const handbacks = new Map<string, string>()
// Whether its main loop runs a turn now, and when it last started and ended one,
// in milliseconds since the epoch
let isInTurn = false
let turnStartedAt: number | undefined
let turnEndedAt: number | undefined
// The main loop's turn under way, or the last one, by its ID, undefined before the first
let mainTurn: string | undefined
// Whether its turn under way is noted in the rounds:
// at its start while the review is known, else late, once the poll knows the review,
// as for a turn that starts before the plugin recalls it after a restart
let isTurnNoted = false

// What a review's state file, `<review>.state.json`, tells, as the fixing session writes it,
// per the autoreview skill: the fixing session's IDs, the reviewers,
// whether the review is paused and how, the shares of the plan's usage
// at which it pauses, for which windows a pause at the limit lifts by itself,
// and the snapshots of a change with nothing new to review
type StateFile = {
  sessions?: string[]
  reviewers?: { name: string; agent?: string; started?: string; effort?: string; model?: string; before?: Before }[]
  paused?: 'user' | 'five-hour' | 'weekly'
  limits?: { week?: number; fiveHour?: number }
  autoresume?: { week?: boolean; fiveHour?: boolean }
  nothingNewAt?: NothingNew[]
  before?: Before
}

// What the rounds file lacks of what a reviewer or this session did
// before the plugin of this version ran the review:
// its tokens and cost, how long its rounds took, or this session's turns, in milliseconds,
// and a reviewer's rounds, its last round's time, when it ended and its findings,
// and the time of the round before it.
// An adopted reviewer's holds its rounds and their times only under a new name,
// and this session's holds no rounds, as the rounds file keeps its reports.
export type Before = Total & {
  rounds: number
  ms: number
  lastMs?: number
  lastAt?: number
  prevMs?: number
  lastSeverities?: Record<string, number>
}

// The facts of a reviewer's row that what it did before its adoption adds to
type Adopted = {
  rounds: number
  totalMs?: number
  totals: Total
  roundMs?: number
  prevRoundMs?: number
  lastRoundAt?: number
  lastSeverities?: Record<string, number>
  hasRoundsBefore?: boolean
}

// Return a reviewer's facts with what it did before its adoption added, its round under way aside:
// its rounds, their time, tokens and cost, and whether it ended rounds before;
// its last round's time and the one before it, until it starts a round of its own,
// and then its last round's time as the round before, until it starts a second;
// and when its last round ended, and its findings, until it ends one of its own.
export function withBefore<T extends Adopted>(own: T, before: Before | undefined): T {
  if (before === undefined) return own
  const isOwnRound = own.roundMs !== undefined
  return {
    ...own,
    rounds: own.rounds + before.rounds,
    ...(before.rounds > 0 && { hasRoundsBefore: true }),
    totalMs: (own.totalMs ?? 0) + before.ms,
    totals: sumOf([own.totals, before]),
    ...(!isOwnRound && before.lastMs !== undefined && { roundMs: before.lastMs }),
    ...(own.prevRoundMs === undefined &&
      (isOwnRound ? before.lastMs : before.prevMs) !== undefined && {
        prevRoundMs: isOwnRound ? before.lastMs : before.prevMs,
      }),
    ...(own.lastRoundAt === undefined && before.lastAt !== undefined && { lastRoundAt: before.lastAt }),
    ...(own.lastSeverities === undefined &&
      before.lastSeverities !== undefined && { lastSeverities: before.lastSeverities }),
  }
}

// Return the counts of new findings by severity that a file gives, with unrated ones as `unrated`,
// or undefined when the value is no object or holds an entry that is no such count,
// so that the rounds row shows no counts rather than 0 for what it cannot read.
function severitiesIn(value: unknown): Record<string, number> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const counts = Object.entries(value)
  const isCount = ([name, count]: [string, unknown]) =>
    (Object.hasOwn(SEVERITIES, name) || name === 'unrated') && Number.isInteger(count) && Number(count) >= 0
  return counts.every(isCount) ? (Object.fromEntries(counts) as Record<string, number>) : undefined
}

// Return the figures a state file gives as `before`, or undefined when it gives none.
export function beforeIn(value: unknown): Before | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const figures = value as Record<string, unknown>
  const count = (one: unknown) => (typeof one === 'number' && Number.isFinite(one) ? one : 0)
  return {
    rounds: count(figures.rounds),
    ms: count(figures.ms),
    input: count(figures.input),
    output: count(figures.output),
    cost: count(figures.cost),
    ...(typeof figures.lastMs === 'number' && Number.isFinite(figures.lastMs) && { lastMs: figures.lastMs }),
    ...(typeof figures.lastAt === 'number' && Number.isFinite(figures.lastAt) && { lastAt: figures.lastAt }),
    ...(typeof figures.prevMs === 'number' && Number.isFinite(figures.prevMs) && { prevMs: figures.prevMs }),
    ...(severitiesIn(figures.lastSeverities) !== undefined && { lastSeverities: severitiesIn(figures.lastSeverities) }),
  }
}

// A snapshot of a change with nothing new to review,
// with the checkout the work is in now when the state file names it, as after a merge
type NothingNew = { path?: string; commit: string }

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
  const { sessions, reviewers, paused, limits, autoresume, nothingNewAt, before } = parsed as Record<string, unknown>
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : undefined
  const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined)
  // Each with the checkout the work is in now,
  // or a bare commit, as the state file wrote them before
  const nothingNewOf = (value: unknown): NothingNew[] | undefined =>
    Array.isArray(value)
      ? value.flatMap((one): NothingNew[] => {
          if (typeof one === 'string') return [{ commit: one }]
          if (typeof one !== 'object' || one === null) return []
          const { checkout, commit } = one as Record<string, unknown>
          if (typeof commit !== 'string') return []
          return [{ commit, ...(typeof checkout === 'string' && { path: checkout }) }]
        })
      : undefined
  const share = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const shares = typeof limits === 'object' && limits !== null ? (limits as Record<string, unknown>) : {}
  const resumes =
    typeof autoresume === 'object' && autoresume !== null ? (autoresume as Record<string, unknown>) : {}
  return {
    sessions: strings(sessions),
    reviewers: Array.isArray(reviewers)
      ? reviewers.flatMap(one => {
          if (typeof one !== 'object' || one === null) return []
          const { name, agent, started, effort, model, before: its } = one as Record<string, unknown>
          if (typeof name !== 'string') return []
          const earlier = beforeIn(its)
          return [
            {
              name,
              agent: stringOf(agent),
              started: stringOf(started),
              effort: stringOf(effort),
              model: stringOf(model),
              ...(earlier !== undefined && { before: earlier }),
            },
          ]
        })
      : undefined,
    paused: paused === 'user' || paused === 'five-hour' || paused === 'weekly' ? paused : undefined,
    limits: { week: share(shares.week), fiveHour: share(shares.fiveHour) },
    autoresume: { week: resumes.week === true, fiveHour: resumes.fiveHour === true },
    nothingNewAt: nothingNewOf(nothingNewAt),
    before: beforeIn(before),
  }
}

// Forget what the plugin keeps of the ended review at a path:
// the store's keys of its usage limits and of its work's behind notice, its rounds held here,
// and its rounds file, which a write under way as the end deleted it may have made anew,
// once the writes queued before are done,
// so that a later review of the same file starts with none of them
export async function forgetEnded($: EngineInterface, path: string): Promise<void> {
  const names = ['LimitTold', 'TookFrom', 'Pending', 'KeptPaused', 'ResumeTold', 'BlockTold']
  const keys = [
    ...FETCHED_WINDOWS.flatMap(kind => names.map(name => `${kind}${name}:${path}`)),
    `behindTold:${path}`,
    `lacksTold:${path}`,
  ]
  for (const key of keys) await $.store.delete(key).catch(() => undefined)
  if (roundsPath === path) {
    rounds = undefined
    roundsPath = ''
    roundsStamp = ''
  }
  const file = path.replace(/\.review$/, '.rounds.json')
  roundsQueue = roundsQueue
    .then(() => $.process.run(['rm', '-f', file], { timeoutMs: 20000 }))
    .then(
      () => undefined,
      () => undefined,
    )
  await roundsQueue
}

// Return what the state file of the review at a path holds.
async function stateAt($: EngineInterface, path: string): Promise<StateFile | undefined> {
  return stateIn(await $.fs.read(path.replace(/\.review$/, '.state.json')).catch(() => ''))
}

// What the plugin keeps of a review in its rounds file, `<review>.rounds.json`,
// from the tasks, withdrawals, results and steps that pass through the fixing session:
// for each reviewer, by name, its tasks out, when its last task ended,
// how many rounds it was given,
// when it got its first task, when its last round ended and how long it and the one before took,
// how long all its rounds took, how many new findings its last result gave,
// how long the round a withdrawal took out ran, when it began and the totals it started at,
// for the task sent next,
// when a withdrawal took the last of its tasks out, when the last message other than a task
// or a withdrawal went to it, and what its last round spent;
// the newest task sent, the highest number each letter's findings had in the results,
// the agents of this session that ran while the review was known, by ID,
// but for those the agent list dropped that another agent spawned,
// whose figures their parents' entries took in,
// and this session's main loop since the review began
export type Rounds = {
  reviewers: Record<
    string,
    {
      pending: Task[]
      freedAt: number
      rounds: number
      startedAt?: number
      lastRoundAt?: number
      lastRoundMs?: number
      prevRoundMs?: number
      totalMs?: number
      // How many new findings its last result gave of each severity,
      // and as unrated those with no severity of the list,
      // in their `- Severity:` fields or at their headings' end
      lastSeverities?: Record<string, number>
      // How many findings its last result gave, new or not, as one left partly fixed or disputed
      lastLeft?: number
      // The snapshots its last result answered
      lastSnapshots?: string[]
      withdrawnAt?: number
      // How long the round of the task a withdrawal took out ran, when it began,
      // the totals it started at, and the task's kind and snapshots,
      // which the task sent next goes on with, as that task sent again,
      // unless a result for the task, finished before the withdrawal reached it, ends the round
      carried?: { kind: Kind; ms: number; at: number; start?: Total; snapshots?: string[] }
      talkedAt?: number
      lastRoundTotal?: Total
    }
  >
  lastTask?: Sent
  highest: Record<string, number>
  // This session's rounds, as the reports it sent, one per round,
  // less those withdrawn, but for one whose late check came back before the next round began
  reports?: number
  // The snapshots of the round under way
  roundSnapshots?: string[]
  // When the round under way began, as its first task went out
  roundAt?: number
  // Whether the round under way is a report, which its withdrawal takes back once
  roundIsReport?: boolean
  // The snapshots of a report its withdrawal took back, until the next round starts,
  // so that a late result of it gives the report back
  withdrawnReport?: string[]
  // When the round's first result that gave a finding came, from which the fixing counts,
  // how long this session's turns that ended since then took,
  // and when its turn under way started, while one runs
  firstResultAt?: number
  fixedMs?: number
  turnAt?: number
  // How long the last fixing took:
  // the time of this session's turns from a round's first result that found something
  // to the next round's start, a launch on a full review with no task out, or a pause;
  // and how long the fixing before it took
  lastFixMs?: number
  prevFixMs?: number
  agents?: Record<string, AgentFacts>
  // Each agent's own cost as the agent list last gave it, by its ID,
  // from which its next rise counts,
  // kept apart from its figures, which folding into its parent takes out,
  // so that a reload of the plugin goes on from it
  listedCosts?: Record<string, number>
  dev?: DevFacts
}

// The rounds of this session's review, as its rounds file holds them, once read,
// and the review file's path
let rounds: Rounds | undefined
let roundsPath = ''
// The rounds file's stamp as the plugin last read or wrote it
let roundsStamp = ''
// How many writes of the rounds file are queued or under way,
// during which the file may hold a write whose stamp is not noted yet
let roundsWriting = 0
// How many writes of the rounds file have ended
let roundsWritten = 0
// The queued writes, run one after another, so that each notes the stamp of its own
let roundsQueue: Promise<void> = Promise.resolve()
// The timer of the write that keepRounds holds back while steps come fast
let roundsTimer: Timer | undefined
// The stamp of the rounds file when it was found there but unread, and since when it was so
let unreadStamp = ''
let unreadSince = 0

// Return the rounds of the review at a path, read from its rounds file the first time.
export async function roundsOf($: EngineInterface, path: string): Promise<Rounds> {
  const file = path.replace(/\.review$/, '.rounds.json')
  const written = roundsWritten
  const stamp = await stampOf($, file)
  // Whether a write of the plugin's own is under way or ended since the stamp was read
  const isOwnWrite = () => roundsWriting > 0 || roundsWritten !== written
  // Read the file again only on another hand's change, never around a write of the plugin's own,
  // as a hook that holds the cached rounds across an await would write over what it read.
  if (rounds !== undefined && roundsPath === path && (isOwnWrite() || stamp === roundsStamp)) return rounds
  // A review with no rounds file whose state file is gone too, as once it ended,
  // gets rounds of its own, held nowhere,
  // so that a hook before the poll forgets the review leaves nothing for a later review of the file
  if (stamp === '' && (await stampOf($, path.replace(/\.review$/, '.state.json'))) === '') {
    return { reviewers: {}, highest: {} }
  }
  let kept: Rounds | undefined
  try {
    const parsed = JSON.parse(await $.fs.read(file)) as Rounds
    if (typeof parsed?.reviewers === 'object' && parsed.reviewers !== null) kept = parsed
  } catch {
    // No round has passed through this session yet, or the file is half written.
  }
  // While the file is there but unread, as half written or broken, keep the rounds read before,
  // or empty ones at a start, and hold the writes, so that the next call reads the file again.
  // A write of the plugin's own that came meanwhile keeps the rounds read before too.
  // Once it stays unread at one stamp for as long as the slowest poll's wait, it is broken:
  // it is set aside, logged, so that the writes go on, and nothing of it is written over.
  const isUnread = kept === undefined && stamp !== ''
  let isMoved = false
  if (isUnread && !isOwnWrite()) {
    const now = await $.clock.now()
    if (stamp !== unreadStamp) {
      unreadStamp = stamp
      unreadSince = now
    } else if (now - unreadSince >= IDLE_POLL_MS) {
      const moved = await $.process.run(['mv', file, `${file}.broken`], { timeoutMs: 20000 }).catch(() => undefined)
      if (moved?.exitCode === 0) {
        isMoved = true
        unreadStamp = ''
        $.ui.log(`autoreview: the rounds file ${file} is unreadable, set aside as ${file}.broken`, { to: 'debug' })
      } else {
        // A set-aside that failed waits again before the next try.
        unreadSince = now
        $.ui.log(`autoreview: the rounds file ${file} is unreadable, and setting it aside failed`, { to: 'debug' })
      }
    }
  }
  if (rounds !== undefined && roundsPath === path && (isUnread || isOwnWrite())) {
    if (isMoved) roundsStamp = ''
    return rounds
  }
  roundsPath = path
  // An unread file holds the writes by a stamp that no file has, until it is set aside.
  roundsStamp = isMoved ? '' : isUnread ? 'unread' : stamp
  rounds = kept ?? { reviewers: {}, highest: {} }
  return rounds
}

// A file's size and time of change, or empty when it is gone,
// so that a change of the rounds file by another hand, as a backfill, is read again
async function stampOf($: EngineInterface, path: string): Promise<string> {
  const stats = await $.fs.stat(path).catch(() => undefined)
  return stats === undefined ? '' : `${stats.size}:${stats.mtimeMs}`
}

// Write the rounds file of this session's review, after the writes before,
// through a file of its own renamed over it.
export function writeRounds($: EngineInterface): Promise<void> {
  roundsWriting += 1
  roundsQueue = roundsQueue
    .then(() => writeNow($))
    .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
    .finally(() => {
      roundsWriting -= 1
      roundsWritten += 1
    })
  return roundsQueue
}

async function writeNow($: EngineInterface): Promise<void> {
  if (rounds === undefined || roundsPath === '') return
  const path = roundsPath.replace(/\.review$/, '.rounds.json')
  try {
    // Write nothing for a review whose state file is gone, as once it ended,
    // which the next poll forgets, so that a hook meanwhile makes no rounds file anew
    if ((await stampOf($, roundsPath.replace(/\.review$/, '.state.json'))) === '') return
    // Leave another hand's change, as a backfill, for the next read rather than write over it;
    // this write's own change is then lost,
    // which only a change landing between the hook's read and this write costs.
    if ((await stampOf($, path)) !== roundsStamp) {
      $.ui.log(`autoreview: the rounds file ${path} is another hand's or unread, so a write was skipped`, {
        to: 'debug',
      })
      return
    }
    await $.fs.write(`${path}.new`, JSON.stringify(rounds, null, 2))
    await $.process.run(['mv', `${path}.new`, path], { timeoutMs: 20000 })
    roundsStamp = await stampOf($, path)
  } catch (error) {
    $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
  }
}

// Note the end of a turn of this session's, which counts its fixing, while the review is known,
// unless a turn queued started meanwhile, which goes on with it and notes its own end.
// A turn noted neither at its start nor late,
// as its hook read that before a queued turn could change it,
// counts from its start, as no other turn of this process runs.
async function noteTurnEnd(
  $: EngineInterface,
  at: number,
  startedAt: number | undefined,
  wasNoted: boolean,
): Promise<void> {
  const path = await read($, review)
  if (path === '' || isInTurn) return
  const all = await roundsOf($, path)
  turnEndIn(all, at, startedAt, wasNoted ? undefined : await read($, notedTurn))
  await writeRounds($)
}

// Note the start of a turn of this session's, from which its fixing counts,
// while the review is known, and return whether it did.
async function noteTurnStart($: EngineInterface, at: number): Promise<boolean> {
  const path = await read($, review)
  if (path === '') return false
  const all = await roundsOf($, path)
  await forgetStaleTurn($, all)
  turnStartIn(all, at)
  await update($, notedTurn, () => at)
  keepRounds($)
  return true
}

// Forget the start of a turn that this process did not note,
// as one whose process ended before the turn did, so that the time since counts as no fixing.
// The noted turn is held for the session, which keeps it through a reload of the plugin,
// but not into a later process.
async function forgetStaleTurn($: EngineInterface, all: Rounds): Promise<void> {
  if (forgetStaleTurnIn(all, await read($, notedTurn))) keepRounds($)
}

// Forget the start of a turn other than the one noted, and return whether it did.
export function forgetStaleTurnIn(all: Rounds, noted: number): boolean {
  if (all.turnAt === undefined || all.turnAt === noted) return false
  delete all.turnAt
  return true
}

// An agent's own cost as the agent list gives it, which an engine before it gave one leaves out
function listedCostOf(one: object): number | undefined {
  return (one as { cost?: { usd?: number } }).cost?.usd
}

// How long a read of the engine's may take before it counts as failed
const READ_MS = 3000

// Settle a read within READ_MS, or the time given, else as undefined,
// so that a reply the host drops stalls nothing that waits on it, as a share queued behind it.
function within<T>($: EngineInterface, read: Promise<T>, ms = READ_MS): Promise<T | undefined> {
  return new Promise(resolve => {
    const timer = $.clock.after(ms, () => resolve(undefined))
    read.then(
      value => {
        timer.cancel()
        resolve(value)
      },
      () => {
        timer.cancel()
        resolve(undefined)
      },
    )
  })
}

// Give each agent of this session the rise in its own cost since it was last read,
// as the agent list gives it, and this session's main loop the rest of the session's rise,
// once the review is known; before, only note where the rises count from.
// Where the list gives no agent's cost, the loop that stepped or compacted takes the whole rise.
// The shares run one after another, so that each reads the session's cost and the list
// as the one before left them, and none sets lastCost back.
let costQueue: Promise<void> = Promise.resolve()
function shareCost($: EngineInterface, all: Rounds | undefined, agentId: string | undefined): Promise<void> {
  costQueue = costQueue
    .then(() => shareCostNow($, all, agentId))
    .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
  return costQueue
}

async function shareCostNow($: EngineInterface, all: Rounds | undefined, agentId: string | undefined): Promise<void> {
  const usage = await within($, $.session.usage())
  const listed = await within($, $.agent.list())
  // If either read fails, leave the session's cost where it was,
  // so that the next call bills this rise
  if (usage === undefined || listed === undefined) return
  const cost = usage.cost?.usd
  let agentsRise = 0
  let isListed = false
  for (const one of listed) {
    const usd = listedCostOf(one)
    if (usd === undefined) continue
    isListed = true
    const kept = all === undefined ? undefined : (all.listedCosts ??= {})
    // The map gives the last cost within a load.
    // After a reload, the file's reading gives it for the steps before session.start fills the map,
    // and for the agents that were not on the list when session.start read it.
    const last = agentCosts.get(one.id) ?? kept?.[one.id] ?? 0
    // A listed cost below the last counts from 0, as one that started anew after a restart
    const rise = usd >= last ? usd - last : usd
    agentCosts.set(one.id, usd)
    if (kept !== undefined) kept[one.id] = usd
    agentsRise += rise
    if (all !== undefined && rise > 0) agentIn(all, one.id).cost += rise
  }
  const rise = cost === undefined || lastCost === undefined ? 0 : Math.max(0, cost - lastCost)
  lastCost = cost ?? lastCost
  if (all === undefined) return
  const owed = rise - agentsRise - costDebt
  costDebt = owed < 0 ? -owed : 0
  const rest = Math.max(0, owed)
  if (isListed || agentId === undefined) devIn(all).cost += rest
  else agentIn(all, agentId).cost += rest
}

// Write the rounds file soon, or at once, as steps come fast.
function keepRounds($: EngineInterface, isNow = false): void {
  if (roundsTimer !== undefined && !isNow) return
  roundsTimer?.cancel()
  roundsTimer = $.clock.after(isNow ? 0 : WRITE_MS, () => {
    roundsTimer = undefined
    void writeRounds($)
  })
}

// Return where a reviewer starts:
// its worktree of the repository of the first snapshot its task names,
// as the skill makes it, `<main worktree>/.claude/worktrees/<review>-<name>`,
// `<review>` being the name of the review file that the task names, without `.review`,
// so that the reviewers of reviews that share a repository never share a worktree;
// or why it cannot start there, as a spawn's refusal,
// as a reviewer started elsewhere stays there for good.
async function worktreeFor($: EngineInterface, name: string, prompt: string): Promise<{ cwd: string } | { deny: string }> {
  const [, where, commit] = [...prompt.matchAll(PATH)][0] ?? []
  const review = REVIEW_LINE.exec(prompt)?.[2]?.split('/').at(-1)?.replace(/\.review$/, '')
  const missing = [
    ...(where === undefined ? ['the snapshot line, "<path>: <commit>",'] : []),
    ...(review === undefined ? ['the review file line, "The review file is <path>.",'] : []),
  ]
  if (where === undefined || review === undefined) {
    return { deny: `autoreview: ${name}'s first task lacks ${missing.join(' and ')} so ${name} cannot start in its worktree: add ${missing.length > 1 ? 'them' : 'it'}, per the autoreview skill, and start ${name} again.` }
  }
  const main = await mainWorktree($, where)
  if (main === undefined) {
    // A bare repository has no main worktree, which reviewers' worktrees go in
    const isBare = await $.process
      .run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: where, timeoutMs: 20000 })
      .then(async ran => {
        const common = ran.exitCode === 0 ? ran.stdout.split('\n')[0] : undefined
        if (common === undefined) return false
        const bare = await $.process.run(['git', '--git-dir', common, 'config', '--bool', 'core.bare'], { cwd: where, timeoutMs: 20000 })
        return bare.exitCode === 0 && bare.stdout.trim() === 'true'
      })
      .catch(() => false)
    if (isBare) {
      return { deny: `autoreview: ${where}, where ${name}'s first task says the snapshot was taken, belongs to a bare repository, which has no main worktree to hold its reviewers' worktrees, so no reviewer can start for it.` }
    }
    return { deny: `autoreview: ${where}, where ${name}'s first task says the snapshot was taken, is gone, no worktree of a repository, or a worktree whose main worktree git cannot tell, as a separate git folder's linked worktree, so ${name} cannot start in its worktree: name a worktree of the repository that holds the snapshot, as "<path>: <commit>", per the autoreview skill, and start ${name} again.` }
  }
  // The first repository's worktree never takes a `-<folder>`, which only a later one adds
  const worktree = `${main}/.claude/worktrees/${review}-${name}`
  const make = `git -C '${main}' worktree add --force --force --detach '${worktree}' '${commit}'`
  if ((await $.fs.stat(worktree).catch(() => undefined)) === undefined) {
    return { deny: `autoreview: ${name}'s worktree ${worktree} is missing: make it with ${make}, then start ${name} again.` }
  }
  // A worktree's own top folder of the snapshot's repository, by its common git folder:
  // not a stray folder inside the main one, which git places below its top,
  // nor another repository, nor a folder that git cannot read,
  // as one whose worktree's entry in the git folder is gone
  const place = (cwd: string) =>
    $.process
      .run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-prefix'], { cwd, timeoutMs: 20000 })
      .then(ran => (ran.exitCode === 0 ? ran.stdout.split('\n') : undefined))
      .catch(() => undefined)
  const [[common] = [], [ownCommon, prefix] = []] = await Promise.all([place(where), place(worktree)])
  if (ownCommon === undefined || ownCommon !== common || prefix !== '') {
    const what =
      ownCommon === undefined
        ? 'a folder that git cannot read as a worktree'
        : ownCommon !== common
          ? 'another repository, not a worktree of this one'
          : 'a folder of another worktree, not a worktree'
    return { deny: `autoreview: ${worktree}, ${name}'s worktree's path, is ${what}: remove it, make the worktree with ${make}, then start ${name} again.` }
  }
  // A worktree that git lists there, not one moved by hand, which git lists where it was,
  // and which a later `git worktree prune` would break under the reviewer
  const listed = await $.process
    .run(['git', 'worktree', 'list', '--porcelain'], { cwd: main, timeoutMs: 20000 })
    .then(ran => (ran.exitCode === 0 ? ran.stdout.split('\n') : []))
    .catch((): string[] => [])
  if (!listed.includes(`worktree ${worktree}`)) {
    return { deny: `autoreview: ${name}'s worktree ${worktree} is not where git lists it, as after a move by hand: run git -C '${main}' worktree repair '${worktree}', then start ${name} again.` }
  }
  return { cwd: worktree }
}

// Return the main worktree of the repository that a path is a worktree of,
// or undefined when git cannot tell or the repository is bare:
// the folder above its common git folder when that is `.git`,
// else the work tree that its `core.worktree` names, as a submodule's does,
// else the path's own top folder when it is that main worktree, as a separate git folder's is.
async function mainWorktree($: EngineInterface, where: string): Promise<string | undefined> {
  const run = (argv: string[]) =>
    $.process
      .run(argv, { cwd: where, timeoutMs: 20000 })
      .then(ran => (ran.exitCode === 0 ? ran.stdout.trim() : undefined))
      .catch(() => undefined)
  const [common, own, top] =
    (await run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel']))
      ?.split('\n') ?? []
  if (common === undefined) return undefined
  // A bare repository has none, wherever its git folder lies, `<project>/.git` included
  if ((await run(['git', '--git-dir', common, 'config', '--bool', 'core.bare'])) === 'true') return undefined
  if (common.endsWith('/.git')) return common.slice(0, -'/.git'.length)
  const worktree = await run(['git', '--git-dir', common, 'config', 'core.worktree'])
  if (worktree) {
    // A relative `core.worktree` counts from the common git folder
    const out: string[] = []
    for (const part of (worktree.startsWith('/') ? worktree : `${common}/${worktree}`).split('/')) {
      if (part === '..') out.pop()
      else if (part !== '' && part !== '.') out.push(part)
    }
    return `/${out.join('/')}`
  }
  return own === common ? top : undefined
}

// Return a reviewer's rounds, kept from now on.
function reviewerIn(all: Rounds, name: string): Rounds['reviewers'][string] {
  all.reviewers[name] ??= { pending: [], freedAt: 0, rounds: 0 }
  return all.reviewers[name]
}

// Return an agent's facts, kept from now on.
function agentIn(all: Rounds, id: string): AgentFacts {
  const agents = (all.agents ??= {})
  agents[id] ??= { ...NONE }
  return agents[id]
}

// Return the facts of this session's main loop, kept from now on.
function devIn(all: Rounds): DevFacts {
  all.dev ??= { ...NONE, ms: 0 }
  return all.dev
}

// Note that an agent of this session did something now,
// and return the rounds of this session's review, while it is known.
async function noteActive($: EngineInterface, agentId: string | undefined): Promise<Rounds | undefined> {
  const at = await $.clock.now()
  const path = await read($, review)
  if (path === '') return undefined
  const all = await roundsOf($, path)
  if (agentId !== undefined) agentIn(all, agentId).activeAt = at
  return all
}

// Return the agent at the top of an agent's tree, the one the main loop spawned,
// by the parents kept, or the agent itself while its parent is not known.
function topOf(agents: Record<string, AgentFacts>, id: string): string {
  const seen = new Set([id])
  let top = id
  for (;;) {
    const parent = agents[top]?.parent
    if (!parent || seen.has(parent)) return top
    seen.add(parent)
    top = parent
  }
}

// Return what each tree of agents spent, by the agent at its top,
// with when an agent of it last did anything.
function treesOf(agents: Record<string, AgentFacts>): Record<string, Total & { activeAt: number }> {
  const trees: Record<string, Total & { activeAt: number }> = {}
  for (const [id, one] of Object.entries(agents)) {
    const tree = (trees[topOf(agents, id)] ??= { ...NONE, activeAt: 0 })
    tree.input += one.input
    tree.output += one.output
    tree.cost += one.cost
    tree.activeAt = Math.max(tree.activeAt, one.activeAt ?? 0)
  }
  return trees
}

// Fold the figures of each agent gone from the agent list into its parent's,
// which its tree counts the same, so that the rounds file keeps an entry for each agent that runs
// and for each reviewer and other agent the main loop spawned, but not for every one done,
// and return whether it folded any.
function foldGone(all: Rounds, listed: Set<string>): boolean {
  const agents = all.agents ?? {}
  let isFolded = false
  for (const [id, one] of Object.entries(agents)) {
    const into = one.parent ? agents[one.parent] : undefined
    if (into === undefined || listed.has(id)) continue
    into.input += one.input
    into.output += one.output
    into.cost += one.cost
    into.activeAt = Math.max(into.activeAt ?? 0, one.activeAt ?? 0)
    for (const child of Object.values(agents)) if (child.parent === id) child.parent = one.parent
    delete agents[id]
    isFolded = true
  }
  return isFolded
}

// Return what a reviewer's tree of agents spent, by the agent at its top.
function spentIn(all: Rounds, agent: string | undefined): Total {
  const tree = agent === undefined ? undefined : treesOf(all.agents ?? {})[agent]
  return tree === undefined ? { ...NONE } : { input: tree.input, output: tree.output, cost: tree.cost }
}

// Return the sum of two counts of tokens, the second maybe missing,
// with a cost while either has one.
function plus(tokens: Tokens, more: Tokens | undefined): Tokens {
  return more === undefined
    ? tokens
    : {
        input: tokens.input + more.input,
        output: tokens.output + more.output,
        ...((tokens.cost !== undefined || more.cost !== undefined) && {
          cost: (tokens.cost ?? 0) + (more.cost ?? 0),
        }),
      }
}

// Return a row's tokens with no cost, for a host that keeps no cost ledger,
// whose costs the plugin cannot count, so that the Cockpit leaves their cells empty.
function unpriced<T extends { tokens?: Tokens; roundTokens?: Tokens }>(one: T): T {
  const strip = (tokens: Tokens | undefined) => tokens && { input: tokens.input, output: tokens.output }
  return { ...one, tokens: strip(one.tokens), roundTokens: strip(one.roundTokens) }
}

// Return the sum of totals.
function sumOf(totals: Total[]): Total {
  return totals.reduce(
    (sum, one) => ({ input: sum.input + one.input, output: sum.output + one.output, cost: sum.cost + one.cost }),
    NONE,
  )
}

// Whether a total is below its start, as should the figures it was taken from drop
function isBelow(now: Total, start: Total): boolean {
  return now.input < start.input || now.output < start.output || now.cost < start.cost
}

// Return what was spent from one total to another, each field at least 0;
// the poll moves a start to 0 on a reset, should the figures it was taken from drop,
// so that the growth after it counts from 0.
function since(now: Total, start: Total): Total {
  return {
    input: Math.max(0, now.input - start.input),
    output: Math.max(0, now.output - start.output),
    cost: Math.max(0, now.cost - start.cost),
  }
}

// The tasks, withdrawals and results the hooks saw while this session's review was not known yet,
// as under a new session ID, kept to note once it is,
// each with its reviewer's name and agent, and for a task, whether a launch carried it
const held: {
  kind: 'sent' | 'result'
  name: string
  agent?: string
  text: string
  at: number
  isLaunch?: boolean
}[] = []

// Return the path of this session's review, or hold what the hooks saw while it is not known.
async function reviewNow($: EngineInterface, seen: (typeof held)[number]): Promise<string | undefined> {
  const path = await read($, review)
  if (path !== '') return path
  held.push(seen)
  return undefined
}

// Remember this session's review once a write, a message, a launch or a command of its own names
// a review file or its state file whose state file lists this session's ID and reviewers,
// unless the one in use still does.
async function learnReview($: EngineInterface, text: string): Promise<void> {
  for (const [, base = ''] of text.matchAll(REVIEW_PATH)) {
    const path = `${base}.review`
    const current = await read($, review)
    if (path === current) return
    const id = await $.session.id()
    // Keep the review in use while it is one, as while a merge edits the other files.
    if (current !== '') {
      const kept = await stateAt($, current)
      if (kept?.sessions?.includes(id) && kept.reviewers?.length) return
    }
    const state = await stateAt($, path)
    if (!state?.sessions?.includes(id) || !state.reviewers?.length) continue
    await update($, review, () => path)
    await $.store.set(`review:${id}`, path).catch(() => undefined)
    for (const seen of held.splice(0)) {
      if (seen.kind === 'sent') await noteSent($, seen.name, seen.agent, seen.text, seen.at, seen.isLaunch)
      else await noteResult($, seen.name, seen.agent, seen.text, seen.at)
    }
    return
  }
}

// Recall this session's review after a restart, from the store, which keeps it by session ID,
// while its state file still lists this session's ID and reviewers,
// or is there but does not parse.
// Else find it in the review folder of the session's repository,
// by a state file that lists this session's ID and reviewers,
// as when the plugin first loads while the review is under way and has seen no write of it.
async function recallReview($: EngineInterface): Promise<void> {
  if ((await read($, review)) !== '') return
  const stored = await $.store.get(`review:${await $.session.id()}`).catch(() => undefined)
  if (typeof stored === 'string' && stored !== '') {
    await learnReview($, stored)
    // A state file that does not parse keeps the review the store names, as after a reload,
    // so that the pane shows its error.
    const isThere = (await $.fs.stat(stored.replace(/\.review$/, '.state.json')).catch(() => undefined)) !== undefined
    if ((await read($, review)) === '' && isThere && (await stateAt($, stored)) === undefined) {
      await update($, review, () => stored)
    }
  }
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

// Return the reviewer an agent ID or a name is of, with its agent:
// by its entry in the state file of this session's review,
// else by its Agent call's description, which is its name, as before the state file names it.
async function reviewerOf($: EngineInterface, key: string): Promise<{ name: string; agent?: string } | undefined> {
  const listed = (await $.agent.list().catch(() => [])).find(one => one.id === key || one.name === key)
  const id = listed?.id ?? key
  const path = await read($, review)
  const state = path === '' ? undefined : await stateAt($, path)
  const entry = state?.reviewers?.find(one => one.agent === id || one.name === key)
  if (entry !== undefined) return { name: entry.name, agent: entry.agent ?? listed?.id }
  if (listed === undefined || !NAME.test(listed.description)) return undefined
  return { name: listed.description, agent: listed.id }
}

// Note a task, a withdrawal or another message this session sends a reviewer,
// by message or by the launch of its agent.
// A task that a launch carries starts at no totals, as the agent has spent nothing yet.
async function noteSent(
  $: EngineInterface,
  name: string,
  agent: string | undefined,
  text: string,
  at: number,
  isLaunch = false,
): Promise<void> {
  // Another message starts its talk, while a review is known
  if (!SENT.test(text) && !WITHDRAWAL.test(text)) {
    const path = await read($, review)
    if (path === '') return
    reviewerIn(await roundsOf($, path), name).talkedAt = at
    await writeRounds($)
    return
  }
  const path = await reviewNow($, { kind: 'sent', name, agent, text, at, isLaunch })
  if (path === undefined) return
  const all = await roundsOf($, path)
  noteSentIn(all, name, agent, text, at, isLaunch, isLaunch ? await stateAt($, path) : undefined)
  await writeRounds($)
}

// Return a reviewer's rounds as its row counts them,
// with a withdrawn round that no task went on with yet as the one under way
export function reviewerRoundCount(one: Rounds['reviewers'][string] | undefined): number {
  return (one?.rounds ?? 0) + (one?.pending.length === 0 && one.carried !== undefined ? 1 : 0)
}

// Return this session's rounds as its row counts them, its reports,
// with a withdrawn report that no round went on with yet as the one under way,
// or none before its first report
export function devRoundCount(all: Rounds): number | undefined {
  if (all.reports === undefined && all.withdrawnReport === undefined) return undefined
  return (all.reports ?? 0) + (all.withdrawnReport === undefined ? 0 : 1)
}

// Return what this session does in the round under way, which its first task began, and since when.
// Once a result of the round gave a finding, new or not,
// until the next round starts, a reviewer is launched on a full review with no task out,
// or the review pauses, it is fixing during its turns,
// from the later of that result and its turn's start,
// and listening between them, from the later of that result and its last turn's end,
// with the time of its turns since that result as its fixing's, standing still between them.
// Else it is listening, as the DEV row has no idle or paused state:
// while a task is out, from the later of the round's first task and the oldest task out,
// else from the later of the last result and the end of this session's last turn, as `listenedAt`.
export function devStateOf(
  all: Rounds,
  facts: { isTaskOut: boolean; sentAt: number; oldestOutAt: number; listenedAt: number; turnEndedAt?: number },
): Pick<Developer, 'state' | 'since' | 'fixSince' | 'fixMs'> {
  const { isTaskOut, sentAt, oldestOutAt, listenedAt, turnEndedAt } = facts
  if (all.firstResultAt !== undefined) {
    if (all.turnAt === undefined) {
      return { state: 'listening', since: Math.max(turnEndedAt ?? 0, all.firstResultAt), fixMs: all.fixedMs ?? 0 }
    }
    const fixFrom = Math.max(all.turnAt, all.firstResultAt)
    return { state: 'fixing', since: fixFrom, fixSince: fixFrom, fixMs: all.fixedMs ?? 0 }
  }
  if (isTaskOut) return { state: 'listening', since: Math.max(sentAt, oldestOutAt) }
  return { state: 'listening', ...(listenedAt > 0 && { since: listenedAt }) }
}

// Note in the rounds a task or a withdrawal sent a reviewer at a time,
// by message or by the launch of its agent, with the state file, read for a launch,
// for whether a task is out.
export function noteSentIn(
  all: Rounds,
  name: string,
  agent: string | undefined,
  text: string,
  at: number,
  isLaunch: boolean,
  state: StateFile | undefined,
): void {
  const one = reviewerIn(all, name)
  const [, withdrawnList] = text.match(WITHDRAWAL) ?? []
  if (withdrawnList !== undefined) {
    const withdrawn = withdrawnList.split(/, /)
    const isWithdrawn = (task: Task) => task.snapshots.every(snapshot => isSameCommit(withdrawn, snapshot))
    const kept = one.pending.filter(task => !isWithdrawn(task))
    const removed = one.pending.filter(isWithdrawn)
    // The task under way ends with its withdrawal, and the next one starts then, as on a result.
    // Its round's time so far counts at once when a task is left out after it,
    // else in the round of the task sent next, which goes on with it, with its totals.
    const under = one.pending[0]
    if (under !== undefined && isWithdrawn(under)) {
      const clockAt = Math.max(under.at, one.freedAt)
      const ms = at - clockAt + (under.carriedMs ?? 0)
      if (kept[0] !== undefined) {
        one.totalMs = (one.totalMs ?? 0) + ms
        kept[0].start = spentIn(all, agent)
      } else {
        one.carried = {
          kind: under.kind,
          ms,
          at: under.roundAt ?? clockAt,
          snapshots: under.snapshots,
          ...(under.start !== undefined && { start: under.start }),
        }
      }
      one.freedAt = at
    }
    if (kept.length === 0 && one.pending.length > 0) one.withdrawnAt = at
    one.rounds -= one.pending.length - kept.length
    one.pending = kept
    // A withdrawn report leaves this session's count,
    // as a withdrawn task leaves a reviewer's,
    // once, though the withdrawal goes to every reviewer that holds it
    const round = all.roundSnapshots ?? []
    const isReport = (task: Task) => task.kind === 'verifying' && round.every(commit => holds(task, commit))
    if (all.roundIsReport === true && round.length > 0 && removed.some(isReport)) {
      all.reports = Math.max(0, (all.reports ?? 0) - 1)
      all.roundIsReport = false
      all.withdrawnReport = round
      // The task sent again, at the same snapshot when nothing changed, then starts the round anew.
      delete all.roundSnapshots
    }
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
  // A task sent by message at a snapshot other than the round's starts a round of this session's.
  // So does a /check-fixes task at the round's snapshot to a reviewer
  // that answered a task of the round and holds no such task,
  // as a report that only declines goes at an unchanged snapshot.
  // A round of /check-fixes is a report, and every round's start ends the fixing of the one before.
  // A task a launch carries, as a reviewer's first, starts none,
  // unless every reviewer holds it, per the poll,
  // and nor does a task the reviewer holds already, as one sent again after a failed run.
  const isHeld = one.pending.some(isSame)
  const isNewSnapshot = !isSameSnapshots(all.roundSnapshots ?? [], snapshots)
  // Its result in the round answered this very snapshot, not an earlier one
  // that a report held for it waited on, or came before results kept what they answered
  const isReportAgain =
    skill === 'check-fixes' &&
    (one.lastRoundAt ?? -1) >= (all.roundAt ?? 0) &&
    (one.lastSnapshots === undefined || isSameSnapshots(one.lastSnapshots, snapshots))
  if ((isNewSnapshot || isReportAgain) && !isLaunch && !isHeld) {
    startRound(all, snapshots, at, skill === 'check-fixes')
  }
  // A launch on a full review with no task out, as an added reviewer's,
  // ends the fixing of the round before, as a round's start does, but counts no report,
  // and a launch on a check, as an adopted or a warm reviewer's, ends nothing,
  // as it comes while this session fixes.
  if (isLaunch && kind === 'reviewing' && !isTaskOutIn(all, state)) endFixing(all, at)
  all.lastTask = { snapshots, at, pathOf }
  if (!isHeld) {
    one.startedAt ??= at
    one.withdrawnAt = undefined
    // The first task out after a withdrawal goes on with the withdrawn task's round, a launch's too
    const carried = one.pending.length === 0 ? one.carried : undefined
    if (one.pending.length === 0) delete one.carried
    const start = isLaunch ? { ...NONE } : (carried?.start ?? spentIn(all, agent))
    one.pending.push({
      snapshots,
      kind,
      at,
      ...(one.pending.length === 0 && { start }),
      ...(carried !== undefined && { carriedMs: carried.ms, roundAt: carried.at }),
    })
    one.rounds += 1
  }
}

// Where a reviewer's quiet watch counts from: the start of its oldest task out,
// as `describe` times it, or undefined with none out or no review known.
async function floorOf($: EngineInterface, name: string): Promise<number | undefined> {
  const path = await read($, review)
  if (path === '') return undefined
  const one = (await roundsOf($, path)).reviewers[name]
  const oldest = one?.pending[0]
  return oldest === undefined ? undefined : Math.max(oldest.at, one?.freedAt ?? 0)
}

// Start a reviewer's quiet watch anew once a send has moved where it counts from,
// as a task to one with none out or the withdrawal of the task under way does,
// but not a task queued behind another or one sent again,
// so that its next notice comes QUIET_MS after that, not at a due doubled before it.
async function unquiet($: EngineInterface, name: string, before: number | undefined): Promise<void> {
  if ((await read($, quietTold))[name] === undefined || (await floorOf($, name)) === before) return
  await update($, quietTold, all => Object.fromEntries(Object.entries(all).filter(([one]) => one !== name)))
}

// End a reviewer's nudging, if any.
async function unnudge($: EngineInterface, name: string): Promise<void> {
  if ((await read($, nudged))[name] === undefined) return
  await update($, nudged, all => Object.fromEntries(Object.entries(all).filter(([one]) => one !== name)))
}

// Note a task, a withdrawal or another message that goes to a reviewer,
// by message or by the launch of its agent:
// a nudge starts its nudging, unless one it has not answered has,
// and a task or a withdrawal ends it.
async function noteTo(
  $: EngineInterface,
  to: { name: string; agent?: string },
  text: string,
  at: number,
  isLaunch = false,
): Promise<void> {
  const before = await floorOf($, to.name)
  await noteSent($, to.name, to.agent, text, at, isLaunch)
  if (NUDGE.test(text)) await update($, nudged, all => (all[to.name] === undefined ? { ...all, [to.name]: at } : all))
  if (SENT.test(text) || WITHDRAWAL.test(text)) {
    await unnudge($, to.name)
    await unquiet($, to.name, before)
  }
}

// What the usage limits' notices read and write:
// the store's keys, a notice to this session, which resolves to whether it entered,
// a line for the debug log, the windows whose notice is on its way,
// and when a window's notice that did not enter may go again
export type LimitIo = {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: string) => Promise<void>
  submit: (text: string) => Promise<boolean>
  log: (line: string) => void
  telling: Set<string>
  retryAt: Map<string, number>
}

// What the usage limits go by of the review:
// its review file, by which the store keeps their keys, whether it is paused,
// the window at whose limit it is paused, and the shares of the plan's usage that pause it
export type LimitFile = {
  path: string
  isPaused: boolean
  pausedWindow?: string
  weekLimit?: number
  fiveHourLimit?: number
}

// Tell this session once a window of the plan's usage reaches its share in the state file,
// as the autoreview skill pauses the review then:
// once per window, its reset and its share,
// kept in the store by the review file for a reload,
// and for the session the conversation goes on in under a new ID,
// so that a resume the user asks for holds
// until the window starts anew or the share changes.
// While the user has the review paused, as at a limit whose window has autoresume off,
// keep the window's notice as told without telling it,
// so that the user's resume holds alike,
// and keep its key as kept in that pause until the review runs again;
// while it is paused at a window's limit, tell the other window's all the same,
// as the skill then pauses it at that limit instead.
// Keep with each notice, once it enters, which pause it took the place of, if any:
// the one the state file names, else the other window's,
// while its notice is on its way, or entered with no pause in the state file since,
// as this session writes the pause only once the notice's turn runs.
// The link ends at this session's first write of the state file with a pause in it,
// or once a poll finds the review paused.
// Once the window whose limit paused the review starts anew,
// or the user raised the file's limit above the window's usage or took it out,
// tell this session once to resume it, as the skill does while that pause stands,
// unless the other window is at its limit then:
// wait while its notice is still to go, which takes this pause's place,
// and tell it again in place of the resume when this pause took the place of its pause,
// or when its notice was kept while the user had the review paused,
// before autoresume turned that pause into this one,
// but not when the user resumed the review past it, as that resume holds.
// The resume also forgets the other window's notice whose place this pause took,
// as that window's limit no longer holds, so that its share set back tells it again.
// A raise needs a share other than the one the pause was told at,
// as a reading measured late may fall back under that one,
// and once the resume of a raise or of a limit taken out enters,
// or the other window's limit told in its place,
// the pause's notice is forgotten,
// so that the share set back tells it again.
// A notice that does not enter goes again RETRY_MS later.
// A window's reset is kept by the hour, as readings may give it to the millisecond apart.
// Return the notices on their way, which settle once each entered or did not.
export async function checkLimits(
  io: LimitIo,
  file: LimitFile,
  windows: Usage['windows'],
  now: number,
): Promise<Promise<void>[]> {
  const hourOf = (window: Usage['windows'][number]) =>
    window.resetsAt === undefined ? '' : String(Math.round(window.resetsAt / 3600000))
  // The notices on their way
  const onTheirWay: Promise<void>[] = []
  // Store each key's value once the notice enters
  const tell = (kind: string, text: string, sets: [string, string][]) => {
    io.telling.add(kind)
    const telling = io
      .submit(text)
      .then(async hasEntered => {
        if (!hasEntered) {
          io.retryAt.set(kind, now + RETRY_MS)
          return
        }
        for (const [storeKey, key] of sets) await io.set(storeKey, key)
      })
      .catch(error => io.log(String(error)))
      .finally(() => io.telling.delete(kind))
    onTheirWay.push(telling)
  }
  // A notice that entered counts as on its way to the state file
  // until a poll finds the review paused, if no write of this session's found it so first
  if (file.isPaused) {
    for (const kind of FETCHED_WINDOWS) {
      const pendingKey = `${kind}Pending:${file.path}`
      const pending = await io.get(pendingKey)
      if (typeof pending === 'string' && pending !== '') {
        await io.set(pendingKey, '')
      }
    }
  }
  // A notice kept in a pause counts no more once the review runs again
  if (!file.isPaused) {
    for (const kind of FETCHED_WINDOWS) {
      const keptKey = `${kind}KeptPaused:${file.path}`
      const kept = await io.get(keptKey)
      if (typeof kept === 'string' && kept !== '') {
        await io.set(keptKey, '')
      }
    }
  }
  // Each window with a reading
  const limited = [
    { kind: 'seven_day', limit: file.weekLimit, name: 'weekly' },
    { kind: 'five_hour', limit: file.fiveHourLimit, name: '5-hour' },
  ].flatMap(one => {
    const window = windows.find(reading => reading.kind === one.kind)
    if (window === undefined) return []
    const hasReset = window.resetsAt !== undefined && window.resetsAt <= now
    const isReached = one.limit !== undefined && !hasReset && window.percentUsed >= one.limit
    return [{ ...one, window, hasReset, isReached, toldKey: `${one.kind}LimitTold:${file.path}` }]
  })
  const pauseText = ({ name, limit, window }: (typeof limited)[number]) =>
    pauseNotice(name, window.percentUsed, limit ?? 0)
  for (const one of limited) {
    const { kind, limit, name, window, hasReset, isReached, toldKey } = one
    if (io.telling.has(kind) || now < (io.retryAt.get(kind) ?? 0)) continue
    if (kind === file.pausedWindow) {
      const told = await io.get(toldKey)
      const resumeKey = `${kind}ResumeTold:${file.path}`
      // Send no resume with no notice, as the window the pause began in is unknown,
      // or with one that the resume of a raise or of a limit taken out emptied,
      // or the other window's limit told in its place, as that notice went already
      if (typeof told !== 'string' || told === '') continue
      const [toldShare, toldHour] = told.split(':')
      const isNewWindow = hasReset || hourOf(window) !== toldHour
      const isOff = limit === undefined
      const isRaised = isOff || (window.percentUsed < limit && String(limit) !== toldShare)
      if (!isNewWindow && !isRaised) continue
      if ((await io.get(resumeKey)) === told) continue
      // Whether this pause took the place of the other window's pause,
      // or of its notice kept while the user had the review paused
      const other = limited.find(each => each.kind !== kind)
      const [otherTold, kept] =
        other === undefined
          ? []
          : await Promise.all([
              io.get(other.toldKey),
              io.get(`${other.kind}KeptPaused:${file.path}`),
            ])
      const tookFrom = await io.get(`${kind}TookFrom:${file.path}`)
      const isInPlace =
        other !== undefined &&
        (tookFrom === `${other.kind}:${told}` || (typeof kept === 'string' && kept !== '' && kept === otherTold))
      if (other?.isReached) {
        if (io.telling.has(other.kind) || now < (io.retryAt.get(other.kind) ?? 0)) continue
        const otherKey = `${other.limit}:${hourOf(other.window)}`
        if (otherTold !== otherKey) continue
        if (isInPlace) {
          const blockKey = `${kind}BlockTold:${file.path}`
          const key = `${otherKey}:${told}`
          if ((await io.get(blockKey)) === key) continue
          // Its key keeps it from going twice, as the resume's does:
          // the block key at a new window, else the emptied told key
          tell(other.kind, pauseText(other), [isNewWindow ? [blockKey, key] : [toldKey, '']])
          continue
        }
      }
      const text = isNewWindow
        ? `The ${name} window whose limit paused the review has started anew: ` +
          'resume the review, per the autoreview skill.'
        : isOff
          ? `The review's ${name} limit is off: resume the review, per the autoreview skill.`
          : `The plan's ${name} usage is at ${window.percentUsed}%, ` +
            `under the review's ${name} limit of ${limit}%: resume the review, per the autoreview skill.`
      const sets: [string, string][] = [isNewWindow ? [resumeKey, told] : [toldKey, '']]
      if (other !== undefined && isInPlace) sets.push([other.toldKey, ''])
      tell(kind, text, sets)
      continue
    }
    if (!isReached) continue
    const key = `${limit}:${hourOf(window)}`
    if ((await io.get(toldKey)) === key) continue
    const tookFromKey = `${kind}TookFrom:${file.path}`
    if (file.isPaused && file.pausedWindow === undefined) {
      await io.set(toldKey, key)
      await io.set(tookFromKey, '')
      await io.set(`${kind}KeptPaused:${file.path}`, key)
      continue
    }
    const other = limited.find(each => each.kind !== kind)
    const pendingKey = (each: string) => `${each}Pending:${file.path}`
    const otherKey = other === undefined ? '' : `${other.limit}:${hourOf(other.window)}`
    const isOtherPending =
      other !== undefined &&
      other.isReached &&
      (io.telling.has(other.kind) ||
        ((await io.get(other.toldKey)) === otherKey &&
          (await io.get(pendingKey(other.kind))) === otherKey))
    const pausedWindow = file.pausedWindow ?? (isOtherPending ? other?.kind : undefined)
    const tookFrom = pausedWindow === undefined ? '' : `${pausedWindow}:${key}`
    tell(kind, pauseText(one), [
      [toldKey, key],
      [tookFromKey, tookFrom],
      [pendingKey(kind), key],
    ])
  }
  return onTheirWay
}

// Return where to open the review file from, and its path there,
// as the review-file skill's command to open it gives them:
// the work's checkout, when the review's newest task has one repository and that checkout exists,
// as vim opens the file's repo-relative paths from there,
// else the folder that holds the file's `.claude` folder, or the file's own folder outside one,
// and the file's path relative to that folder when the file is in it, else its absolute path.
export function openingOf(path: string, checkouts: (string | undefined)[]): { dir: string; file: string } {
  const holder = /^(.+)\/\.claude\//.exec(path)?.[1] ?? path.replace(/\/[^/]*$/, '')
  const dir = checkouts.length === 1 && checkouts[0] !== undefined ? checkouts[0] : holder
  return { dir, file: path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path }
}

// Return a result's new findings of the reviewer of a letter by severity,
// those numbered past the highest number its letter had,
// the highest number of each letter with the result's findings,
// and how many findings the result gives, of any letter,
// each finding once however often the result heads it
export function newFindingsOf(
  body: string,
  before: Record<string, number>,
  own: string | undefined,
): { found: Record<string, number>; highest: Record<string, number>; given: number } {
  const found: Record<string, number> = {}
  const highest = { ...before }
  const plain = unfenced(body)
  const headings = [...plain.matchAll(RESULT_HEADING)]
  const ids = new Map(
    headings.map(([, id, letter, number, heading = ''], i) => [
      id,
      {
        letter,
        number,
        severity: ratingOf(heading, plain.slice(headings[i]?.index, headings[i + 1]?.index ?? plain.length))
          .severity,
      },
    ]),
  )
  for (const { letter = '', number: digits, severity } of ids.values()) {
    // An outside finding's label belongs to no reviewer
    if (letter.length > 1) continue
    const number = Number(digits)
    // A new finding with no severity of the list,
    // in its `- Severity:` field or at its heading's end, counts as unrated
    if (letter === own && number > (before[letter] ?? 0)) {
      found[severity ?? 'unrated'] = (found[severity ?? 'unrated'] ?? 0) + 1
    }
    highest[letter] = Math.max(highest[letter] ?? 0, number)
  }
  return { found, highest, given: ids.size }
}

// Note a reviewer's result as its turn hands it back to this session:
// it ends the oldest task out whose snapshots its first line names, with those before it,
// else the round of the withdrawn task it names,
// and gives as new findings those of its own letter whose numbers pass the highest
// that earlier results gave, which every result raises, whether or not it ends a task.
async function noteResult(
  $: EngineInterface,
  name: string,
  agent: string | undefined,
  body: string,
  at: number,
): Promise<void> {
  const path = await reviewNow($, { kind: 'result', name, agent, text: body, at })
  if (path === undefined) return
  const all = await roundsOf($, path)
  noteResultIn(all, name, agent, body, at, (await stateAt($, path))?.paused !== undefined)
  await writeRounds($)
}

// Note in the rounds a reviewer's result at a time, as noteResult does,
// with whether the review is paused, which keeps a result from starting its round's fixing.
export function noteResultIn(
  all: Rounds,
  name: string,
  agent: string | undefined,
  body: string,
  at: number,
  isPaused: boolean,
): void {
  const one = reviewerIn(all, name)
  const first = body.split('\n')[0] ?? ''
  const commits = first.match(new RegExp(COMMIT, 'g')) ?? []
  const named = commits.filter(commit =>
    one.pending.some(task => holds(task, commit)),
  )
  let i = one.pending.findIndex(task => named.length > 0 && named.every(commit => holds(task, commit)))
  if (i < 0) {
    const counts = one.pending.map(task => named.filter(commit => holds(task, commit)).length)
    const most = Math.max(0, ...counts)
    i = most > 0 ? counts.lastIndexOf(most) : -1
  }
  const own = NAME.test(name) ? name.slice(-1).toUpperCase() : undefined
  const { found, highest, given } = newFindingsOf(body, all.highest, own)
  all.highest = highest
  // A result for the task a withdrawal took out,
  // which the reviewer finished before the withdrawal reached it,
  // ends that task's round, which the withdrawal kept
  const carried = one.carried
  const isCarried =
    i < 0 && carried?.snapshots !== undefined && carried.snapshots.every(commit => isSameCommit(commits, commit))
  if (i < 0 && !isCarried) {
    return
  }
  one.lastRoundAt = at
  if (one.lastRoundMs !== undefined) one.prevRoundMs = one.lastRoundMs
  const totals = spentIn(all, agent)
  if (carried !== undefined && isCarried) {
    // The round ran before the withdrawal, then on to the result
    one.lastRoundMs = carried.ms + Math.max(0, at - one.freedAt)
    if (carried.start !== undefined) one.lastRoundTotal = since(totals, carried.start)
    else delete one.lastRoundTotal
    one.lastSnapshots = carried.snapshots ?? []
    one.rounds += 1
    one.withdrawnAt = undefined
    delete one.carried
    // A late result of a withdrawn report, a check rather than a first review at its snapshots,
    // gives this session's count the report back, once, unless a round has started since
    const back = all.withdrawnReport
    const isBack =
      carried.kind === 'verifying' &&
      all.roundSnapshots === undefined &&
      back?.every(commit => isSameCommit(commits, commit)) === true
    if (back !== undefined && isBack) {
      all.reports = (all.reports ?? 0) + 1
      all.roundIsReport = true
      all.roundSnapshots = back
      delete all.withdrawnReport
    }
  } else {
    // The round ran from when its clock started, as the pane shows it, to the result,
    // after what it ran before a withdrawal, when it goes on with a withdrawn task's round.
    one.lastRoundMs = at - Math.max(one.pending[0]?.at ?? at, one.freedAt) + (one.pending[0]?.carriedMs ?? 0)
    // What the round spent, and where the next one starts
    const start = one.pending[0]?.start
    if (start !== undefined) one.lastRoundTotal = since(totals, start)
    else delete one.lastRoundTotal
    const answered = one.pending[i]
    if (answered !== undefined) one.lastSnapshots = answered.snapshots
    one.pending.splice(0, i + 1)
    if (one.pending[0] !== undefined) one.pending[0].start = totals
  }
  one.totalMs = (one.totalMs ?? 0) + one.lastRoundMs
  one.freedAt = at
  one.lastSeverities = found
  one.lastLeft = given
  // The round's first result that gives a finding, even one that answers an earlier round's task,
  // starts its fixing, unless the review is paused, which ended the round's fixing
  if (!isPaused && one.lastLeft > 0 && all.firstResultAt === undefined) {
    all.firstResultAt = at
  }
}

export const register: Register = on => {
  // Ask for the reviewers now, once the session has started.
  let pollNow: () => Promise<void> = async () => {}
  // Forget the cached trees of the work, as on a snapshot run,
  // so that the next poll builds them again
  let forgetTrees: () => void = () => {}
  // Poll fast until then, in milliseconds since the epoch, after a launch or a message.
  let fastUntil = 0

  // Keep in the rounds file what the turns, the responses and the tools
  // of every agent of this session do while its review is known,
  // so that each reviewer's tree of agents counts its own, and DEV the rest.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    if (e.agentId === undefined) {
      isInTurn = true
      mainTurn = e.turnId
      const at = await $.clock.now()
      turnStartedAt = at
      // Taken as noted while noteTurnStart notes it, so that no poll meanwhile forgets its start
      isTurnNoted = true
      isTurnNoted = await noteTurnStart($, at).catch(error => {
        $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
        return false
      })
      // DEV's row turns to fixing now, while the round's fixing goes on, not at the next poll
      void pollNow()
    }
    if (await noteActive($, e.agentId)) keepRounds($)
    return started
  })
  // Add each response's tokens to its agent's figures, or the main loop's,
  // which take its model from it, and each agent's cost rise to its own, per shareCost.
  on('turn.step', async function* ($, e, next) {
    const response = yield* next(e)
    const usage = response?.usage
    const all = await noteActive($, e.agentId)
    // The rises count from the last response, whether or not the review was known then.
    if (usage) await shareCost($, all, e.agentId)
    if (all === undefined) return response
    if (usage) {
      const input = usage.input_tokens + usage.cache_creation_input_tokens
      const one = e.agentId === undefined ? devIn(all) : agentIn(all, e.agentId)
      one.input += input
      one.output += usage.output_tokens
      one.model = usage.model
      if (e.agentId !== undefined) agentIn(all, e.agentId).context = input + usage.cache_read_input_tokens
      else if (typeof e.effort === 'string') devIn(all).effort = e.effort
    }
    keepRounds($)
    return response
  })
  // A compaction's tokens go to the loop that compacted, as no step of that loop carries them,
  // and its cost to whichever agent's own cost rose, per shareCost.
  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)
    const usage = 'usage' in compacted ? compacted.usage : undefined
    const all = await noteActive($, e.agentId)
    await shareCost($, all, e.agentId)
    if (all !== undefined) {
      if (usage !== undefined) {
        const one = e.agentId === undefined ? devIn(all) : agentIn(all, e.agentId)
        one.input += usage.input_tokens + usage.cache_creation_input_tokens
        one.output += usage.output_tokens
      }
      keepRounds($)
    }
    return compacted
  })
  // Keep the report an agent hands back by its SubagentHandback call, for its turn's end to read,
  // as the turn's answer holds the report as delivered,
  // made safe and led by the review's warning if it raised one, not as written.
  on('tool.call', { agentId: /./ }, async ($, e, next) => {
    // The tool is the engine's own, which the typed tool names leave out
    if (String(e.tool) !== 'SubagentHandback') return next(e)
    const answered = await next(e)
    const result = answered.result as { success?: unknown } | undefined
    const message = (e as { message?: unknown }).message
    if (answered.deny === undefined && !answered.isError && result?.success === true && typeof message === 'string') {
      handbacks.set(String(e.agentId), message)
    }
    return answered
  })
  // A reviewer's turn ends with its report: one that opens with a result ends its round,
  // and any ends its nudging, as it answers a nudge once it goes on.
  on('turn.complete', async ($, e, next) => {
    // The turn's start and whether it is noted, before a queued turn's start can replace them
    const startedAt = turnStartedAt
    const wasNoted = isTurnNoted
    // Before anything that may throw or wait, so that the turn's end always shows,
    // and no queued turn that starts meanwhile is taken for ended
    if (e.agentId === undefined) {
      isInTurn = false
      turnEndedAt = await $.clock.now().catch(() => undefined)
    }
    const endedAt = turnEndedAt
    const ended = await next(e)
    const all = await noteActive($, e.agentId)
    if (all !== undefined) {
      if (e.agentId === undefined) devIn(all).ms += e.durationMs
      keepRounds($, true)
    }
    if (e.agentId === undefined && endedAt !== undefined) {
      await noteTurnEnd($, endedAt, startedAt, wasNoted).catch(error =>
        $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }),
      )
      // DEV's row turns to listening now, its fixing standing still while the round's goes on,
      // or a listening row's `at` moves to the turn's end, not at the next poll
      void pollNow()
    }
    const agent = e.agentId
    // Every agent's turn end takes its hand-back out, so that none is kept or read again
    const handedBack = agent === undefined ? undefined : handbacks.get(agent)
    if (agent !== undefined) handbacks.delete(agent)
    const one = agent === undefined ? undefined : await reviewerOf($, agent)
    if (one !== undefined) {
      await unnudge($, one.name)
      // Its result line opens the report, or follows a warning the engine put before it,
      // there only as the rules give it, maybe in marks,
      // as a report may name a result further on that it is not
      const report = handedBack ?? e.answer
      const lines = report.trim().split('\n')
      const later = lines.slice(1, 5).findIndex(line => EXACT_RESULT_LINE.test(line.trim()))
      const at = RESULT_LINE.test(lines[0]?.trim() ?? '') ? 0 : later >= 0 ? later + 1 : -1
      // A run that an error or an interrupt ended gave no result,
      // but for a report it handed back first
      const isEnded = e.reason === 'error' || e.reason === 'aborted'
      if (agent !== undefined && isEnded && handedBack === undefined) failedRuns.add(agent)
      else if (agent !== undefined) failedRuns.delete(agent)
      if (at >= 0 && (handedBack !== undefined || !isEnded)) {
        await noteResult($, one.name, agent, lines.slice(at).join('\n').trim(), await $.clock.now())
      }
      void pollNow()
    }
    return ended
  })
  // Note when an agent starts and ends a tool, as a long one shows nothing else done meanwhile.
  on('tool.call', async ($, e, next) => {
    if (e.agentId === undefined) return next(e)
    await noteActive($, e.agentId)
    const ran = await next(e)
    if (await noteActive($, e.agentId)) keepRounds($)
    return ran
  })
  // Keep the agent that spawned each new agent, '' for the main loop,
  // so that what an agent spends counts for the tree it is in.
  // A spawn of the main loop's whose description is a reviewer's name launches it,
  // with its first task after the rules in its prompt, which may name the review.
  on('agent.spawn', async ($, e, next) => {
    const isLaunch = e.resume === undefined && e.parentAgentId === undefined && NAME.test(e.description)
    // Outside the fullscreen renderer, refuse the session's first launch of a reviewer,
    // and every other in the same turn, while no agent of the session runs,
    // so that the user may switch to it first,
    // as Claude Code refuses /tui while an agent runs, and the panes work only there.
    if (isLaunch && fullscreen === false) {
      const refusedIn = await read($, rendererRefusedIn)
      const turn = mainTurn ?? ''
      const agents = await $.agent.list().catch(() => [])
      const isAnyRunning = agents.some(
        one => one.status === 'running' || one.status === 'pending' || one.status === 'waiting',
      )
      if ((refusedIn === null || refusedIn === turn) && !isAnyRunning) {
        await update($, rendererRefusedIn, () => turn)
        return { deny: RENDERER_REFUSAL }
      }
    }
    // A reviewer runs in its worktree of its first task's first repository,
    // so that a path or a command of its own or of its subagents that names no worktree
    // reads the snapshot, not this session's work,
    // and it does not start at all when it cannot start there.
    let cwd: string | undefined
    if (e.resume === undefined && e.cwd === undefined && NAME.test(e.description)) {
      const at = await worktreeFor($, e.description, e.prompt)
      if ('deny' in at) return at
      cwd = at.cwd
    }
    const spawned = await next(cwd === undefined ? e : { ...e, cwd })
    if (spawned.deny !== undefined || spawned.agentId === undefined || e.resume !== undefined) return spawned
    const agent = spawned.agentId
    if (isLaunch) await learnReview($, e.prompt)
    const path = await read($, review)
    if (path !== '') {
      agentIn(await roundsOf($, path), agent).parent = e.parentAgentId ?? ''
      keepRounds($)
    }
    if (isLaunch) {
      const i = e.prompt.search(FIRST_TASK)
      const at = await $.clock.now()
      if (i >= 0) await noteTo($, { name: e.description, agent }, e.prompt.slice(i), at, true)
      // Look at the reviewers right after, as the launch starts one.
      fastUntil = at + FAST_MS
      void pollNow()
    }
    return spawned
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // The next response's rise counts from the session's cost now, unless a step read it,
    // and each agent's from its own, as after a reload
    const usd = (await $.session.usage().catch(() => undefined))?.cost?.usd
    lastCost ??= usd
    for (const one of await $.agent.list().catch(() => [])) {
      const usd = listedCostOf(one)
      if (usd !== undefined && !agentCosts.has(one.id)) agentCosts.set(one.id, usd)
    }

    // The command that shows the Autoreview Cockpit, `autoreview-cockpit`,
    // as the autoreview skill takes `autoreview`.
    // If the engine refuses the name, as it does a built-in's,
    // the session goes on without the command,
    // as a throw here would stop the start, and the poll with it.
    await $.command
      .register({
        name: 'autoreview-cockpit',
        description: 'Show the Autoreview Cockpit: the plan\'s usage, this session and its reviewers',
      })
      .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
    // The command that shows the findings pane, `autoreview-findings`
    await $.command
      .register({
        name: 'autoreview-findings',
        description: "Show the Autoreview Findings: the review file's findings by status, severity and category",
      })
      .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
    // The commands that show the Cockpit's tokens as input and output,
    // with each agent's estimated cost beside them, or the estimated costs in their place
    await $.command
      .register({
        name: 'autoreview-tokens',
        description: "Show tokens in the Autoreview Cockpit as input and output, with each agent's estimated cost",
      })
      .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
    await $.command
      .register({
        name: 'autoreview-dollars',
        description: 'Show estimated costs in the Autoreview Cockpit in place of tokens',
      })
      .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))

    // A pane keeps the width it was opened with until it is opened again, which sets it anew,
    // and a reload leaves it open, so open each again in place, as after a change to COLUMNS.
    const up = await $.ui.panes()
    if (up.some(pane => pane.id === PANE)) {
      await $.ui.open({ id: PANE, title: await titleOf($), columns: COLUMNS })
    }
    if (up.some(pane => pane.id === FINDINGS_PANE)) {
      await $.ui.open({ id: FINDINGS_PANE, title: FINDINGS_TITLE, columns: COLUMNS })
    }

    const home = (await $.env.get('HOME')) ?? ''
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
    // the review file's path, the reviewers, as the state file gives them,
    // the count of the review file's findings by status and letter or label,
    // whether the review is paused, and at which window's limit,
    // the shares of the weekly and 5-hour usage at which it pauses,
    // for which windows such a pause lifts by itself,
    // and the snapshots of a change with nothing new to review
    type Parsed = {
      path: string
      stateReviewers: {
        name: string
        agent?: string
        startedAt?: number
        effort?: string
        model?: string
        before?: Before
      }[]
      // The counts of the review file's findings, none while it has not read
      statuses?: Record<string, Record<string, number>>
      severities?: Record<string, Record<string, number>>
      categories?: Record<string, Record<string, number>>
      uncounted?: string[]
      // Whether the file is a review of a colleague's MR, by HUMAN_REVIEW in it
      isHumanReview?: boolean
      isPaused: boolean
      // The window at whose limit the review is paused, as `five_hour`, while it is
      pausedWindow?: string
      weekLimit?: number
      fiveHourLimit?: number
      autoresume: { week: boolean; fiveHour: boolean }
      nothingNewAt: NothingNew[]
      // What the rounds file lacks of what this session did
      // before the plugin of this version ran the review
      before?: Before
    }
    let parsed: { stamp: string; file: Parsed } | undefined
    // The stamp of the state file when it was first found not to parse, and since when,
    // and the pane's error once it stayed so, as the fixing session may have left it broken
    let badState: { stamp: string; since: number } | undefined
    let stateError: { text: string; since: number } | undefined
    // Since when the review file has not read, and the pane's error once it stayed so
    let badRead: number | undefined
    let readError: { text: string; since: number } | undefined
    // This session's review, as this session last named it,
    // while its state file lists this session's ID and reviewers,
    // as the end of a review deletes the state file,
    // and a merge into another file takes the reviewers out
    const reviewFile = async (): Promise<Parsed | undefined> => {
      const path = await read($, review)
      if (path === '') return undefined
      const statePath = path.replace(/\.review$/, '.state.json')
      const brokenText = `${statePath} does not parse`
      const stats = await Promise.all([statePath, path].map(one => $.fs.stat(one).catch(() => undefined)))
      if (stats.some(one => one === undefined)) {
        // Forget a review whose files are gone, as below,
        // and once its state file is gone, as at its end, what the plugin keeps of it
        if (stats[0] === undefined) await forgetEnded($, path)
        await update($, review, () => '')
        return undefined
      }
      const stamp = `${path} ${stats.map(one => `${one?.size}:${one?.mtimeMs}`).join(' ')}`
      if (parsed?.stamp === stamp) return parsed.file
      const state = stateIn(await $.fs.read(statePath).catch(() => ''))
      // A state file that does not parse, as while it is rewritten, keeps the one read before.
      // Once it stays so at one stamp of its own for as long as the slowest poll's wait,
      // the pane says so, from when it was first found so, at a start too.
      if (state === undefined) {
        const stateStamp = `${stats[0]?.size}:${stats[0]?.mtimeMs}`
        const now = await $.clock.now()
        if (badState?.stamp !== stateStamp) badState = { stamp: stateStamp, since: now }
        else if (now - badState.since >= IDLE_POLL_MS) {
          stateError ??= { text: brokenText, since: badState.since }
        }
        if (parsed?.file.path === path) return parsed.file
        if (stateError !== undefined) await noteError(stateError.text, stateError.since)
        return undefined
      }
      // A state file that parses again takes its error off the board,
      // even after a reload, which forgets stateError.
      if ((await read($, board)).error?.text === brokenText) {
        await update($, board, ({ error: _error, ...rest }) => rest)
      }
      badState = undefined
      stateError = undefined
      if (!state?.sessions?.includes(await $.session.id()) || !state.reviewers?.length) {
        // Forget it, so that what the hooks see is held for the next review this session names.
        await update($, review, () => '')
        return undefined
      }
      // A review file that does not read keeps the counts read before, else none,
      // while the rest comes from the state file just read,
      // with no stamp kept, so that the next poll reads it again.
      // Once it stays so for as long as the slowest poll's wait, the pane says so,
      // as for a state file that does not parse, until a read works.
      const text = await $.fs.read(path).catch(() => undefined)
      if (text === undefined) {
        const now = await $.clock.now()
        badRead ??= now
        if (now - badRead >= IDLE_POLL_MS) readError ??= { text: `${path} does not read`, since: badRead }
      } else {
        badRead = undefined
        readError = undefined
      }
      const kept = text === undefined && parsed?.file.path === path ? parsed.file : undefined
      // The counts read now, else those kept from the last read while the file does not read,
      // else none, so that the findings pane tells a file it has not read from one with no findings
      const counts: Counts | undefined =
        text !== undefined
          ? countsOf(text)
          : kept?.statuses === undefined
            ? undefined
            : {
                statuses: kept.statuses,
                severities: kept.severities ?? {},
                categories: kept.categories ?? {},
                uncounted: kept.uncounted ?? [],
              }
      const file: Parsed = {
        path,
        stateReviewers: (state.reviewers ?? []).map(({ started, ...one }) => {
          const startedAt = Date.parse((started ?? '').replace(' ', 'T'))
          return { ...one, ...(Number.isFinite(startedAt) && { startedAt }) }
        }),
        ...counts,
        ...((text === undefined ? kept?.isHumanReview : headerOf(text).includes(HUMAN_REVIEW)) === true && {
          isHumanReview: true,
        }),
        isPaused: state.paused !== undefined,
        ...(state.paused === 'five-hour' && { pausedWindow: 'five_hour' }),
        ...(state.paused === 'weekly' && { pausedWindow: 'seven_day' }),
        ...(typeof state.limits?.week === 'number' && { weekLimit: state.limits.week }),
        ...(typeof state.limits?.fiveHour === 'number' && { fiveHourLimit: state.limits.fiveHour }),
        autoresume: { week: state.autoresume?.week === true, fiveHour: state.autoresume?.fiveHour === true },
        nothingNewAt: state.nothingNewAt ?? [],
        ...(state.before !== undefined && { before: state.before }),
      }
      parsed = { stamp: text === undefined ? '' : stamp, file }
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
    // For each worktree's path: its repository's name and its git folder,
    // cached for good once found, as neither changes.
    // A repository's name is the name of its main worktree's folder.
    const layouts = new Map<string, Promise<{ repo: string; gitDir: string } | undefined>>()
    const layoutOf = (where: string) => {
      const known = layouts.get(where)
      if (known !== undefined) return known
      const argv = ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir']
      const layout = run(argv, { cwd: where }).then(async out => {
        const [common, gitDir] = out?.split('\n') ?? []
        if (common === undefined || gitDir === undefined) {
          layouts.delete(where)
          return undefined
        }
        // The main worktree, as worktreeFor finds it,
        // else the common git folder, less a trailing `/.git`, as a bare repository's may have,
        // whose name names the repository too
        const root =
          (await mainWorktree($, where)) ?? (common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : common)
        return { repo: root.slice(root.lastIndexOf('/') + 1), gitDir }
      })
      layouts.set(where, layout)
      return layout
    }
    // A worktree's repository, and the branch checked out in it now, read from its HEAD file,
    // which names it even before its first commit, or from git when that file is reftable's stub,
    // or the branch that a rebase under way detached it from, as git keeps it in its rebase state,
    // or `detached` when it has none, or nothing when git fails to tell
    const worktreeOf = async (where: string) => {
      const layout = await layoutOf(where)
      if (layout === undefined) return undefined
      const head = await $.fs.read(`${layout.gitDir}/HEAD`).catch(() => undefined)
      if (head === undefined) return undefined
      const named = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]
      // git's exit status 1 says that HEAD is detached, and any other failure tells nothing
      const fromGit = async () => {
        const ran = await $.process
          .run(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: where, timeoutMs: 20000 })
          .catch(() => undefined)
        return ran?.exitCode === 0 ? ran.stdout.trim() : ran?.exitCode === 1 ? undefined : ''
      }
      const branch = named === '.invalid' ? await fromGit() : named
      let rebased: string | undefined
      for (const dir of branch === undefined ? ['rebase-merge', 'rebase-apply'] : []) {
        const name = await $.fs.read(`${layout.gitDir}/${dir}/head-name`).catch(() => undefined)
        rebased ??= /^refs\/heads\/(.+)$/m.exec(name ?? '')?.[1]
      }
      return { repo: layout.repo, branch: branch ?? rebased ?? 'detached' }
    }
    // Note a failure on the board, from when it began,
    // which the next poll that writes the rows drops
    const noteError = async (text: string, now: number): Promise<void> => {
      const last = await read($, board)
      if (last.error?.text !== text) await update($, board, one => ({ ...one, error: { text, since: now } }))
    }

    // What a reviewer's rounds and its tree of agents tell:
    // its oldest task out, timed from when it came or the task before it ended, whichever is later,
    // with when its round began, before any withdrawal,
    // its rounds and their times, all its rounds' time so far included, what its tree spent,
    // how long its round under way ran so far, a withdrawn one included, else its last one,
    // and how long the round before that one took,
    // what its round under way spent, a withdrawn one included, else its last one,
    // when an agent of its tree last did anything,
    // and when its talk started, past the end of its last task
    const describe = (
      one: Rounds['reviewers'][string] | undefined,
      spent: Total & { activeAt?: number },
      now: number,
    ) => {
      const oldest = one?.pending[0]
      const freedAt = one?.freedAt ?? 0
      const clockAt = oldest === undefined ? undefined : Math.max(oldest.at, freedAt)
      // The rounds that ended, a withdrawn one that no task went on with yet, and the one under way
      const totalMs =
        (one?.totalMs ?? 0) +
        (one?.carried?.ms ?? 0) +
        (clockAt === undefined ? 0 : Math.max(0, now - clockAt) + (oldest?.carriedMs ?? 0))
      const { activeAt = 0, ...totals } = spent
      // Zero the start on a reset, should the figures it was taken from drop
      if (oldest?.start !== undefined && isBelow(totals, oldest.start)) {
        oldest.start = { ...NONE }
        isRoundsMoved = true
      }
      const carried = oldest === undefined ? one?.carried : undefined
      const round =
        oldest?.start !== undefined
          ? since(totals, oldest.start)
          : oldest
            ? undefined
            : carried?.start !== undefined
              ? since(totals, carried.start)
              : one?.lastRoundTotal
      const roundMs =
        clockAt !== undefined
          ? Math.max(0, now - clockAt) + (oldest?.carriedMs ?? 0)
          : (carried?.ms ?? one?.lastRoundMs)
      const prevRoundMs = clockAt !== undefined || carried !== undefined ? one?.lastRoundMs : one?.prevRoundMs
      return {
        ...(oldest &&
          clockAt !== undefined && {
            task: {
              kind: oldest.kind,
              since: clockAt,
              roundAt: oldest.roundAt ?? clockAt,
              roundSince: clockAt - (oldest.carriedMs ?? 0),
            },
          }),
        rounds: reviewerRoundCount(one),
        ...(one?.startedAt !== undefined && { startedAt: one.startedAt }),
        ...(one?.lastRoundAt !== undefined && { lastRoundAt: one.lastRoundAt }),
        ...(roundMs !== undefined && { roundMs }),
        ...(prevRoundMs !== undefined && { prevRoundMs }),
        ...(totalMs > 0 && { totalMs }),
        ...(one?.lastSeverities !== undefined && { lastSeverities: one.lastSeverities }),
        ...(one?.withdrawnAt !== undefined && { withdrawnAt: one.withdrawnAt }),
        totals,
        ...(round !== undefined && { round }),
        ...(activeAt > 0 && { activeAt }),
        ...(one?.talkedAt !== undefined && one.talkedAt > freedAt && { talkingSince: one.talkedAt }),
      }
    }

    // When a reviewer last did anything, if QUIET_MS ago or more,
    // and no earlier than `floor`,
    // as after a sleep of the machine, a reload, or a wait on a prompt;
    // never for one whose tree did nothing this session saw
    const quietSinceOf = (activeAt: number | undefined, now: number, floor: number): number | undefined => {
      if (activeAt === undefined) return undefined
      const last = Math.max(floor, activeAt)
      return now - last >= QUIET_MS ? last : undefined
    }

    // By name, the reviewers whose last quiet notice has not entered yet,
    // and when the poll saw each one's status change, or first saw it
    const telling = new Set<string>()
    const seenSince = new Map<string, { status: string; at: number }>()
    // What the usage limits' notices read and write:
    // the store, this session's prompt and the debug log,
    // the usage windows whose limit's notice is on its way,
    // and when one that did not enter goes again, by window
    const limitIo: LimitIo = {
      get: key => $.store.get(key).catch(() => undefined),
      set: (key, value) => $.store.set(key, value).then(
        () => undefined,
        () => undefined,
      ),
      submit: text => $.prompt.submit({ text }).then(ran => ran.drop === undefined),
      log: line => void $.ui.log(`autoreview: ${line}`, { to: 'debug' }),
      telling: new Set(),
      retryAt: new Map(),
    }
    // The HEADs of the rows that a commit has moved past the snapshot their new changes count from,
    // with no task out, and since when, and whether the message about them is on its way
    let behindSince: { key: string; at: number } | undefined
    let isBehindTelling = false
    // What the review file has left out of its counts, by its key, and since when,
    // and whether the message about it is on its way
    let lacksSince: { key: string; at: number } | undefined
    let isLacksTelling = false
    // Whether a poll moved a start to 0 in the rounds, which it writes once its rows are done
    let isRoundsMoved = false
    // Whether a poll of this load of the plugin has known a review
    let hasKnownReview = false
    // When the polls went on after a gap that means the machine slept
    let awakeAt = 0

    // Whether a reviewer is busy, which keeps the polls fast
    let isActive = false
    // The redraws every tick while a row shows a running time,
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

    // Ask for the reviewers of this session and whether there are changes they have not seen,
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
        // and empty it once a review it knew goes away, or once no review is named,
        // as after a reload that finds the review ended.
        if (!file) {
          isActive = false
          tickWhile(false, now)
          // A review still known, with a state file that does not parse, keeps the panes up
          // to show its error, as the end of a poll does, but for one the user closed by hand.
          const isNamed = (await read($, review)) !== ''
          if (isNamed && (await read($, board)).error !== undefined) {
            await keepPanesUp($)
            return
          }
          const isStale = last.reviewers.length > 0 || last.error !== undefined
          if ((hasKnownReview || !isNamed) && isStale) {
            await update($, board, () => ({ reviewers: [], snapshots: [] }))
            await retitleCockpit($)
          }
          return
        }
        hasKnownReview = true
        void fetchUsage($, now, file.pausedWindow)

        const all = await roundsOf($, file.path)
        // The windows the limits go by
        const windows = (await read($, usage)).windows

        // Check the usage limits as soon as the review file is found,
        // so that a row that fails to build stops none,
        // waiting for the store's reads and writes but not for the notices it sends
        await checkLimits(limitIo, file, windows, now)

        // The agents, with the parent of each one listed whose spawn the rounds miss,
        // as a forked skill's, and what each tree of them spent
        const listed = await $.agent.list()
        let hasNewParent = false
        for (const one of listed) {
          if (all.agents?.[one.id]?.parent !== undefined) continue
          agentIn(all, one.id).parent = one.parentId ?? ''
          hasNewParent = true
        }
        if (hasNewParent || foldGone(all, new Set(listed.map(one => one.id)))) keepRounds($)
        const agents = all.agents ?? {}
        const dev = all.dev
        const spent = treesOf(agents)
        // The reviewers' agents, at the tops of their trees,
        // and the agents that work now: for each reviewer, those under it, by its agent,
        // and for this session, every one outside the reviewers' trees
        const tops = new Set(file.stateReviewers.flatMap(one => (one.agent === undefined ? [] : [one.agent])))
        const working: Record<string, number> = {}
        let devWorking = 0
        for (const one of listed) {
          if (!LIVE.includes(one.status)) continue
          const top = topOf(agents, one.id)
          if (!tops.has(top)) devWorking += 1
          else if (top !== one.id) working[top] = (working[top] ?? 0) + 1
        }
        // A reviewer's state, by its agent's in the agent list:
        // busy while it runs a turn, is about to, or waits on an Agent call of its own,
        // as on its @code-review, failed once it failed or was stopped,
        // or once the list dropped it with its task out
        // after a run that an error or an interrupt ended, having handed back no report,
        // and idle otherwise, as between its turns,
        // and once it ended or the list dropped it, as a message goes on with it then
        const statusOf = (id: string | undefined, agent: AgentInfo | undefined, isOut: boolean): Reviewer['status'] =>
          agent === undefined
            ? isOut && id !== undefined && failedRuns.has(id)
              ? 'failed'
              : 'idle'
            : agent.status === 'running' || agent.status === 'pending' || agent.status === 'waiting'
              ? 'busy'
              : agent.status === 'failed' || agent.status === 'killed'
                ? 'failed'
                : 'idle'
        const described = file.stateReviewers
          .map(one => {
            const label = NAME.test(one.name) ? one.name.slice(-1).toUpperCase() : one.name
            const isOut = (all.reviewers[one.name]?.pending.length ?? 0) > 0
            const status = statusOf(one.agent, listed.find(agent => agent.id === one.agent), isOut)
            const tree = one.agent === undefined ? undefined : spent[one.agent]
            const own = describe(all.reviewers[one.name], tree ?? NONE, now)
            // With what it did before its adoption added, its round under way aside
            const facts = withBefore(own, one.before)
            // Busy, or idle with its task out, as when its turn ended with no result
            const seen = seenSince.get(one.name)
            if (seen?.status !== status) seenSince.set(one.name, { status, at: now })
            const isWatched = status === 'busy' || (status === 'idle' && facts.task !== undefined)
            // No earlier than its task's start,
            // as a task sent to one long idle starts its watch anew
            const floor = Math.max(awakeAt, seenSince.get(one.name)?.at ?? now, facts.task?.since ?? 0)
            const quietSince = isWatched && !file.isPaused ? quietSinceOf(facts.activeAt, now, floor) : undefined
            return { ...one, label, status, facts, quietSince }
          })
          .sort((a, b) => a.label.localeCompare(b.label))
        if (isRoundsMoved) {
          isRoundsMoved = false
          await writeRounds($)
        }

        // How full a reviewer's context window is,
        // in percent of this session's window when it runs the same model, as the engine reads it
        const { context: ownContext, cost: ownCost } = await $.session.usage()
        // This session's own context: the count of its last response,
        // else, as before its first response since a start or a compaction,
        // the engine's local estimate, which costs no request
        const estimated =
          ownContext.tokens !== undefined
            ? undefined
            : (await $.session.usage({ breakdown: 'summary' }).catch(() => undefined))?.context.breakdown?.totalTokens
        const devContext: Context | undefined =
          ownContext.tokens !== undefined
            ? {
                tokens: ownContext.tokens,
                ...(ownContext.percent !== undefined && { percent: Math.round(ownContext.percent) }),
              }
            : estimated === undefined
              ? undefined
              : {
                  tokens: estimated,
                  ...(ownContext.window > 0 && { percent: Math.round((100 * estimated) / ownContext.window) }),
                  isEstimate: true,
                }
        const contextOf = (tokens: number, modelId: string | undefined): Context => ({
          tokens,
          ...(modelId !== undefined &&
            modelId === dev?.model &&
            ownContext.window > 0 && { percent: Math.round((100 * tokens) / ownContext.window) }),
        })
        const reviewers = described.map(
          ({ label, name, agent, status, facts, startedAt, effort, model }): Reviewer => {
            const { task, totals, round, withdrawnAt, talkingSince, activeAt, ...about } = facts
            // Its own loop's facts, whose last response gives its model and context
            const own = agent === undefined ? undefined : agents[agent]
            const modelId = own?.model ?? model
            // When it started finishing its last task:
            // when that task ended, by its result or its withdrawal
            const finishingSince = Math.max(about.lastRoundAt ?? 0, withdrawnAt ?? 0) || undefined
            return {
              label,
              name,
              status,
              // On its task while busy, or idle with it out, as when its turn ended with no result,
              // and on its status alone otherwise, even with a task out
              ...((status === 'busy' || status === 'idle') &&
                task && { task: task.kind, since: task.since, roundAt: task.roundAt, roundSince: task.roundSince }),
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
              ...about,
              // As its entry in the state file gives it,
              // else its first task, as the rounds file holds it
              startedAt: startedAt ?? about.startedAt,
              ...(modelId !== undefined && { model: modelName(modelId) }),
              ...(effort !== undefined && { effort }),
              tokens: totals,
              // Its subagents that work now, whatever its state, unknown with no agent ID
              ...(agent !== undefined && { subagents: working[agent] ?? 0 }),
              ...(round !== undefined && { roundTokens: round }),
              ...(own?.context !== undefined && { context: contextOf(own.context, own.model) }),
            }
          },
        )
        // This session as the developer, since the review began:
        // the time its turns took, and what its main loop and the trees of agents
        // that are no reviewer's spent
        const reviewStart = Math.min(...reviewers.map(one => one.startedAt ?? Infinity))
        const others = Object.entries(spent).flatMap(([top, tree]) => (tops.has(top) ? [] : [tree]))
        const devSpent = sumOf([dev ?? NONE, ...others, ...(file.before === undefined ? [] : [file.before])])
        // A pause ends the round's fixing, as the next round's start does.
        if (file.isPaused && all.firstResultAt !== undefined) {
          endFixing(all, now)
          await writeRounds($)
        }
        const reviewerRounds = file.stateReviewers.map(one => all.reviewers[one.name])
        // A report that launches carried, as those of adopted reviewers,
        // starts a round of this session's once every reviewer holds it,
        // from the earliest of those tasks, as a report by message does;
        // a warm launch's, which the new reviewer alone holds, starts none,
        // unless it is the only reviewer the state file names
        const newest = reviewerRounds.map(one => one?.pending[one.pending.length - 1])
        const report = newest[0]
        if (
          report?.kind === 'verifying' &&
          !isSameSnapshots(all.roundSnapshots ?? [], report.snapshots) &&
          newest.every(task => task?.kind === 'verifying' && isSameSnapshots(task.snapshots, report.snapshots))
        ) {
          startRound(all, report.snapshots, Math.min(...newest.map(task => task?.at ?? Infinity)), true)
          await writeRounds($)
        }
        const isTaskOut = reviewerRounds.some(one => (one?.pending.length ?? 0) > 0)
        // When the oldest task out went, as a launch's, which starts no round
        const oldestOutAt = Math.min(Infinity, ...reviewerRounds.map(one => one?.pending[0]?.at ?? Infinity))
        // From the round's first task; a task sent again within it starts no round
        const sentAt = all.roundAt ?? all.lastTask?.at ?? 0
        const results = reviewerRounds.filter(one => (one?.lastRoundAt ?? -1) >= sentAt)
        const lastResultAt = Math.max(0, ...results.map(one => one?.lastRoundAt ?? 0))
        const listenedAt = Math.max(lastResultAt, turnEndedAt ?? 0)
        // A turn under way that started before the review was known is noted now, late,
        // so that it shows as fixing and a turn queued after it counts it
        const startedAt = turnStartedAt
        const turnNote = turnNoteOf(isInTurn, isTurnNoted)
        if (turnNote === 'late' && startedAt !== undefined) {
          const noted = await read($, notedTurn)
          if (turnNoteOf(isInTurn, isTurnNoted) === 'late' && startedAt === turnStartedAt) {
            turnLateIn(all, noted, startedAt)
            isTurnNoted = true
            await update($, notedTurn, () => startedAt)
            keepRounds($)
          }
        } else if (turnNote === 'forget') await forgetStaleTurn($, all)
        const devRound = devStateOf(all, { isTaskOut, sentAt, oldestOutAt, listenedAt, turnEndedAt })
        const developer: Developer = {
          ...(dev?.model !== undefined && { model: modelName(dev.model) }),
          ...(dev?.effort !== undefined && { effort: dev.effort }),
          ...(Number.isFinite(reviewStart) && { startedAt: reviewStart }),
          totalMs: (dev?.ms ?? 0) + (file.before?.ms ?? 0),
          tokens: devSpent,
          // Its subagents that work now, outside the reviewers' trees
          subagents: devWorking,
          ...(devRoundCount(all) !== undefined && { rounds: devRoundCount(all) }),
          ...devRound,
          ...(all.lastFixMs !== undefined && { lastFixMs: all.lastFixMs }),
          ...(all.prevFixMs !== undefined && { prevFixMs: all.prevFixMs }),
          ...(devContext !== undefined && { context: devContext }),
        }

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
        // The review's repositories, each with its snapshot in the newest task this session sent,
        // as a row each, in the task's order,
        // and with the commit at its place in the state file's snapshots of a change
        // with nothing new to review, when it gives one per row,
        // in the checkout that entry names, as after a merge that moved the work with no task,
        // else in the worktree the task names with it
        const sent = all.lastTask
        const named = Object.entries(sent?.pathOf ?? {})
        const pathOf = (commit: string) =>
          named.find(([one]) => one.startsWith(commit) || commit.startsWith(one))?.[1]
        const rows = (sent?.snapshots ?? []).map((commit, i, each) => {
          const nothing = file.nothingNewAt.length === each.length ? file.nothingNewAt[i] : undefined
          return { commit, nothingNew: nothing?.commit, path: nothing?.path ?? pathOf(commit) }
        })
        const exists = (path: string | undefined) =>
          path === undefined ? Promise.resolve(false) : $.fs.stat(path).then(() => true, () => false)
        // Each row's checkout, while that exists
        const wheres = await Promise.all(rows.map(async ({ path }) => ((await exists(path)) ? path : undefined)))
        const shown = await Promise.all(
          rows.map(async ({ commit, nothingNew, path }, i): Promise<Snapshot | undefined> => {
            const where = wheres[i]
            // A gone checkout gives no row, as nothing there tells whether the work moved on
            if (where === undefined && path !== undefined) return undefined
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
              commit,
              ...(hasNewChanges !== undefined && { hasNewChanges }),
              ...(hasNewChanges === undefined && where !== undefined && isChecking && { isChecking }),
            }
          }),
        )
        const snapshots = shown.filter((one): one is Snapshot => one !== undefined)
        // Writing the rows drops an error that an earlier poll noted,
        // but a state file's or a review file's that stays.
        const { isPaused, pausedWindow, weekLimit, fiveHourLimit, autoresume } = file
        const { statuses, severities, categories, uncounted, isHumanReview } = file
        // The session's usage gives no cost where the host keeps no cost ledger.
        const isPriced = ownCost !== undefined
        const rowsNow = {
          reviewers: isPriced ? reviewers : reviewers.map(unpriced),
          developer: isPriced ? developer : unpriced(developer),
          snapshots,
          reviewFile: openingOf(file.path, wheres),
          ...(ownCost?.hasUnknownPrice === true && { hasUnknownPrice: true }),
          ...(!isPriced && { hasNoCost: true }),
          ...(statuses !== undefined && { statuses, severities, categories, uncounted }),
          ...(isHumanReview === true && { isHumanReview }),
          isPaused,
          ...(pausedWindow !== undefined && { pausedWindow }),
          weekLimit,
          fiveHourLimit,
          autoresume,
          ...((stateError ?? readError) !== undefined && { error: stateError ?? readError }),
        }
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
        // Out to a reviewer the state file names, as a rounds file's entries outlive theirs
        const isAnyOut = file.stateReviewers.some(one => (all.reviewers[one.name]?.pending.length ?? 0) > 0)
        // A row's HEAD when it is past the snapshot the row's new changes count from,
        // as neither that snapshot nor its parent, the commit it was taken on, when it has one,
        // so that this session's own edits, which go out once done, bring no message
        const headPast = async ({ commit, nothingNew, path: where }: (typeof rows)[number], i: number) => {
          if (shown[i]?.hasNewChanges !== true || where === undefined) return undefined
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
                const repo = shown[i]?.repo
                const from = (nothingNew ?? commit).slice(0, 8)
                return head === undefined ? [] : [`from snapshot ${from} to ${head.slice(0, 8)}${repo ? ` in ${repo}` : ''}`]
              })
              const text =
                `The work has moved ${moved.join(', and ')} with no task out: ` +
                'send the reviewers a round, or mark the change as nothing new to review, ' +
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
                  $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
                  await $.store.delete(storeKey).catch(() => undefined)
                  behindSince = { key, at: (await $.clock.now()) - BEHIND_MS + RETRY_MS }
                })
                .finally(() => {
                  isBehindTelling = false
                })
            }
          }
        }

        // Tell this session what the review file leaves out of its counts,
        // once it has left the same out for LACKS_MS between this session's turns,
        // and once for each set of what it leaves out, unless the review is paused.
        // A message that does not enter goes again RETRY_MS later.
        const lacks = file.isPaused ? [] : (uncounted ?? [])
        const lacksKey = lacks.length > 0 ? lacks.join('; ') : undefined
        const lacksStoreKey = `lacksTold:${file.path}`
        const toldLacks = lacksKey === undefined ? undefined : await $.store.get(lacksStoreKey).catch(() => undefined)
        const step = lacksStep(lacksSince, lacksKey, now, isInTurn, typeof toldLacks === 'string' ? toldLacks : undefined)
        lacksSince = step.since
        if (step.isDue && lacksKey !== undefined && !isLacksTelling) {
          isLacksTelling = true
          // Kept as told as it is raised, so that a reload while it waits sends it no second time
          await $.store.set(lacksStoreKey, lacksKey).catch(() => undefined)
          const key = lacksKey
          const retry = async () => {
            await $.store.delete(lacksStoreKey).catch(() => undefined)
            lacksSince = { key, at: (await $.clock.now()) - LACKS_MS + RETRY_MS }
          }
          void $.prompt
            .submit({ text: lacksNotice(lacks) })
            .then(async ran => {
              if (ran.drop !== undefined) await retry()
            })
            .catch(async error => {
              $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
              await retry()
            })
            .finally(() => {
              isLacksTelling = false
            })
        }

        // Tell this session of a reviewer quiet on its task, or busy after its result,
        // as the autoreview skill checks on it then,
        // unless the review is paused, or the last notice for it has not entered yet.
        // A notice that does not enter, as while a Stop stands, goes again RETRY_MS later.
        // A quiet stretch is the same while its tree has done nothing since,
        // by when it last did anything, which a floor or a reload leaves alone,
        // and what was told of it is kept in the state, which a reload keeps.
        const toldNow = await read($, quietTold)
        const setTold = (id: string, one: { activeAt: number; due: number } | undefined) =>
          update($, quietTold, all => {
            const { [id]: _, ...rest } = all
            return one === undefined ? rest : { ...rest, [id]: one }
          })
        for (const { name, status, facts, quietSince } of described) {
          const activeAt = facts.activeAt
          const isOn = facts.task !== undefined || status === 'busy'
          // What was told goes once the stretch ends, as its tree did something since
          // or is no longer on its task nor busy, and not while a floor hides its quiet time.
          let kept = toldNow[name]
          if (kept !== undefined && (!isOn || activeAt !== kept.activeAt)) {
            await setTold(name, undefined)
            kept = undefined
          }
          if (quietSince === undefined || activeAt === undefined || !isOn) continue
          if (telling.has(name)) continue
          const notice = quietNotice(kept, activeAt, now - quietSince)
          if (notice === undefined) continue
          await setTold(name, notice)
          telling.add(name)
          // Its state as its row names it, after "has been": its task while one is out,
          // as "on its full review" for a /code-review,
          // else talking or finishing the task its last result or withdrawal ended
          const doing =
            facts.task !== undefined
              ? facts.task.kind === 'reviewing'
                ? `on its ${TASKS.reviewing}`
                : TASKS[facts.task.kind]
              : facts.talkingSince !== undefined
                ? 'talking'
                : 'finishing its last task'
          const text =
            `${name} has been ${doing}, with nothing done by it or its subagents ` +
            `for ${elapsedInTwoUnits(now - quietSince)}: check on it, per the autoreview skill.`
          void $.prompt
            .submit({ text })
            .then(async ran => {
              // One that entered after a long turn restarts the doubling from then.
              if (ran.drop === undefined) {
                const entered = await $.clock.now()
                if ((await read($, quietTold))[name]?.activeAt === activeAt) {
                  await setTold(name, { activeAt, due: 2 * (entered - quietSince) })
                }
                return
              }
              await setTold(name, { activeAt, due: now - quietSince + RETRY_MS })
              $.ui.log(`autoreview: the notice about ${name} did not enter`, { to: 'debug' })
            })
            .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
            .finally(() => telling.delete(name))
        }

        isActive = reviewers.some(one => one.status === 'busy')
        // Only a running time changes by the second, as the times a state began show as clock times
        tickWhile(developer.fixSince !== undefined || reviewers.some(one => one.roundSince !== undefined), now)

        // Keep the panes up while the session has reviewers, as after an unload closed them,
        // except one the user closed by hand, which stays closed
        // until `/autoreview-cockpit` or `/autoreview-findings`.
        await keepPanesUp($)
      } catch (error) {
        $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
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

  on('command.run', { command: 'autoreview-cockpit' }, async ($, e) => {
    if (!isFullscreenAt(e)) return { text: FULLSCREEN_ONLY }
    await update($, closed, () => false)
    await $.ui.open({ id: PANE, title: await titleOf($), columns: COLUMNS })
    await putCockpitFirst($)
    return { text: await showPane($, PANE, await titleOf($), 'Autoreview Cockpit') }
  })
  on('command.run', { command: 'autoreview-findings' }, async ($, e) => {
    if (!isFullscreenAt(e)) return { text: FULLSCREEN_ONLY }
    await update($, findingsClosed, () => false)
    // The Cockpit is placed first, unless the user closed it by hand, so that its tab comes first,
    // as the user's command places a pane that waits for a wider terminal too
    const up = await $.ui.panes()
    if (!up.some(pane => pane.id === PANE && pane.isPlaced) && !(await read($, closed))) {
      await $.ui.open({ id: PANE, title: await titleOf($), columns: COLUMNS })
    }
    await $.ui.open({ id: FINDINGS_PANE, title: FINDINGS_TITLE, columns: COLUMNS })
    // A findings pane placed before the Cockpit moves after it
    await putCockpitFirst($)
    return { text: await showPane($, FINDINGS_PANE, FINDINGS_TITLE, 'Autoreview Findings') }
  })
  on('command.run', { command: 'autoreview-tokens' }, async $ => {
    await update($, unit, () => 'tokens')
    return { text: "The Autoreview Cockpit shows tokens as input and output, with each agent's estimated cost." }
  })
  on('command.run', { command: 'autoreview-dollars' }, async $ => {
    await update($, unit, () => 'dollars')
    return { text: 'The Autoreview Cockpit shows estimated costs in place of tokens.' }
  })

  // Keep this session's review and its rounds from what its own loop does as it goes:
  // a write, a message or a command that names the review learns where it is,
  // and a message to a reviewer, by its agent's ID or its name, notes what it sends.
  // A message that reached no agent counts for nothing.
  // Look at the reviewers right after the snapshot script,
  // so that the pane follows the work at once.
  on('tool.call', { tool: ['Bash', 'SendMessage', 'Write', 'Edit'] }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined) return ran
    // A write of the state file with a pause in it applies the pause notices that entered,
    // so it ends their links, which a resume written in the same turn then leaves ended,
    // also when the call goes on to fail, as a Bash command may after its write
    if (e.tool !== 'SendMessage') {
      const path = await read($, review)
      const stateName = path.replace(/\.review$/, '.state.json').split('/').at(-1) ?? ''
      const named = e.tool === 'Bash' ? e.command : String(e.file_path ?? '')
      if (path !== '' && named.includes(stateName) && (await stateAt($, path))?.paused !== undefined) {
        for (const kind of FETCHED_WINDOWS) await $.store.set(`${kind}Pending:${path}`, '').catch(() => undefined)
      }
    }
    if (ran.isError === true) return ran
    // The result's own `success` field, as the record repeats the call's summary further on
    if (e.tool === 'SendMessage' && /^"?\{\\?"success\\?":false\b/.test(JSON.stringify(ran.result ?? ''))) return ran
    const named =
      e.tool === 'Bash' ? e.command : e.tool === 'SendMessage' ? String(e.message ?? '') : String(e.file_path ?? '')
    await learnReview($, named)
    if (e.tool === 'SendMessage') {
      // A name that two agents share takes a ref, as `rw-a [b1a663]`.
      const to = await reviewerOf($, String(e.to ?? '').replace(/ \[\w+\]$/, ''))
      if (to !== undefined) {
        const at = await $.clock.now()
        await noteTo($, to, String(e.message ?? '').trim(), at)
        // Look at the reviewers right after, as the message may wake one.
        fastUntil = at + FAST_MS
        void pollNow()
      }
    }
    if (e.tool === 'Bash' && /(?:autoreview|add-review)\/snapshot/.test(e.command)) {
      forgetTrees()
      void pollNow()
    }
    return ran
  })

  // Keep the plan's usage from every measurement of this session,
  // which the engine takes after each turn and whenever a window moves a whole point,
  // whichever request moved it, a reviewer's included, as the windows are the account's.
  on('session.measure', async ($, e, next) => {
    const reading = readingOf(e.rateLimits, await $.clock.now())
    if (reading.windows.length > 0) await update($, usage, () => reading)
    return next(e)
  })

  // Remember a close by the user's hand, and only that: an unload closes it too.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await update($, closed, () => true)
    if (e.id === FINDINGS_PANE && e.origin.kind === 'person') await update($, findingsClosed, () => true)
    return next(e)
  })

  // Learn the renderer from the terminal's band above the prompt, which it draws in either one,
  // and not from another surface's, which reports a layout of its own,
  // drawing no row of this plugin's there,
  // and open the panes once it tells the fullscreen renderer while a review is known,
  // rather than at the next poll, which may come long after a reload or a switch to it
  on('ui.render', { component: 'AbovePrompt', surface: 'terminal' }, async ($, e, next) => {
    const isFullscreen = e.viewport?.isFullscreen
    if (isFullscreen !== undefined && isFullscreen !== fullscreen) {
      fullscreen = isFullscreen
      if (isFullscreen && (await read($, review)) !== '') {
        void keepPanesUp($).catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
      }
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    // A table's total row, with its leader dim
    const totaled = (line: string | undefined) => {
      const [label, leader, rest] = totalRowOf(line)
      return [label, <Text dimColor>{leader}</Text>, rest]
    }
    const now = await $.clock.now()
    const {
      reviewers, developer, snapshots, reviewFile, error, hasUnknownPrice, hasNoCost,
      isPaused, pausedWindow, weekLimit, fiveHourLimit, autoresume,
    } = await read($, board)
    const nudges = await read($, nudged)
    const nudgedAt = (one: Reviewer | undefined) => nudgedAtOf(one, nudges, isPaused)
    // The plan's usage, a row per window that has a reading,
    // or before any reading, a limit, as a plan reports only the windows it has,
    // so that a limit on a window it lacks, as a bare `/autoreview pause <N>` sets, shows nothing:
    // the share used, rounded down,
    // so that it reads as the pause share only once the plugin finds it so,
    // 0% once the window has reset since the reading, until a new one;
    // when it next resets, empty once it has reset; the share at which the review pauses;
    // and whether that pause lifts by itself as the window starts anew, which autoresume says.
    // A window with a limit but no reading shows only that share
    // and whether its pause lifts by itself.
    // A row is bold and yellow while the review is paused
    // and its usage has reached that share, as the plugin tells it,
    // or the state file names its window as the one whose start lifts the pause,
    // and gray otherwise.
    const readings = (await read($, usage)).windows
    const limitOf: Record<string, number | undefined> = { five_hour: fiveHourLimit, seven_day: weekLimit }
    const resumesOf: Record<string, boolean | undefined> = {
      five_hour: autoresume?.fiveHour,
      seven_day: autoresume?.week,
    }
    const reachedRows: boolean[] = []
    const usageRows = Object.keys(WINDOWS).flatMap(kind => {
      const one = readings.find(reading => reading.kind === kind)
      const limit = limitOf[kind]
      if (one === undefined && (limit === undefined || readings.length > 0)) return []
      const hasReset = one?.resetsAt !== undefined && one.resetsAt <= now
      const isReached = limit !== undefined && one !== undefined && !hasReset && one.percentUsed >= limit
      reachedRows.push(isPaused === true && (isReached || kind === pausedWindow))
      return [
        [
          WINDOWS[kind] ?? kind,
          one === undefined ? '' : `${hasReset ? 0 : Math.floor(one.percentUsed)}%`,
          one?.resetsAt === undefined || hasReset ? '' : shortDateTime(one.resetsAt, now),
          limit === undefined ? '' : `${limit}%`,
          limit === undefined ? '' : resumesOf[kind] === true ? 'on' : 'off',
        ],
      ]
    })
    // The window, a share such as 100%, a time such as 11-19 03:03, a share such as 98%,
    // and on or off
    const usageLines = linesOf(
      [['WINDOW', 'used', 'resets', 'pause at', 'autoresume'], ...usageRows],
      [{ width: 5 }, { isNumber: true, width: 4 }, { width: 11 }, { isNumber: true, width: 4 }, { width: 10 }],
    )
    const hasUsage = usageRows.length > 0
    // The tokens of the whole review: the developer's since it began, and the reviewers'
    const total = [developer?.tokens, ...reviewers.map(one => one.tokens)].reduce<Tokens>(
      (sum, one) => plus(sum, one),
      { input: 0, output: 0 },
    )
    // Tokens as input and output, or costs in their place,
    // as `/autoreview-tokens` and `/autoreview-dollars` set.
    // A cost is a part of Claude Code's estimate, which `/cost` totals for the session,
    // and not the bill, which it can run over or under,
    // and usage within a subscription's plan costs no dollars, so its column is headed `~cost`.
    const inDollars = (await read($, unit)) === 'dollars'
    const costCell = (tokens: Tokens | undefined) => (tokens?.cost === undefined ? '' : costText(tokens.cost))
    const costColumn = { isNumber: true, width: 5 }
    const tokenHeads = inDollars ? ['~cost'] : ['in', 'out']
    const tokenCells = (tokens: Tokens | undefined) =>
      inDollars
        ? [costCell(tokens)]
        : tokens === undefined
          ? ['', '']
          : [tokensText(tokens.input), tokensText(tokens.output)]
    const tokenColumns = inDollars
      ? [costColumn]
      : [
          { isNumber: true, width: 4 },
          { isNumber: true, width: 4 },
        ]
    // The agents table's tokens with each agent's cost beside them, or the cost alone
    const agentHeads = inDollars ? tokenHeads : [...tokenHeads, '~cost']
    const agentCells = (tokens: Tokens | undefined) =>
      inDollars ? tokenCells(tokens) : [...tokenCells(tokens), costCell(tokens)]
    const agentColumns = inDollars ? tokenColumns : [...tokenColumns, costColumn]
    // The agents as two tables.
    // The first gives each agent as a whole, the developer, the fixing session, first,
    // with its reviewers drawn under it as a tree:
    // its model and effort, when it started,
    // how many of its subagents work now,
    // how long all its rounds took, each from when its clock started to its result,
    // so counting any time it spent stuck or idle with its task out,
    // the round under way so far included, and a round a withdrawal cut short,
    // the tokens it and its subagents used while the review was known,
    // input and output and their cost, as Total's comment gives it, or the cost alone,
    // and how full its context window is,
    // and for the developer, the time its turns took since the review began,
    // and the tokens and the cost that no reviewer's tree took since then, or the cost alone.
    // A reviewer's label in the agents table,
    // as a branch of a tree under DEV, which started it, when DEV has a row
    const labelOf = (one: Reviewer, i: number) =>
      developer === undefined ? one.label : `${i === reviewers.length - 1 ? '└' : '├'}╴${one.label}`
    const agentLines = linesOf(
      [
        ['AGENT', 'model', 'effort', 'started', 'sub', 'time', ...agentHeads, 'ctx'],
        ...(developer === undefined
          ? []
          : [
              [
                'DEV',
                developer.model ?? '',
                developer.effort ?? '',
                developer.startedAt !== undefined ? shortDateTime(developer.startedAt, now) : '',
                developer.subagents !== undefined ? String(developer.subagents) : '',
                developer.totalMs !== undefined ? elapsed(developer.totalMs) : '',
                ...agentCells(developer.tokens),
                contextText(developer.context),
              ],
            ]),
        ...reviewers.map((one, i) => [
          labelOf(one, i),
          one.model ?? '',
          one.effort ?? '',
          one.startedAt !== undefined ? shortDateTime(one.startedAt, now) : '',
          one.subagents !== undefined ? String(one.subagents) : '',
          one.totalMs !== undefined ? elapsed(one.totalMs) : '',
          ...agentCells(one.tokens),
          contextText(one.context),
        ]),
        // The totals of the whole review, under the agents' rows, with no line between,
        // as the totals are at full brightness and the rows gray:
        // the subagents, the time, the tokens and the cost, or the cost alone,
        // under `total` written across the four empty cells before them, as one cell
        [
          '',
          '',
          '',
          '',
          String(reviewers.reduce((sum, one) => sum + (one.subagents ?? 0), developer?.subagents ?? 0)),
          elapsed(reviewers.reduce((sum, one) => sum + (one.totalMs ?? 0), developer?.totalMs ?? 0)),
          ...agentCells(total),
          '',
        ],
      ],
      // The label, a model such as Sonnet 5.10, as modelName takes a minor version of two digits,
      // an effort such as medium, a start such as 11-19 03:03, a count of subagents to 999,
      // a duration such as 12m, token counts such as 1.2M, a cost such as $1.2k,
      // and a share of the context window such as 34%, or its tokens
      [
        { width: 2 },
        { width: 11 },
        { width: 6 },
        { width: 11 },
        { isNumber: true, width: 3 },
        { isNumber: true, width: 4 },
        ...agentColumns,
        { isNumber: true, width: 4 },
      ],
    )
    // The second gives each, under ROUND, its round under way, a paused one included,
    // else its last: its number, under #, the state it is in, when that state began,
    // how long the round ran so far, as a paused round may go on after a resume,
    // how long the round before it took, as prev,
    // the tokens of its round,
    // and how many new findings its last result gave of each severity, as crit, maj and min,
    // last, as a round's result comes at its end.
    // DEV's row, first, gives its reports as its rounds, what it does in the round under way,
    // fixing or listening, and since when,
    // and its fixings as a reviewer's rounds:
    // while a round's fixing goes on, fixing or listening,
    // how long it has fixed so far and how long its last fixing took,
    // else how long its last fixing took, and the one before it,
    // each the time of its turns from a round's first result that found something
    // to the next round's start, a launch on a full review with no task out, or a pause.
    const timeCell = (ms: number | undefined) => (ms === undefined ? '' : elapsedInTwoUnits(ms))
    const atCell = (ms: number | undefined) => (ms === undefined ? '' : shortDateTime(ms, now))
    // The rounds' totals: their tokens,
    // and the new findings of each severity of the reviewers' last results that show their counts,
    // as a row with an unrated finding shows none, so that the totals sum the rows above them,
    // none while no row shows counts
    const roundTotal = reviewers.reduce<Tokens>((sum, one) => plus(sum, one.roundTokens), { input: 0, output: 0 })
    const rated = reviewers.filter(one => one.lastSeverities !== undefined && (one.lastSeverities.unrated ?? 0) === 0)
    const severityTotals = Object.keys(SEVERITIES).map(name =>
      rated.length > 0 ? String(rated.reduce((sum, one) => sum + (one.lastSeverities?.[name] ?? 0), 0)) : '',
    )
    const roundLines = linesOf(
      [
        ['ROUND', '#', 'state', 'at', 'dur', 'prev', ...tokenHeads, ...Object.values(SEVERITIES)],
        ...(developer === undefined
          ? []
          : [
              [
                'DEV',
                developer.rounds !== undefined ? String(developer.rounds) : '',
                developer.state ?? '',
                atCell(developer.since),
                ...(developer.fixMs !== undefined
                  ? [
                      timeCell(
                        developer.fixMs + (developer.fixSince === undefined ? 0 : Math.max(0, now - developer.fixSince)),
                      ),
                      timeCell(developer.lastFixMs),
                    ]
                  : [timeCell(developer.lastFixMs), timeCell(developer.prevFixMs)]),
                ...tokenCells(undefined),
                ...Object.keys(SEVERITIES).map(() => ''),
              ],
            ]),
        ...reviewers.map(one => {
          // The state and when it began:
          // on its task since its round began, before any withdrawal,
          // as "full review" or "verifying",
          // or nudging since this session first nudged it;
          // busy with no task out, talking since a message went to it,
          // else finishing its last task since it ended;
          // paused since a pause took its task;
          // failed once its run failed;
          // finished since its last round ended,
          // or with no time for an adopted one whose rounds ended before with no time given;
          // else ready, as one that has not ended a round yet,
          // such as one whose only round was withdrawn.
          const [state, at] =
            nudgedAt(one) !== undefined
              ? ['nudging', nudgedAt(one)]
              : one.task !== undefined
                ? [TASKS[one.task], one.roundAt]
                : one.status === 'busy'
                  ? [one.isTalking ? 'talking' : 'finishing', one.since]
                  : one.pausedAt !== undefined
                    ? ['paused', one.pausedAt]
                    : one.status === 'failed'
                      ? ['failed', undefined]
                      : one.lastRoundAt !== undefined
                        ? ['finished', one.lastRoundAt]
                        : [one.hasRoundsBefore === true ? 'finished' : 'ready', undefined]
          return [
            one.label,
            String(one.rounds),
            state,
            atCell(at),
            // While on its task, worked out as it is drawn, as DEV's is,
            // so that it moves each second
            timeCell(one.roundSince !== undefined ? Math.max(0, now - one.roundSince) : one.roundMs),
            timeCell(one.prevRoundMs),
            ...tokenCells(one.roundTokens),
            // None while its last result gave a new finding counted as unrated,
            // as its counts are not known then
            ...Object.keys(SEVERITIES).map(name =>
              one.lastSeverities === undefined || (one.lastSeverities.unrated ?? 0) > 0
                ? ''
                : String(one.lastSeverities[name] ?? 0),
            ),
          ]
        }),
        // The totals, under the rows with no line between, as the agents table's are,
        // under `total` written across the empty cells before them
        ['', '', '', '', '', '', ...tokenCells(roundTotal), ...severityTotals],
      ],
      // The label, the round's number to 999, a state such as full review,
      // a time such as 12-05 22:51, two durations such as 99d 23h,
      // token counts such as 1.2M, or a cost such as $45.6,
      // and the new findings of each severity to 999,
      // filling COLUMNS, as a cost takes less than its tokens,
      // or narrowing toward a narrower pane as far as gaps of one space allow,
      // as the findings pane's tables do, so that they line up at COLUMNS in a pane as wide,
      // and at the pane's edge in a narrower one that cuts them
      [
        { width: 2 },
        { isNumber: true, width: 3 },
        { width: 11 },
        { width: 11 },
        { isNumber: true, width: 7 },
        { isNumber: true, width: 7 },
        ...tokenColumns,
        { isNumber: true, width: 4 },
        { isNumber: true, width: 3 },
        { isNumber: true, width: 3 },
      ],
      Math.min(COLUMNS, e.props.bodyColumns),
    )
    // The third gives each repository of the review, as the newest task names it,
    // in its checkout, the one nothingNewAt names, else the worktree the task names:
    // its repo, by the name of the repository's main worktree's folder,
    // and the branch of its checkout, also while a rebase detaches it,
    // or `detached` when it is detached otherwise, or nothing when git fails to tell,
    // its snapshot in the newest task, and whether the work there has changed since,
    // past any change the state file says has nothing new to review:
    // yes or no, wait while the pane first works that out,
    // or error when git fails at it or no checkout is named, by nothingNewAt or the task;
    // a repository whose checkout is gone has no row.
    // Its cells are cut, by characters, to keep its rows within COLUMNS,
    // as the rounds, findings and categories tables keep theirs,
    // and within a narrower pane as far as a repo of 4 characters and a branch of 6 allow:
    // the branch to the room left, and the repo too when the branch is down to 6 characters,
    // though the terminal may draw them in more columns or fewer, per COLUMNS.
    // The room for the repo and the branch,
    // left by the gaps and the `snapshot` and `behind` columns
    const room = Math.min(COLUMNS, e.props.bodyColumns) - (2 + 2 + 8 + 2 + 6)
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
        ['REPO', 'branch', 'snapshot', 'behind'],
        ...snapshots.map(one => [
          cut(one.repo ?? '', repoWidth),
          cut(one.branch ?? '', branchWidth),
          one.commit.slice(0, 8),
          one.hasNewChanges === true ? 'yes' : one.hasNewChanges === false ? 'no' : one.isChecking ? 'wait' : 'error',
        ]),
      ],
      [{ width: 4 }, { width: 6 }, { width: 8 }, { width: 6 }],
    )
    // A round's row is bold while busy or on its task,
    // yellow when nudging, red when failed, and gray otherwise.
    const styleOf = (one: Reviewer | undefined) => {
      const isWorking = one?.status === 'busy' || one?.task !== undefined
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
      const isBehind = one?.hasNewChanges === true
      const hasFailed = one !== undefined && !isBehind && one.hasNewChanges === undefined && one.isChecking !== true
      return {
        bold: isBehind || hasFailed,
        dimColor: !isBehind && !hasFailed,
        color: hasFailed ? 'error' : undefined,
      } as const
    }
    const hasRows = reviewers.length > 0
    // At least one agent's row, besides the header and the totals
    const hasAgents = agentLines.length > 2
    // A total row only under two rows or more that it sums, as under one it repeats that row:
    // the agents' rows, and in the rounds table the reviewers' with round tokens or new findings,
    // as DEV's sums nothing there, nor a reviewer's with no round yet
    const hasAgentTotal = agentLines.length > 3
    const hasRoundTotal =
      reviewers.filter(one => one.roundTokens !== undefined || one.lastSeverities !== undefined).length > 1

    // The tables have no titles, to save rows: each one's first header, in capitals, names it.
    const isTitled = !(await hasTabs($))
    return (
      <Box flexDirection="column">
        {isTitled && <Text bold>AUTOREVIEW COCKPIT{isPaused ? ' (PAUSED)' : ''}</Text>}
        <Text> </Text>
        {hasUsage && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{usageLines[0]}</Text>
            <Text dimColor>{ruleOf(usageLines)}</Text>
            {usageLines.slice(1).map((line, i) => (
              <Text bold={reachedRows[i]} dimColor={!reachedRows[i]} color={reachedRows[i] ? 'warning' : undefined}>
                {line}
              </Text>
            ))}
          </Box>
        )}
        {hasUsage && <Text> </Text>}
        {!hasAgents && <Text dimColor>no agents</Text>}
        {hasAgents && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{agentLines[0]}</Text>
            <Text dimColor>{ruleOf(agentLines)}</Text>
            {agentLines.slice(1, -1).map(line => (
              <Text dimColor>{line}</Text>
            ))}
            {hasAgentTotal && <Text>{totaled(agentLines.at(-1))}</Text>}
          </Box>
        )}
        {hasAgents && hasUnknownPrice && (
          <Text color="warning">This session priced a model of no known price at another model's rates.</Text>
        )}
        {hasAgents && hasNoCost && <Text color="warning">Claude Code does not give this session's costs.</Text>}
        {hasRows && <Text> </Text>}
        {hasRows && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{roundLines[0]}</Text>
            <Text dimColor>{ruleOf(roundLines)}</Text>
            {roundLines.slice(1, -1).map((line, i) => {
              // DEV's row is bold while it fixes, as a reviewer's is while on its task.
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
            {hasRoundTotal && <Text>{totaled(roundLines.at(-1))}</Text>}
          </Box>
        )}
        {snapshots.length > 0 && <Text> </Text>}
        {snapshots.length > 0 && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{snapshotLines[0]}</Text>
            <Text dimColor>{ruleOf(snapshotLines)}</Text>
            {snapshotLines.slice(1).map((line, i) => {
              const style = snapshotStyleOf(snapshots[i])
              return (
                <Text bold={style.bold} dimColor={style.dimColor} color={style.color}>
                  {line}
                </Text>
              )
            })}
          </Box>
        )}
        {reviewFile !== undefined && <Text> </Text>}
        {reviewFile !== undefined && (
          // Its labels as the tables' headers draw, and its paths dim, as the tables' rows
          <Box flexDirection="column" overflowX="scroll">
            <Text>
              DIR   <Text dimColor>{reviewFile.dir}</Text>
            </Text>
            <Text>
              FILE  <Text dimColor>{reviewFile.file}</Text>
            </Text>
          </Box>
        )}
        {error !== undefined && <Text> </Text>}
        {error !== undefined && (
          <Text color="error">
            Error: {error.text} since {shortDateTime(error.since, now)}
          </Text>
        )}
      </Box>
    )
  })

  // The findings pane: the review file's findings by status and severity, then by category
  on('ui.render', { component: 'Pane', requestId: FINDINGS_PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    // A table's total row, its separators drawn as its rows draw them, with no leader,
    // as its blank is only its label column's padding, with no empty cell to lead across
    const totaled = (line: string | undefined) => {
      const [label, leader, rest] = totalRowOf(line)
      return linedOf(label + ' '.repeat(leader.length) + rest)
    }
    const now = await $.clock.now()
    const { statuses, severities, categories, uncounted, isHumanReview, error } = await read($, board)
    // The review file's findings by status: a row per letter that its findings carry,
    // then per outside label, as the agents table has a row per reviewer,
    // and a column per status, in the order of the file's status lines,
    // but for posted, which shows only for a review of an MR or once a finding is Posted,
    // then a column per severity, worst first, each with 0 where it has no findings,
    // so that the table keeps its columns and its width,
    // and under all the row's findings that it counts under a status,
    // with the totals under them when there are two rows or more,
    // and a dotted line after the letters, the statuses' columns and the severities',
    // and under the tables, each lack that leaves findings out of a count, with the first three.
    // Both tables fill COLUMNS, as the rounds table does,
    // or narrow toward a narrower pane as far as gaps of one space allow,
    // past which they scroll sideways, or are cut at the pane's edge, per COLUMNS,
    // so that they line up with the rounds table at COLUMNS in a pane as wide,
    // and at the pane's edge in a narrower one that cuts them.
    const width = Math.min(COLUMNS, e.props.bodyColumns)
    const statusCounts = statuses ?? {}
    const letters = [...new Set(Object.values(statusCounts).flatMap(counts => Object.keys(counts)))].sort(
      (a, b) => Number(a.length > 1) - Number(b.length > 1) || a.localeCompare(b),
    )
    // The posted column only for a review of a colleague's MR, or once a finding is Posted,
    // as no other review posts findings
    const statusNames = Object.keys(STATUSES).filter(
      name =>
        name !== 'posted' || isHumanReview === true || Object.values(statusCounts.posted ?? {}).some(count => count > 0),
    )
    const countOf = (letter: string, name: string) => statusCounts[name]?.[letter] ?? 0
    const allOf = (letter: string) => statusNames.reduce((sum, name) => sum + countOf(letter, name), 0)
    const totalOf = (name: string) => letters.reduce((sum, letter) => sum + countOf(letter, name), 0)
    const severityCounts = severities ?? {}
    const severityNames = Object.keys(SEVERITIES)
    const severityOf = (letter: string, name: string) => severityCounts[name]?.[letter] ?? 0
    const severityTotalOf = (name: string) => letters.reduce((sum, letter) => sum + severityOf(letter, name), 0)
    // A letter or a label such as XIG, under FINDINGS, and counts to 9999
    const findingLines = linesOf(
      [
        [
          'FINDINGS',
          '┊',
          ...statusNames.map(name => STATUSES[name] ?? name), '┊',
          ...severityNames.map(name => SEVERITIES[name] ?? name), '┊',
          'all',
        ],
        ...letters.map(letter => [
          letter,
          '┊',
          ...statusNames.map(name => String(countOf(letter, name))), '┊',
          ...severityNames.map(name => String(severityOf(letter, name))), '┊',
          String(allOf(letter)),
        ]),
        [
          '',
          '┊',
          ...statusNames.map(name => String(totalOf(name))), '┊',
          ...severityNames.map(name => String(severityTotalOf(name))), '┊',
          String(letters.reduce((sum, letter) => sum + allOf(letter), 0)),
        ],
      ],
      [
        { width: 8 },
        { isLine: true, width: 1 },
        ...statusNames.map(() => ({ isNumber: true, width: 4 })),
        { isLine: true, width: 1 },
        ...severityNames.map(() => ({ isNumber: true, width: 4 })),
        { isLine: true, width: 1 },
        { isNumber: true, width: 4 },
      ],
      width,
    )
    // The review file's findings by category, a row per letter or label as in the findings table,
    // and a column per category, in the order of the format-findings skill's list,
    // with 0 where it has no findings, and the totals under them when there are two rows or more
    const categoryCounts = categories ?? {}
    const categoryNames = Object.keys(CATEGORIES)
    const categoryOf = (letter: string, name: string) => categoryCounts[name]?.[letter] ?? 0
    const categoryLines = linesOf(
      [
        ['CATEGORY', ...categoryNames.map(name => CATEGORIES[name] ?? name)],
        ...letters.map(letter => [letter, ...categoryNames.map(name => String(categoryOf(letter, name)))]),
        [
          '',
          ...categoryNames.map(name => String(letters.reduce((sum, letter) => sum + categoryOf(letter, name), 0))),
        ],
      ],
      [{ width: 8 }, ...categoryNames.map(() => ({ isNumber: true, width: 4 }))],
      width,
    )
    // A line of the findings table, its dotted lines dimmed, as its rule is
    const linedOf = (line: string | undefined) =>
      (line ?? '').split('┊').flatMap((part, i) => (i === 0 ? [part] : [<Text dimColor>┊</Text>, part]))
    const hasFindings = letters.length > 0
    // A total row only under two letters or labels or more, as under one it repeats that row
    const hasTotal = letters.length > 1
    const isTitled = !(await hasTabs($))
    return (
      <Box flexDirection="column">
        {isTitled && <Text bold>AUTOREVIEW FINDINGS</Text>}
        <Text> </Text>
        {statuses === undefined && <Text dimColor>no review file read</Text>}
        {statuses !== undefined && !hasFindings && (uncounted ?? []).length === 0 && (
          <Text dimColor>no findings yet</Text>
        )}
        {hasFindings && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{linedOf(findingLines[0])}</Text>
            <Text dimColor>{ruleOf(findingLines)}</Text>
            {findingLines.slice(1, -1).map(line => (
              <Text dimColor>{linedOf(line)}</Text>
            ))}
            {hasTotal && <Text>{totaled(findingLines.at(-1))}</Text>}
          </Box>
        )}
        {hasFindings && <Text> </Text>}
        {hasFindings && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{categoryLines[0]}</Text>
            <Text dimColor>{ruleOf(categoryLines)}</Text>
            {categoryLines.slice(1, -1).map(line => (
              <Text dimColor>{line}</Text>
            ))}
            {hasTotal && <Text>{totaled(categoryLines.at(-1))}</Text>}
          </Box>
        )}
        {hasFindings && (uncounted ?? []).length > 0 && <Text> </Text>}
        {(uncounted ?? []).length > 0 && <Text color="warning">Left out of a count: {uncounted?.join('; ')}</Text>}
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
