import { atom, read, update } from 'claude-code'
import type { AgentInfo, Child, EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Board, CodexUsage, Context, Developer, Reviewer, Snapshot, Tokens, Usage } from '../types'

const PANE = 'autoreview'
const TITLE = 'A-rev Cockpit'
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
const FINDINGS_TITLE = 'A-rev Findings'

// Change a tag when its value's fields change:
// it declines what an earlier version stored, which outlives a reload.
const board = atom({ plugin: 'autoreview', key: 'board' } as const, { reviewers: [], snapshots: [] } as Board, {
  shape: 'board-64',
})
const closed = atom({ plugin: 'autoreview', key: 'closed' } as const, false, { shape: 'closed-1' })
const findingsClosed = atom({ plugin: 'autoreview', key: 'findingsClosed' } as const, false, {
  shape: 'findings-closed-1',
})
const usage = atom({ plugin: 'autoreview', key: 'usage' } as const, { at: 0, windows: [] } as Usage, {
  shape: 'usage-5',
})
const codexUsage = atom({ plugin: 'autoreview', key: 'codexUsage' } as const, null as CodexUsage | null, {
  shape: 'codex-usage-2',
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
const questionsRead = atom(
  { plugin: 'autoreview', key: 'questionsRead' } as const,
  null as { path: string; ids: string[] } | null,
  { shape: 'questions-read-1' },
)
const rendererRefusedIn = atom({ plugin: 'autoreview', key: 'rendererRefusedIn' } as const, null as string | null, {
  shape: 'renderer-refused-in-1',
})

// The names the pane gives each usage window and the plan it is of, in the pane's order
const WINDOWS: Record<string, [window: string, plan: string]> = {
  five_hour:   ['5h',    'Claude'],
  seven_day:   ['week',  'Claude'],
  spend_limit: ['spend', 'Claude'],
  codex:       ['week',  'Codex'],
}

// A commit as git prints it, from an abbreviation to a full SHA-256 ID
const COMMIT = '[0-9a-f]{7,64}'
const SNAPSHOT = new RegExp(`^${COMMIT}$`)
// The snapshots of a task, one per repository, as the autoreview skill lists them
const COMMITS = `${COMMIT}(?:, ${COMMIT})*`
// The opening of a task the autoreview skill hands a reviewer, with its snapshots
const opening = (commits: string) => `Snapshots? ${commits}: run /`
// A pause or a drop of the task whose snapshots it names, one or several,
// by its opening line, as the autoreview skill sends one,
// a drop read as a pause, per the skill
const PAUSE = new RegExp(`^(?:Pause|Drop) the task at snapshots? (${COMMITS})\\.`)
// A nudge by its opening line, as the autoreview skill sends one
const NUDGE = /^(?:Go on|Stop your background runs)\./
// A task the fixing session sent, by its opening,
// which starts a message or a line of a launch's prompt: the snapshots and the skill it runs
const SENT = new RegExp(`^${opening(`(${COMMITS})`)}(code-review|check-fixes)`)
// The line of a launch's prompt that opens its first task, after the rules
const FIRST_TASK = new RegExp(`^${opening(COMMITS)}`, 'm')
// The line of a launch's prompt that gives an adopted reviewer the live context of an agent,
// by that agent's ID, bare or in backticks, per the autoreview skill
const TRANSPLANT = /previous live context, from agent (`?)([\w-]+)\1/
// A line of a task below its opening that names a repository's path and its snapshot,
// maybe as a list item, the last `: ` before the snapshot ending the path
const PATH = new RegExp(`^(?:- )?(/[^\\n]*): (${COMMIT})$`, 'gm')
// The opening of a report that catches a reviewer up on what it missed while it alone was paused,
// by its line right below the one on the findings, or on the review file when it has none,
// per the autoreview skill, with only `\n` ending a line, as a path may hold any other character
const CATCH_UP = new RegExp(
  '^[^\\n]+\\n(?:(?:- )?/[^\\n]+\\n)*The review file is [^\\n]+\\n' +
  '(?:The findings this report names and the open, question, disputed and posted ones are in /[^\\n]+, whole\\.[ \\t\\r]*\\n)?' +
  'You were paused while the other reviewers went on\\.[ \\t\\r]*(?:\\n|$)',
)
// A task's line that names the review file, per the autoreview skill
const REVIEW_LINE = /^The review file is (`?)(\/.+?)\1\.\s*$/m
// A usage limit's pause notice, which the limit loop sends,
// by its window's name, its usage and its limit, and the window's end, if a reading gives it
const pauseNotice = (name: string, percent: number, limit: number, end?: string) =>
  `The plan's ${name} usage is at ${percent}%, at the review's ${name} limit of ${limit}%` +
  `${end === undefined ? '' : ` until ${end}`}: pause the review, per the autoreview skill.`
// The same for the plan that Codex runs on, whose limit pauses the Codex reviewers alone
const codexPauseNotice = (percent: number, limit: number, names: string, end: string) =>
  `The weekly usage of Codex's plan is at ${percent}%, ` +
  `at the review's Codex limit of ${limit}% until ${end}: pause ${names}, per the autoreview skill.`
// The notice that lifts that pause, once the usage is under the limit, or with no limit
const codexResumeNotice = (percent: number, limit: number | undefined, names: string) =>
  (limit === undefined
    ? "The review's Codex limit is off"
    : `The weekly usage of Codex's plan is at ${percent}%, under the review's Codex limit of ${limit}%`) +
  `: have ${names} go on, per the autoreview skill.`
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
// or with an outside finding's label, as `### XIG1.`, or no letter, as `## 3.`,
// per the review-file skill
const RESULT_HEADING = /^#{2,3} (([A-Z]*)(\d+))[.:] ([^\n]*)/gm
// A reviewer's name, `rw-<letter>`, per the autoreview skill,
// which its Agent call gives as its description
const NAME = /^rw-[a-z]$/

// A finding of the review file: its letter or label and number, as XIG for XIG1,
// and its heading's text, after the space that follows the period, per the review-file skill,
// at the text's start or after a `\n`,
// as the findings and set-fields scripts split lines there alone
const FINDING = /(?<![^\n])### (([A-Z]+)\d+)\. ([^\n]*)/g
// The same with or without a letter, up to that space
const NUMBERED = /(?<![^\n])### ([A-Z]*\d+)\. /g
// A finding's severity, in its `- Severity:` field, as `- Severity: major`,
// per the review-file skill,
// or before a judgment call or plausible mark, as an older review file gives it,
// as `- Severity: minor, judgment call` or `- Severity: major, plausible`,
// on a line of its own, which only a `\n` ends or begins, as for FINDING,
// with any spaces, tabs and `\r`, or none, at its value's ends, as for statusOf
const SEVERITY_FIELD = /(?<![^\n])- Severity:[ \t\r]*(critical|major|minor)(?:,[^\n]*)?[ \t\r]*(?![^\n])/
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
// per the review-file skill, on a line of its own, as for SEVERITY_FIELD
const CATEGORY_FIELD = /(?<![^\n])- Category:[ \t\r]*([a-z-]+)[ \t\r]*(?![^\n])/
// A finding's category, first at the end of its heading, as `(correctness, major)`,
// as the format-findings skill gives it in a reply, and as older review files did
const CATEGORY = /\(([a-z-]+)(?:, [^()]*)?\)\s*$/
// A finding's category and severity, from its fields, as fieldsOf gives them,
// else from its heading's end
function ratingOf(heading: string, fields: string): { category?: string; severity?: string } {
  return {
    category: CATEGORY_FIELD.exec(fields)?.[1] ?? CATEGORY.exec(heading)?.[1],
    severity: SEVERITY_FIELD.exec(fields)?.[1] ?? SEVERITY.exec(heading)?.[1],
  }
}
// The heading of a comment to paste on an MR, per the review-human skill, after its number:
// its `path:line` anchor alone, whose path may have spaces,
// though a summary that ends in an anchor reads as one too
const ANCHOR = /^[^`]+:\d+$|^`[^`]+:\d+`$/
// A finding's field, by its label, per the review-file and format-findings skills,
// as set-fields has them
const FIELD = new RegExp(
  '^- (Status|Category|Severity|Judgment call|Confidence|Round|' +
  'Path|Declined|Disputed|Accepted|Progress|Details|Failure|Fix):',
)
// The first lines of a finding's fields, as set-fields finds them in its block,
// given as unfenced returns it: the run of them right under its heading,
// after any lines of spaces, tabs and `\r` alone, each with the lines indented under it,
// up to the first other line or an empty one,
// so that no field that its Details quote, nor a line of a comment for an MR, counts as its own.
// From its Path, Details or Failure field on, a field goes on below an empty line
// with the lines indented there, as a table in it, and another empty line may follow those.
export function fieldsOf(block: string): string {
  const own: string[] = []
  let isBelowEmpty = false
  let isOrdinary = false
  let hasGoneOn = false
  for (const line of block.split('\n').slice(1)) {
    if (/^[ \t\r]*$/.test(line)) {
      isBelowEmpty = own.length > 0
      continue
    }
    if (/^[ \t]/.test(line)) {
      if (own.length === 0 || (isBelowEmpty && !isOrdinary)) break
      hasGoneOn ||= isBelowEmpty
    } else {
      const label = FIELD.exec(line)?.[1]
      if (label === undefined || (isBelowEmpty && !hasGoneOn)) break
      own.push(line)
      isOrdinary ||= ['Path', 'Details', 'Failure'].includes(label)
      hasGoneOn = false
    }
    isBelowEmpty = false
  }
  return own.join('\n')
}
// The first lines of the fields, per fieldsOf, of the finding at the i-th of the headings given,
// which the next one ends, in a text as unfenced returns it
const fieldsAt = (plain: string, headings: RegExpMatchArray[], i: number): string =>
  fieldsOf(plain.slice(headings[i]?.index, headings[i + 1]?.index ?? plain.length))
// A finding's status, lowercase, in the `- Status:` field of its fields, as fieldsOf gives them,
// on a line of its own, as for SEVERITY_FIELD:
// all that follows the colon, with the spaces, tabs and `\r` at its ends taken off,
// as set-fields reads it
export function statusOf(fields: string): string | undefined {
  const status = /(?<![^\n])- Status:([^\n]*)/.exec(fields)?.[1]
  return status?.replace(/^[ \t\r]+|[ \t\r]+$/g, '').toLowerCase()
}
// A text as JSON quotes it, in ASCII alone, so that what doesn't show in it does,
// as set-fields' `json.dumps` gives it
const quoted = (text: string) =>
  JSON.stringify(text).replace(/[^ -~]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
// A text with each line of its fenced code, fences included, replaced by a dot,
// indented for an indented fence, as in a finding's field, so that it reads as part of that field,
// and keeping its line breaks, so that a heading quoted in a fence starts no finding.
// As in CommonMark, a fence of backticks opens only at a line with no backtick after its mark,
// unlike a line that starts with inline code, and a fence ends only at a line of its own character,
// at least as long, with nothing else on it, so that a fence quoted in a longer one ends nothing,
// or, for an indented fence, where the list item that holds it ends,
// at a line indented less, so that a fence left open there hides no later finding,
// though a closing line closes it at any indent, as its writer means.
// A fence at a line's start that never closes is replaced nowhere,
// so that the findings after it still count.
function unfenced(text: string): string {
  const lines = text.split('\n')
  const dots = new Map<number, string>()
  let opened: { at: number; mark: string; indent: number } | undefined
  // Take spaces, tabs and a CRLF file's `\r` alone for blanks, as the scripts do
  const isBlank = (part: string) => /^[ \t\r]*$/.test(part)
  for (const [i, line] of lines.entries()) {
    // Take spaces and tabs alone for an indent, and a CRLF file's `\r` for part of what follows
    // the mark, as the scripts do
    const indent = line.length - line.replace(/^[ \t]*/, '').length
    const [, mark = '', after = ''] = /^[ \t]*(`{3,}|~{3,})([^\n]*)$/.exec(line) ?? []
    const closes =
      opened !== undefined && mark[0] === opened.mark[0] && mark.length >= opened.mark.length && isBlank(after)
    if (opened !== undefined && !closes && opened.indent > 0 && !isBlank(line) && indent < opened.indent) {
      for (let k = opened.at; k < i; k++) dots.set(k, ' .')
      opened = undefined
    }
    if (mark === '') continue
    if (opened === undefined) {
      if (!(mark[0] === '`' && after.includes('`'))) opened = { at: i, mark, indent }
    } else if (closes) {
      for (let k = opened.at; k <= i; k++) dots.set(k, opened.indent > 0 ? ' .' : '.')
      opened = undefined
    }
  }
  return lines.map((line, i) => dots.get(i) ?? line).join('\n')
}
// The categories in the order of the format-findings skill's list,
// by the names the categories table gives their columns, words of 4 to 9 characters,
// so that the table keeps its gaps of two spaces at COLUMNS,
// as all nine in full take 103 columns even at gaps of one space
const CATEGORIES: Record<string, string> = {
  correctness: 'correct', security: 'secure', robustness: 'robust', efficiency: 'efficient',
  simplification: 'simple', consistency: 'consist', style: 'style', 'test-coverage': 'tests', docs: 'docs',
}
// The statuses in the order of the review file's status lines, per the review-file skill,
// by the names the findings table gives their columns, of 4 to 6 characters,
// so that the table keeps its gaps of two spaces at COLUMNS but for posted,
// as all seven in full take 88 columns even at gaps of one space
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
// its whitespace runs made single spaces, so that the sentence wrapped over lines reads whole,
// given the file's text as is and as unfenced returns it
function headerOf(text: string, plain: string): string {
  const first = plain.split('\n').findIndex(line => /^### [A-Z]*\d+\. /.test(line))
  return (first < 0 ? text : text.split('\n').slice(0, first).join('\n')).replace(/\s+/g, ' ')
}

// A path to a review file or its settings file, `<review>.review` or `<review>.settings.json`,
// as a write, a message, a launch or a command names it: the review's path without the extension
const REVIEW_PATH = /(\/[^\s'"`]*\/\.claude\/reviews\/[^\s'"`/]+?)\.(?:review|settings\.json)(?![\w-]|\.\w)/g
// The same with spaces in its folders, where something else tells where it starts:
// a quote or a backtick, the start of a line, as of a call's own path,
// or the word before it in a task's line that names the review file, per REVIEW_LINE
const SPACED_REVIEW_PATH =
  /(?:^|["'`]| is )(\/[^"'`\n]*\/\.claude\/reviews\/[^\s'"`/]+?)\.(?:review|settings\.json)(?=["'`]|\.?$)/gm

// A row with a running time redraws every tick.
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
// The most bytes of a file that one read gives, past which the engine refuses it,
// and the bytes of each range a larger file is read by, fewer than READ_MAX,
// as a range's text, which gives U+FFFD where it cuts a character,
// can take more bytes than the range
const READ_MAX = 4 * 1024 * 1024
const RANGE_BYTES = 1024 * 1024
// How many times textOf reads a file, whole or by ranges, before it gives up
const READ_TRIES = 3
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
// what it leaves out of a count, the severity it gives each finding by ID,
// what names its level-3 headings that name no finding, if any,
// the key of all that this session is told of, by every ID and heading, if any,
// and whether it is a review of a colleague's MR, by HUMAN_REVIEW in its header
type Counts = {
  statuses: Record<string, Record<string, number>>
  severities: Record<string, Record<string, number>>
  categories: Record<string, Record<string, number>>
  uncounted: string[]
  ratedAs: Record<string, string>
  unnamed?: string
  lacksKey?: string
  isHumanReview?: true
}

// The lack of a finding with no letter in its ID, which the review-file skill allows,
// though no count holds it
const NO_LETTER = 'no letter in the ID'

// Return a review file's counts of its findings, what it leaves out of a count,
// and the severity of the list it gives each finding by ID, whatever the finding's status
export function countsOf(text: string): Counts {
  const statuses: Record<string, Record<string, number>> = {}
  const severities: Record<string, Record<string, number>> = {}
  const categories: Record<string, Record<string, number>> = {}
  const ratedAs: Record<string, string> = {}
  // The findings of each lack, as "no `- Status:` field under the heading", by ID,
  // in the order the file first gives each,
  // after the headings in a code fence and the findings with no letter in their IDs,
  // and apart from them the level-3 headings that name no finding, by their text
  const lacking = new Map<string, Set<string>>()
  const headings = new Set<string>()
  // Name an ID once for a lack, though several headings of it have the lack
  const nameLack = (lack: string, id: string) => {
    lacking.set(lack, (lacking.get(lack) ?? new Set()).add(id))
  }
  // A finding counts under its status, its severity and its category alone,
  // as the review-file skill has the fixing session give every finding them.
  // One with any of them missing from its place,
  // as statusOf's, SEVERITY_FIELD's and CATEGORY_FIELD's comments give it,
  // or the parentheses at its heading's end, as an older review file has them,
  // or outside the skills' lists,
  // has its lack named, as below,
  // and counts nowhere for want of a status, else in no column of what it lacks,
  // so that the counts stay those of what the file says, with nothing counted as unknown.
  // A finding written as a comment to paste on an MR, per the review-human skill,
  // is headed by its number and its `path:line` anchor alone, whatever its status,
  // and lacks no severity or category, as it carries none,
  // even in a file whose header no longer says that it holds such comments,
  // and a posted finding is such a comment whatever its heading, as no other gets posted.
  // A heading quoted in fenced code starts no finding,
  // but is named as a lack, so that one a fence left open swallows shows,
  // as an MR comment's `suggestion` block at a line's start can.
  const plain = unfenced(text)
  const isHumanReview = headerOf(text, plain).includes(HUMAN_REVIEW)
  const findings = [...plain.matchAll(FINDING)]
  // A quote of a counted finding's heading leaves out nothing
  const known = new Set(findings.map(one => one[1]))
  for (const [, id = ''] of text.matchAll(FINDING)) {
    if (!known.has(id)) nameLack('the heading in a code fence', id)
  }
  // A level-3 heading outside fenced code that names no finding, as set-fields reads one,
  // such as `### A2.No space` or `### Notes`, starts no finding, as for the scripts,
  // but is named once by its text, apart from the lacks,
  // so that the pane shows why set-fields refuses every edit of the file.
  // One with no ID leaves no finding out of a count,
  // while one whose ID is written wrong leaves its own out, which its text shows.
  // One that names a finding with no letter in its ID, as `### 12. Numbered`,
  // is a finding for set-fields alone, which no count holds, so it is named as a lack by its ID,
  // with its status's lack, as set-fields refuses every edit of the file while it has one.
  const statusLackOf = (name: string | undefined) =>
    name === undefined
      ? 'no `- Status:` field under the heading'
      : name === ''
        ? 'an empty `- Status:` field'
        : !Object.hasOwn(STATUSES, name)
          ? `the status ${quoted(name)}`
          : ''
  const level3 = [...plain.matchAll(/(?<![^\n])### [^\n]*/g)]
  for (const [i, match] of level3.entries()) {
    const [line = ''] = match
    const [, id, letter] = /^### (([A-Z]*)\d+)\. /.exec(line) ?? []
    const heading = `\`${line.replace(/\r$/, '')}\``
    if (id === undefined) headings.add(heading)
    else if (letter === '') {
      const status = statusLackOf(statusOf(fieldsAt(plain, level3, i)))
      for (const lack of [NO_LETTER, status].filter(Boolean)) nameLack(lack, id)
    }
  }
  for (const [i, [, id = '', letter = '', heading = '']] of findings.entries()) {
    const fields = fieldsAt(plain, findings, i)
    const name = statusOf(fields)
    const { severity, category } = ratingOf(heading, fields)
    // A summary may end in an anchor too, while a comment has no category or severity to lack
    const isRated = /(?<![^\n])- (?:Category|Severity):/.test(fields)
    const isComment = name === 'posted' || (ANCHOR.test(heading.trim()) && !isRated)
    const lacks = [
      statusLackOf(name),
      severity === undefined && !isComment ? 'no `- Severity:` field of the list' : '',
      (category === undefined || !Object.hasOwn(CATEGORIES, category)) && !isComment
        ? 'no `- Category:` field of the list'
        : '',
    ].filter(Boolean)
    for (const lack of lacks) nameLack(lack, id)
    if (severity !== undefined) ratedAs[id] = severity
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
  // as "A1, A2, A3 and 642 more have no `- Status:` field under the heading",
  // and the headings that name no finding the same way,
  // so that their length does not grow with the file
  const namesOf = (ids: string[]) =>
    ids.length > 3 ? `${ids.slice(0, 3).join(', ')} and ${ids.length - 3} more` : ids.join(', ')
  const verb = headings.size > 1 ? 'name' : 'names'
  // Sorted, so that findings in another order make no other set
  const told = [
    ...[...lacking].flatMap(([lack, ids]) => (lack === NO_LETTER ? [] : [`${[...ids].sort().join(', ')}: ${lack}`])),
    ...headings,
  ].sort()
  return {
    statuses,
    severities,
    categories,
    uncounted: [...lacking].map(([lack, ids]) => `${namesOf([...ids])} ${ids.size > 1 ? 'have' : 'has'} ${lack}`),
    ratedAs,
    ...(told.length > 0 && { lacksKey: told.join('; ') }),
    ...(headings.size > 0 && {
      unnamed: `${namesOf([...headings])} ${verb} no finding, so set-fields edits nothing in the review file`,
    }),
    ...(isHumanReview && { isHumanReview }),
  }
}

// The message that tells this session what the review file leaves out of its counts,
// and of its level-3 headings those that name no finding, as the findings pane names them
export function lacksNotice(uncounted: string[], unnamed?: string): string {
  const left = `The review file leaves findings out of the Autoreview Findings pane's counts: ${uncounted.join('; ')}. `
  return (
    (uncounted.length > 0 ? left : '') +
    (unnamed === undefined ? '' : `${unnamed}. `) +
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
// and the path of each snapshot's worktree that it names,
// by the snapshot's place, as `@0`, since two checkouts may share a commit,
// or in older stats by its commit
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
// A task sent and not ended: its snapshots, its kind, when it came,
// the totals of the reviewer it is for from which its round's spending counts on,
// which a task out has once its clock started;
// once it ran, when it began to, and how long it ran and what it spent itself:
// before its pause or drop, which went while it was under way,
// and on to its late result, which shows that the reviewer was on it till then;
// while it is paused, when its pause or drop went;
// once it went on with paused tasks, those tasks, each keeping its own record,
// with those that each of them went on with, whose runs count in its round at its result;
// and once it is such a paused task, the new findings of its late result.
// A task out is one that is not paused.
type Task = {
  snapshots: string[]
  kind: Kind
  at: number
  start?: Total
  roundAt?: number
  msBeforePause?: number
  spentBeforePause?: Total
  pausedAt?: number
  taken?: Task[]
  lateFound?: Found
}
// A result's new findings by severity, and the IDs of those counted as unrated,
// as newFindingsOf gives them
type Found = { found: Record<string, number>; unrated: string[] }

// Return the new findings of two results together.
function bothFound(one: Found, other: Found | undefined): Found {
  const found = { ...one.found }
  for (const [severity, count] of Object.entries(other?.found ?? {})) found[severity] = (found[severity] ?? 0) + count
  return { found, unrated: [...one.unrated, ...(other?.unrated ?? [])] }
}

// Return a task with the paused tasks it went on with, whose runs count in its round.
function recordsOf(task: Task): Task[] {
  return [task, ...(task.taken ?? [])]
}

// Return how long tasks ran themselves, each before its pause and on to its late result.
function ranMsOf(tasks: Task[]): number {
  return tasks.reduce((sum, task) => sum + (task.msBeforePause ?? 0), 0)
}

// Return what tasks spent themselves, each before its pause and on to its late result,
// or nothing when none did.
function spentBeforePausesOf(tasks: Task[]): Total | undefined {
  return tasks.reduce<Total | undefined>((sum, task) => plusTotal(sum, task.spentBeforePause), undefined)
}

// Return what the round of a task out spent up to the totals given:
// what the paused tasks it went on with spent, each before its pause and on to its late result,
// and what it spent since its start, the totals from which its round's spending counts on,
// or nothing when it holds none of them.
function spentOf(task: Task, totals: Total): Total | undefined {
  return plusTotal(task.start && since(totals, task.start), spentBeforePausesOf(recordsOf(task)))
}

// Whether a task names a commit among its snapshots, either of the two maybe abbreviated
function holds(task: Task, commit: string): boolean {
  return isSameCommit(task.snapshots, commit)
}

// How many of the given commits a list of snapshots names, in any order, each maybe abbreviated.
// Each snapshot counts for one of them, as two checkouts may share a commit.
// The longest go first, as an abbreviation may fit two commits.
function heldOf(list: string[], commits: string[]): number {
  const longestFirst = (some: string[]) => [...some].sort((a, b) => b.length - a.length)
  const left = longestFirst(list)
  for (const commit of longestFirst(commits)) {
    const i = left.findIndex(each => isSameCommit([each], commit))
    if (i >= 0) left.splice(i, 1)
  }
  return list.length - left.length
}

// Whether a list of snapshots names every given commit, at least as often as it is given
function holdsAll(list: string[], commits: string[]): boolean {
  return heldOf(list, commits) === commits.length
}

// Whether two lists of snapshots name the same commits, each as often as the other does
function isSameSnapshots(one: string[], other: string[]): boolean {
  return one.length === other.length && holdsAll(one, other)
}

// Start a round of this session's at a task sent at `at`, a report when it runs /check-fixes,
// which ends the fixing of the round before.
// It counts as one report when it is one, or goes on from a paused report, whose number it takes.
function startRound(all: Stats, snapshots: string[], at: number, isReport: boolean): void {
  all.roundSnapshots = snapshots
  // A round that found nothing had nothing to fix, so its span keeps the last fixing's time.
  endFixing(all, at)
  if (isReport || all.pausedReport !== undefined) all.reports = (all.reports ?? 0) + 1
  delete all.pausedReport
  all.roundIsReport = isReport
  all.roundAt = at
}

// Start a round of this session's at a report that launches carried,
// as those of adopted reviewers, and return whether it did:
// once every reviewer given that is not paused by itself holds it,
// from the earliest of those tasks, as a report by message does,
// but none before the newest round, as one noted late from a Codex reviewer's log.
// A warm launch's, which the new reviewer alone holds, starts none,
// unless it is the only such reviewer.
function startLaunchedRound(all: Stats, reviewers: { name: string; paused?: boolean }[]): boolean {
  const newest = reviewers.filter(one => one.paused !== true).map(one => tasksOutOf(all.reviewers[one.name]).at(-1))
  const report = newest[0]
  const at = Math.min(...newest.map(task => task?.at ?? Infinity))
  if (
    report?.kind !== 'verifying' ||
    at < (all.roundAt ?? 0) ||
    isSameSnapshots(all.roundSnapshots ?? [], report.snapshots) ||
    !newest.every(task => task?.kind === 'verifying' && isSameSnapshots(task.snapshots, report.snapshots))
  ) {
    return false
  }
  startRound(all, report.snapshots, at, true)
  return true
}

// End the round's fixing, keeping its time as the last fixing's
// when the round found something other than a question for the user.
function endFixing(all: Stats, at: number): void {
  if (all.firstResultAt !== undefined) {
    if (all.lastFixMs !== undefined) all.prevFixMs = all.lastFixMs
    all.lastFixMs = fixedMsAt(all, at)
  }
  delete all.firstResultAt
  delete all.fixedMs
}

// Return how long this session has fixed in the round at a time:
// the time of its turns, but for its waits on the user within them,
// since the round's first result that gave a finding other than a question for the user,
// the fixing under way up to that time included.
function fixedMsAt(all: Stats, at: number): number {
  if (all.firstResultAt === undefined) return 0
  const from = all.turnAt === undefined ? undefined : Math.max(all.turnAt, all.firstResultAt)
  return (all.fixedMs ?? 0) + (from === undefined ? 0 : Math.max(0, at - from))
}

// Note the start of a turn of this session's at a time, from which its fixing counts,
// counting first the fixing of a turn whose end is not noted yet,
// as one this turn was queued after.
export function turnStartIn(all: Stats, at: number): void {
  if (all.turnAt !== undefined && all.firstResultAt !== undefined) all.fixedMs = fixedMsAt(all, at)
  all.turnAt = at
}

// Return what the poll does with the turn start the stats hold,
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
export function turnLateIn(all: Stats, noted: number, startedAt: number): void {
  forgetStaleTurnIn(all, noted)
  turnStartIn(all, startedAt)
}

// Note the end of a turn of this session's at a time, counting its fixing,
// from its start, else from the time given, as for a turn that started before the review was known.
// A turn not noted gives the turn noted, so that a start other than it, an earlier process's,
// is forgotten first.
export function turnEndIn(all: Stats, at: number, startedAt: number | undefined, noted?: number): void {
  all.turnEndAt = at
  if (noted !== undefined) forgetStaleTurnIn(all, noted)
  // A turn queued after it that started before its end was noted, as late as that end,
  // counted it up to that start, and runs on from it
  if (all.turnAt !== undefined && all.turnAt !== startedAt && all.turnAt >= at) return
  all.turnAt ??= startedAt
  if (all.firstResultAt !== undefined) all.fixedMs = fixedMsAt(all, at)
  delete all.turnAt
}

// Whether a reviewer the settings file names has a task out, as the DEV row counts them,
// since a stats file's entries outlive theirs,
// and a settings file it cannot read, as while it is rewritten, counts as one with a task out,
// which keeps the round's fixing going rather than ending it by mistake
function isTaskOutIn(all: Stats, settings: Settings | undefined): boolean {
  if (settings === undefined) return true
  return (settings.reviewers ?? []).some(one => tasksOutOf(all.reviewers[one.name]).length > 0)
}

// A reviewer's stats
type ReviewerStats = Stats['reviewers'][string]

// Return a reviewer's tasks out, those not paused, in the order they were sent,
// the first of which is under way
function tasksOutOf(one: ReviewerStats | undefined): Task[] {
  return one?.tasks.filter(task => task.pausedAt === undefined) ?? []
}

// Return when a reviewer last woke, as the tasks it holds tell, since only a result ends a task:
// at its last result, if it still holds a task that was out then,
// else at the first task sent to it since, or at its first task while it has no result yet,
// and nothing while it holds neither,
// as it is idle before its first task or since a result that left it no task out.
// The tasks give a wrong wake in two cases:
// a pause in the same millisecond as the result counts as one before it,
// so a pause right after the result leaves the reviewer idle
// when the paused task was the only one out,
// and a stats file whose sends dropped the records of the tasks they went on with
// can lack a task that was out at the result, so the wake comes at a later send
function wokeAtOf(one: ReviewerStats | undefined): number | undefined {
  const last = one?.lastResultAt ?? -Infinity
  const records = one?.tasks.flatMap(recordsOf) ?? []
  const sent = records.filter(task => (task.pausedAt ?? Infinity) > last).map(task => task.at)
  return sent.length > 0 ? Math.max(last, Math.min(...sent)) : undefined
}

// Return when a reviewer was last freed of the task under way,
// by its last result that counted in a round or the last pause or drop of the task under way,
// from which the clock of the task out next starts, or 0 before either
function freeSinceOf(one: ReviewerStats | undefined): number {
  return Math.max(one?.lastResultAt ?? 0, one?.lastPauseAt ?? 0)
}

// Whether a list of commits holds a commit, either of the two maybe abbreviated
function isSameCommit(commits: string[], commit: string): boolean {
  return commits.some(one => one.startsWith(commit) || commit.startsWith(one))
}

// Return a model ID of `claude-`, a family and a version the way Anthropic writes it,
// such as `Opus 5.5` for `claude-opus-5-5`, and `Opus 4` for `claude-opus-4-20250514`,
// whose last part is a date,
// OpenAI's the same way, as `Astra 6.3` for `gpt-6.3-astra`, and `GPT-6.3` for `gpt-6.3`,
// and any other ID less a leading `claude-`, with a capital first letter.
function modelName(id: string): string {
  const [, version, variant] = id.match(/^gpt-([\d.]+)(?:-(\w+))?$/) ?? []
  if (version !== undefined) {
    return variant === undefined ? `GPT-${version}` : `${variant.charAt(0).toUpperCase()}${variant.slice(1)} ${version}`
  }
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
// while it is busy, or idle with its task out, and neither the review nor it is paused,
// so that failed and paused show over a nudge
function nudgedAtOf(one: Reviewer | undefined, nudges: Record<string, number>, isPaused?: boolean) {
  const isWatched = one?.status === 'busy' || (one?.status === 'idle' && one.task !== undefined)
  if (one === undefined || !isWatched || isPaused === true || one.isPaused === true) return undefined
  return nudges[one.name]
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

// Return the Cockpit's title, which says whether the review is paused, for its tab,
// which shows while more than one pane is open, as the pane's usage rows say it too.
async function titleOf($: EngineInterface): Promise<string> {
  return (await read($, board)).isPaused === true ? `${TITLE} (paused)` : TITLE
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
  'if one does, pause the review, and switch once every reviewer has paused its task.'
// Why the plugin refuses a launch of a reviewer in another renderer
const RENDERER_REFUSAL =
  "The Autoreview panes work only in Claude Code's fullscreen renderer, " +
  'and this session runs the classic one, ' +
  'which Claude Code refuses to switch from with /tui fullscreen while a reviewer runs. ' +
  'Tell the user so and ask whether to switch first, starting no reviewer meanwhile, ' +
  'as this plugin refuses every launch of one for the rest of this turn, ' +
  'until the user answers a question of yours in it with the AskUserQuestion tool. ' +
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

// The panes in the order this plugin first found them placed,
// as tabs follow the order panes are placed in, which `$.ui.panes()` does not give,
// as it lists them in open order, placed ones first,
// kept through a reload of the plugin, which leaves the panes up
const placedOrder = atom({ plugin: 'autoreview', key: 'placedOrder' } as const, [] as string[], {
  shape: 'placed-order-1',
})
// Note the panes placed now at the end of placedOrder, in the order of the list,
// and take out those no longer placed, and return the order.
async function notePlaced(
  $: EngineInterface,
  panes: readonly { id: string; isPlaced: boolean; isShown: boolean }[],
): Promise<string[]> {
  const placed = panes.filter(pane => pane.isPlaced)
  const order = await read($, placedOrder)
  const kept = order.filter(id => placed.some(pane => pane.id === id))
  const added = placed.filter(pane => !kept.includes(pane.id))
  const noted = [...kept, ...added.map(pane => pane.id)]
  if (noted.join('\n') !== order.join('\n')) await update($, placedOrder, () => noted)
  return noted
}

// Open the Cockpit and the findings pane in the fullscreen renderer, once a drawing tells it,
// each unless it is up or the user closed it by hand,
// and retitle the Cockpit once the review pauses or resumes.
// The findings pane opens only once the Cockpit is placed, by its own open too, or closed by hand,
// and closes while both wait to be placed, as for a terminal that narrowed,
// as tabs follow the order panes are placed in, which no look can tell of two placed between looks,
// so that the Cockpit's tab comes first.
// A findings pane that stays placed while the Cockpit waits stays up, and its tab then comes first,
// and one closed while both wait opens again once the Cockpit is placed, or at the user's command.
export async function keepPanesUp($: EngineInterface, isFullscreen = fullscreen): Promise<void> {
  const up = await $.ui.panes()
  await notePlaced($, up)
  const cockpit = up.find(pane => pane.id === PANE)
  if (cockpit !== undefined) await retitleCockpit($)
  if (isFullscreen !== true) return
  let isCockpitPlaced = cockpit?.isPlaced === true
  if (cockpit === undefined && !(await read($, closed))) {
    isCockpitPlaced = (await $.ui.open({ id: PANE, title: await titleOf($), columns: COLUMNS })).isPlaced
  }
  const isCockpitSettled = isCockpitPlaced || (await read($, closed))
  if (!isCockpitSettled && up.some(pane => pane.id === FINDINGS_PANE && !pane.isPlaced)) {
    await $.ui.close({ id: FINDINGS_PANE })
  } else if (isCockpitSettled && !(await read($, findingsClosed)) && !up.some(pane => pane.id === FINDINGS_PANE)) {
    await $.ui.open({ id: FINDINGS_PANE, title: FINDINGS_TITLE, columns: COLUMNS })
  }
}

// Put the Cockpit's tab before the findings pane's, once the Cockpit has opened,
// by closing the findings pane and opening it again,
// as a pane that is open already only takes a new title from an open,
// when it was placed first, by the order the polls and the command found them placed in,
// the panes as they were before the command opened any included.
// Only the user's commands call it, as a pane they open is placed at any width,
// where one this plugin opens by itself waits for a wide enough terminal.
// A close of this plugin's own leaves the user's choice to have the pane closed as it is.
async function putCockpitFirst(
  $: EngineInterface,
  before: readonly { id: string; isPlaced: boolean; isShown: boolean }[],
): Promise<void> {
  await notePlaced($, before)
  const order = await notePlaced($, await $.ui.panes())
  const cockpit = order.indexOf(PANE)
  const findings = order.indexOf(FINDINGS_PANE)
  if (cockpit < 0 || findings < 0 || findings > cockpit) return
  await $.ui.close({ id: FINDINGS_PANE })
  await $.ui.open({ id: FINDINGS_PANE, title: FINDINGS_TITLE, columns: COLUMNS })
  await update($, placedOrder, () => [...order.filter(id => id !== FINDINGS_PANE), FINDINGS_PANE])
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
        return [{ kind, percentUsed, ...resetOf(resetsAt) }]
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

// How often the usage of the plan that Codex runs on is read,
// and how long Codex has to tell it, before the read counts as failed
const CODEX_USAGE_MS = 300000
const CODEX_READ_MS = 20000
// The length of a weekly window, as Codex gives it, in minutes
const WEEK_MINUTES = 10080
const HOUR_MS = 3600000
// What asks Codex's app server for that usage, which spends none of it
const CODEX_CALLS = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'autoreview', version: '1' } } },
  { method: 'initialized' },
  { id: 2, method: 'account/rateLimits/read' },
]
let codexUsageDueAt = 0

// Read the weekly usage of the plan that Codex runs on, that of Codex's default limit,
// as OpenAI may give a model a limit of its own beside it.
// A failed read leaves the last reading be, as does one whose week has no reset a date can hold,
// by which the limit tells a week from the next, while one with no week clears it.
async function readCodexUsage($: EngineInterface, now: number): Promise<void> {
  if (now < codexUsageDueAt) return
  codexUsageDueAt = now + CODEX_USAGE_MS
  const server = $.process.open({ argv: ['codex', 'app-server'] })
  try {
    const asked = server.then(({ token }) => codexAnswer($, token))
    const answer = await within($, asked.catch(String), CODEX_READ_MS)
    if (answer === undefined) throw new Error('its app server did not answer')
    // Why it gave no usage, for the debug log
    if (typeof answer === 'string') throw answer
    const windows = [answer.primary, answer.secondary].filter(isRecord)
    const week = windows.find(one => one.windowDurationMins === WEEK_MINUTES)
    const { usedPercent: percentUsed, resetsAt: end } = week ?? {}
    const resetsAt = typeof end === 'number' ? new Date(end * 1000).getTime() : NaN
    const isRead = typeof percentUsed === 'number' && !Number.isNaN(resetsAt)
    if (week !== undefined && !isRead) throw new Error(JSON.stringify(week))
    await update($, codexUsage, () => (isRead ? { percentUsed, resetsAt } : null))
  } catch (error) {
    $.ui.log(`autoreview: reading Codex's usage failed: ${String(error)}`, { to: 'debug' })
  } finally {
    // Close the server, also one that starts only after its time was up.
    // The close rejects once the server has ended by itself.
    void server.then(({ token }) => $.process.close({ token })).catch(() => {})
  }
}

// Ask Codex's app server for the rate limits, and return those it answers with.
async function codexAnswer($: EngineInterface, token: Child): Promise<Record<string, unknown>> {
  // The input stays open until the answer, as the server ends with it
  await $.process.send({ token, text: CODEX_CALLS.map(call => `${JSON.stringify(call)}\n`).join('') })
  let rest = ''
  for (;;) {
    const piece = await $.process.read({ token })
    if ('exit' in piece) throw new Error('the app server ended')
    if (piece.stream !== 'stdout' || !('text' in piece)) continue
    const lines = (rest + piece.text).split('\n')
    // The last one is empty, or a line still being written
    rest = lines.pop() ?? ''
    for (const line of lines) {
      const said: unknown = JSON.parse(line)
      // An error may answer the first call too
      if (!isRecord(said) || (said.id !== 2 && said.error === undefined)) continue
      if (!isRecord(said.result) || !isRecord(said.result.rateLimits)) throw new Error(line)
      return said.result.rateLimits
    }
  }
}

// A window's reset as a reading keeps it, which leaves out one that is no time a date can hold
const resetOf = (time: number) => (Number.isNaN(new Date(time).getTime()) ? {} : { resetsAt: time })

// Turn the rate limits a response reported into a reading taken at `at`.
function readingOf(rateLimits: readonly SessionRateLimit[], at: number): Usage {
  return {
    at,
    windows: rateLimits.map(({ kind, percentUsed, resetsAt }) => ({
      kind,
      percentUsed,
      ...resetOf(Date.parse(resetsAt ?? '')),
    })),
  }
}

// How long a change that steps, turns or tools make waits before the stats file is written,
// as a turn's steps come close together
const WRITE_MS = 2000

// What the stats file tells of an agent of this session that ran while the review was known,
// a reviewer, a subagent or a subagent's own:
// the tokens of its responses and the cost of all its requests, as the agent list gives it,
// or, where the list gives no agent's cost,
// the session's cost as it rose up to each of its responses,
// and those of its children the agent list dropped,
// the agent that spawned it, '' for the main loop,
// once known, the model and the input tokens, cache reads included, of its last response,
// and when it last made a request, got a response, or started or ended a tool or a turn
type AgentFacts = Total & { parent?: string; model?: string; context?: number; activeAt?: number }

// What the stats file tells of this session's main loop since the review began:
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
// Whether its main loop runs a turn now and does not wait on the user within it,
// and when its fixing last started and ended, at a turn's start and end and around such a wait,
// in milliseconds since the epoch
let isInTurn = false
let turnStartedAt: number | undefined
let turnEndedAt: number | undefined
// The main loop's turn under way, or the last one, by its ID, undefined before the first
let mainTurn: string | undefined
// Whether its turn under way is noted in the stats:
// at its start while the review is known, else late, once the poll knows the review,
// as for a turn that starts before the plugin recalls it after a restart
let isTurnNoted = false
// Whether its main loop waits on the user within a turn, as on its permission prompt or a dialog,
// which holds the turn's fixing until that wait ends or a step or a settle shows it to be another's
let isWaitingInTurn = false
// What the session waits on while it waits, as a prompt of the main loop's or a reviewer's,
// and whether a step or a settle showed that the main loop works through that wait,
// per the turn.step hook and settle
let waitingFor: string | undefined
let isWorkedThrough = false
// While a wait holds the fixing, how long the main loop waited on the user for its own calls,
// from each time a call that it waits on asked while none did
// until the last such call settled, per settle,
// and of the span under way, when it started and when a call last settled in it,
// which per fixFrom the fixing does not count,
// with how many settles still read the clock, as the span ends only once they have
let waitedMs = 0
let askedAt: number | undefined
let settledAt: number | undefined
let settling = 0
// The main loop's calls whose permission check put them to the user, by their IDs,
// each with the subagent that made it,
// from the check's ask, or auto mode's when its classifier gives no verdict, until they run or end,
// or until auto mode's classifier judges them, or the main loop no longer waits on the subagent
// that made them, per leaveForeground:
// a permission prompt is the main loop's own wait while one of them waits,
// else a reviewer's, which shows in this session too.
// A call of a subagent that the main loop waits on counts as the main loop's.
const asking = new Map<string, string | undefined>()
// The subagents that loops started in the foreground, by their IDs,
// each with the Agent call that started it and the subagent that made that call,
// until that call ends, at the subagent's end or at its move to the background
const foreground = new Map<string, { call: string; parent?: string }>()
// The calls each loop runs, by its agent ID, '' for the main loop
const running = new Map<string, Set<string>>()

// Return whether the main loop waits on a call of a loop:
// its own, or a foreground subagent's whose loops above it wait on it.
function isMainLoops(agentId: string | undefined): boolean {
  if (agentId === undefined) return true
  const one = foreground.get(agentId)
  return one !== undefined && isMainLoops(one.parent)
}

// Return whether the main loop waits on a loop alone:
// the main loop, or a foreground subagent
// whose loops above it each run only the call that waits on it,
// so that a step of that loop shows that the main loop waits on no prompt,
// as a loop sends its next request only once its calls and their prompts are done.
function isAloneWaitedOn(agentId: string | undefined): boolean {
  if (agentId === undefined) return true
  const one = foreground.get(agentId)
  if (one === undefined || running.get(one.parent ?? '')?.size !== 1) return false
  return isAloneWaitedOn(one.parent)
}

// Forget the subagent that an Agent call started once that call ends,
// and settle the calls of the subagents that the main loop then waits on no more;
// return whether any call was settled.
function leaveForeground($: EngineInterface, call: string): boolean {
  for (const [id, one] of foreground) if (one.call === call) foreground.delete(id)
  let isSettled = false
  for (const [id, agentId] of asking) if (!isMainLoops(agentId)) isSettled = settle($, id) || isSettled
  return isSettled
}

// Forget a call that the main loop waits on once no prompt waits on it,
// and return whether it was kept.
// When it was the last such call, and its loop runs no other call
// while the main loop waits on that loop alone, per isAloneWaitedOn,
// the main loop works through the wait, which settle marks at once.
// A sandbox request of the settled call's own, queued behind one that shows, then counts as fixing,
// as nothing tells it from the wait of another.
// Otherwise note when, as the main loop waited on the user until then,
// and once none is left, end the span of its waits,
// as a wait other than a permission prompt that still shows may be the main loop's own,
// as for a call of the same response that waits on the sandbox.
function settle($: EngineInterface, id: string): boolean {
  if (!asking.has(id)) return false
  const agentId = asking.get(id)
  asking.delete(id)
  const others = [...(running.get(agentId ?? '') ?? [])].filter(other => other !== id)
  if (asking.size === 0 && others.length === 0 && isAloneWaitedOn(agentId)) isWorkedThrough = true
  else {
    settling += 1
    void $.clock
      .now()
      .then(
        at => {
          settledAt = at
        },
        () => {},
      )
      .finally(() => {
        settling -= 1
        if (asking.size === 0 && settling === 0) endAsking()
      })
  }
  return true
}

// End the span of the main loop's waits on its own calls at the last settle in it,
// or drop it when none settled, as no prompt held its calls then
function endAsking(): void {
  if (askedAt !== undefined && settledAt !== undefined) waitedMs += Math.max(0, settledAt - askedAt)
  askedAt = undefined
  settledAt = undefined
}

// Return when the fixing starts anew once a step or a settle shows that the wait that held it
// is not the main loop's own, given when the span under way of its waits on its own calls ends:
// the wait's start, as the main loop worked on through it,
// moved on by the time it waited on the user for its own calls within it,
// so that the fixing counts as long as the main loop worked
function fixFrom(spanEndAt: number | undefined): number | undefined {
  if (turnEndedAt === undefined) return undefined
  const span = askedAt !== undefined && spanEndAt !== undefined ? Math.max(0, spanEndAt - askedAt) : 0
  return turnEndedAt + waitedMs + span
}

// What a review's settings file, `<review>.settings.json`, tells, as the fixing session writes it,
// per the autoreview skill: the fixing session's ID, the reviewers,
// each with whether it is paused while the others go on and whether it is a Codex reviewer,
// whether the review is paused and how, the window whose limit paused it
// while that pause waits for the user, the shares of the plan's usage at which it pauses,
// and that of Codex's plan at which the Codex reviewers do,
// for which of these a pause at the limit lifts by itself,
// and the snapshots of a change with nothing new to review
type Settings = {
  devSession?: string
  reviewers?: {
    name: string
    agent?: string
    started?: string
    effort?: string
    model?: string
    paused?: boolean
    // Whether the limit of Codex's plan paused it, by `"limit"` as its `paused`,
    // and until when that limit held, as the notice of its last such pause gave it
    isAtLimit?: boolean
    limitEnd?: string
    isCodex?: boolean
  }[]
  paused?: 'user' | 'five-hour' | 'weekly'
  pausedBy?: 'five-hour' | 'weekly'
  limits?: { week?: number; fiveHour?: number; codex?: number }
  autoresume?: { week?: boolean; fiveHour?: boolean; codex?: boolean }
  nothingNewAt?: NothingNew[]
}

// A snapshot of a change with nothing new to review,
// with the checkout the work is in now when the settings file names it, as after a merge
type NothingNew = { path?: string; commit: string }

// Return what a settings file holds, or undefined when it holds nothing of the kind,
// keeping only the fields of the types the skill gives them,
// as the fixing session writes the file by hand.
function settingsIn(text: string): Settings | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const { devSession, reviewers, paused, pausedBy, limits, autoresume, nothingNewAt } =
    parsed as Record<string, unknown>
  const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined)
  // Each with the checkout the work is in now,
  // or a bare commit, as the settings file wrote them before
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
    devSession: stringOf(devSession),
    reviewers: Array.isArray(reviewers)
      ? reviewers.flatMap(one => {
          if (typeof one !== 'object' || one === null) return []
          const { name, agent, started, effort, model, paused: isPaused, limitEnd, codex } =
            one as Record<string, unknown>
          if (typeof name !== 'string') return []
          return [
            {
              name,
              agent: codex === true ? codexAgent(name) : stringOf(agent),
              started: stringOf(started),
              effort: stringOf(effort),
              model: stringOf(model),
              ...((isPaused === true || isPaused === 'limit') && { paused: true }),
              ...(isPaused === 'limit' && codex === true && { isAtLimit: true }),
              ...(typeof limitEnd === 'string' && { limitEnd }),
              ...(codex === true && { isCodex: true }),
            },
          ]
        })
      : undefined,
    paused: paused === 'user' || paused === 'five-hour' || paused === 'weekly' ? paused : undefined,
    pausedBy: pausedBy === 'five-hour' || pausedBy === 'weekly' ? pausedBy : undefined,
    limits: { week: share(shares.week), fiveHour: share(shares.fiveHour), codex: share(shares.codex) },
    autoresume: {
      week: resumes.week === true,
      fiveHour: resumes.fiveHour === true,
      codex: resumes.codex === true,
    },
    nothingNewAt: nothingNewOf(nothingNewAt),
  }
}

// How many times the review at a path ended since the plugin loaded,
// so that a notice on its way as the review ended stores none of its keys
const endings = new Map<string, number>()

// Forget what the plugin keeps of the ended review at a path:
// the store's keys of its usage limits, of its work's behind notice and of its lacks notice,
// its stats held here,
// and its stats file, which a write under way as the end deleted it may have made anew,
// once the writes queued before are done,
// so that a later review of the same file starts with none of them
export async function forgetEnded($: EngineInterface, path: string): Promise<void> {
  endings.set(path, (endings.get(path) ?? 0) + 1)
  const names = ['LimitTold', 'TookFrom', 'Pending', 'KeptPaused', 'ResumeTold', 'BlockTold']
  const keys = [
    ...FETCHED_WINDOWS.flatMap(kind => names.map(name => `${kind}${name}:${path}`)),
    `behindTold:${path}`,
    `lacksTold:${path}`,
  ]
  for (const key of keys) await $.store.delete(key).catch(() => undefined)
  if (statsPath === path) {
    stats = undefined
    statsPath = ''
    statsStamp = ''
    statsError = undefined
  }
  const file = path.replace(/\.review$/, '.stats.json')
  statsQueue = statsQueue
    .then(() => $.process.run(['rm', '-f', file], { timeoutMs: 20000 }))
    .then(
      () => undefined,
      () => undefined,
    )
  await statsQueue
}

// Return what the settings file of the review at a path holds.
async function settingsAt($: EngineInterface, path: string): Promise<Settings | undefined> {
  return settingsIn(await $.fs.read(path.replace(/\.review$/, '.settings.json')).catch(() => ''))
}

// What the plugin keeps of a review in its stats file, `<review>.stats.json`,
// from the tasks, pauses, drops, results and steps that pass through the fixing session:
// for each reviewer, by name, every task sent to it and not ended, in the order they were sent,
// how many rounds it was given,
// when it got its first task, when its last result that counted in a round came,
// when the last pause or drop of the task under way went,
// what its tree had spent when either last freed it of the task under way,
// how long its last round and the one before took,
// how long all its rounds took, how many new findings the results of its last round gave,
// the number of its last finding,
// when the last message other than a task, a pause or a drop went to it,
// and what its last round spent;
// the newest task sent,
// the agents of this session that ran while the review was known, by ID,
// but for those the agent list dropped that another agent spawned,
// whose figures their parents' entries took in,
// and this session's main loop since the review began
export type Stats = {
  reviewers: Record<
    string,
    {
      tasks: Task[]
      rounds: number
      startedAt?: number
      lastResultAt?: number
      lastPauseAt?: number
      freeTotal?: Total
      lastRoundMs?: number
      prevRoundMs?: number
      totalMs?: number
      // How many new findings the results of its last round gave of each severity,
      // and as unrated those with no severity of the list,
      // in their `- Severity:` fields or at their headings' end
      lastSeverities?: Record<string, number>
      // The IDs of its last round's new findings counted as unrated,
      // which its row counts under the severities the review file gives them,
      // as the fixing session assesses a severity that a finding lacks, per the review-file skill
      lastUnrated?: string[]
      // How many findings its last result gave, new or not, as one left partly fixed or disputed
      lastLeft?: number
      // The snapshots its last result answered
      lastSnapshots?: string[]
      // The number of its last finding, as 304 for A304,
      // past which a result's findings of its letter are new
      lastFinding?: number
      talkedAt?: number
      lastRoundTotal?: Total
      // How many lines of a Codex reviewer's log are noted, per noteCodex
      logged?: number
    }
  >
  lastTask?: Sent
  // This session's rounds, as the reports it sent, one per round,
  // less a paused one until its late check comes back or the next round begins,
  // counted on in a later review of a file from one past the highest `- Round:` the file holds,
  // as nextRoundIn gives it
  reports?: number
  // The snapshots of the round under way
  roundSnapshots?: string[]
  // When the round under way began, as its first task went out
  roundAt?: number
  // Whether the round under way is a report, which its pause takes back once
  roundIsReport?: boolean
  // The snapshots of a report its pause took back, until the next round starts,
  // so that a late result of it gives the report back
  pausedReport?: string[]
  // When the round's first result that gave a finding other than a question for the user came,
  // from which the fixing counts,
  // how long this session's fixing that ended since then took,
  // its turns but for their waits on the user within them,
  // and when its fixing under way started, while it fixes:
  // its turn's start, the end of its last wait on the user within that turn,
  // or the start of a wait there that proved to be no wait of its own
  firstResultAt?: number
  fixedMs?: number
  turnAt?: number
  // When this session's last turn ended, or its last wait on the user within a turn started,
  // which a reload of the plugin keeps, as the DEV row's listening runs from it
  turnEndAt?: number
  // How long the last fixing took:
  // the time of this session's turns, but for its waits on the user within them,
  // from a round's first result that found something other than a question for the user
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

// The stats of this session's review, as its stats file holds them, once read,
// and the review file's path
let stats: Stats | undefined
let statsPath = ''
// The stats file's stamp as the plugin last read or wrote it
let statsStamp = ''
// How many writes of the stats file are queued or under way,
// during which the file may hold a write whose stamp is not noted yet
let statsWriting = 0
// How many writes of the stats file have ended
let statsWritten = 0
// The queued writes, run one after another, so that each notes the stamp of its own
let statsQueue: Promise<void> = Promise.resolve()
// The timer of the write that keepStats holds back while steps come fast
let statsTimer: Timer | undefined
// The stamp of the stats file when it was found there but unread, and since when it was so,
// and the pane's error once it stayed so
let unreadStamp = ''
let unreadSince = 0
let statsError: { text: string; since: number } | undefined

// A reader of a value that the stats file holds:
// it gives the value back as the plugin keeps it, or undefined for one of another shape
type Reader = (value: unknown) => unknown

// Whether a value is an object of JSON's, not a list
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
// Readers of JSON's types, a number of a finite one
const aNumber: Reader = value => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const aString: Reader = value => (typeof value === 'string' ? value : undefined)
const aBoolean: Reader = value => (typeof value === 'boolean' ? value : undefined)
const aKind: Reader = value => (value === 'reviewing' || value === 'verifying' ? value : undefined)

// Read a value by a reader, else give a fallback's, as for a field that must be there.
function or(of: Reader, fallback: () => unknown): Reader {
  return value => of(value) ?? fallback()
}

// Read a list, keeping the items that read by a reader.
function listOf(of: Reader): Reader {
  return value => (Array.isArray(value) ? value.map(of).filter(one => one !== undefined) : undefined)
}

// Read a list of snapshots, as one of another shape when any of its items is not a commit,
// or when it is empty, as the plugin writes none so.
const aSnapshotList: Reader = value =>
  Array.isArray(value) && value.length > 0 && value.every(one => typeof one === 'string' && SNAPSHOT.test(one))
    ? value
    : undefined

// Read a record, keeping the values that read by a reader.
function recordOf(of: Reader): Reader {
  return value => {
    if (!isRecord(value)) return undefined
    const entries = Object.entries(value).map(([key, one]) => [key, of(one)] as const)
    return Object.fromEntries(entries.filter(([, kept]) => kept !== undefined))
  }
}

// Read an object, keeping the fields that read by their readers,
// a field marked `!` being one without which the object reads as none.
function objectOf(fields: Record<string, Reader>): Reader {
  return value => {
    if (!isRecord(value)) return undefined
    const kept: Record<string, unknown> = {}
    for (const [field, of] of Object.entries(fields)) {
      const name = field.replace(/!$/, '')
      const one = of(value[name])
      if (one !== undefined) kept[name] = one
      else if (name !== field) return undefined
    }
    return kept
  }
}

// Readers of the stats file's values, of the shapes Stats gives them
const TOTAL_FIELDS = { input: or(aNumber, () => 0), output: or(aNumber, () => 0), cost: or(aNumber, () => 0) }
const aTotal = objectOf(TOTAL_FIELDS)
const aTask: Reader = objectOf({
  'snapshots!': aSnapshotList,
  'kind!': aKind,
  'at!': aNumber,
  start: aTotal,
  roundAt: aNumber,
  msBeforePause: aNumber,
  spentBeforePause: aTotal,
  pausedAt: aNumber,
  taken: listOf(value => aTask(value)),
  lateFound: objectOf({ found: or(recordOf(aNumber), () => ({})), unrated: or(listOf(aString), () => []) }),
})
const aStats = objectOf({
  'reviewers!': recordOf(
    objectOf({
      tasks: or(listOf(aTask), () => []),
      rounds: or(aNumber, () => 0),
      startedAt: aNumber,
      lastResultAt: aNumber,
      lastPauseAt: aNumber,
      freeTotal: aTotal,
      lastRoundMs: aNumber,
      prevRoundMs: aNumber,
      totalMs: aNumber,
      lastSeverities: recordOf(aNumber),
      lastUnrated: listOf(aString),
      lastLeft: aNumber,
      lastSnapshots: aSnapshotList,
      lastFinding: aNumber,
      talkedAt: aNumber,
      lastRoundTotal: aTotal,
      logged: aNumber,
    }),
  ),
  lastTask: objectOf({
    'snapshots!': aSnapshotList,
    'at!': aNumber,
    pathOf: or(recordOf(aString), () => ({})),
  }),
  reports: aNumber,
  roundSnapshots: aSnapshotList,
  roundAt: aNumber,
  roundIsReport: aBoolean,
  pausedReport: aSnapshotList,
  firstResultAt: aNumber,
  fixedMs: aNumber,
  turnAt: aNumber,
  turnEndAt: aNumber,
  lastFixMs: aNumber,
  prevFixMs: aNumber,
  agents: recordOf(objectOf({ ...TOTAL_FIELDS, parent: aString, model: aString, context: aNumber, activeAt: aNumber })),
  listedCosts: recordOf(aNumber),
  dev: objectOf({ ...TOTAL_FIELDS, ms: or(aNumber, () => 0), model: aString, effort: aString }),
})

// Return the stats a stats file holds, or undefined when it holds none, as when half written,
// keeping only the values of the shapes Stats gives them, as other hands write the file too,
// such as a backfill or an edit by hand:
// a value of another shape is dropped, and with a task's snapshots, kind or time, the task too,
// a list of snapshots being of another shape when it is empty or any of its commits is,
// a reviewer's missing tasks and rounds and a total's missing figures count as none,
// and the values of the rounds file, which the migration of a review renames to the stats file,
// are read by their earlier names too:
// a paused report by `withdrawnReport`,
// a reviewer's last result by `lastRoundAt` and its last pause by `withdrawnAt`,
// its last finding by the highest number of its letter in `highest`,
// and its paused round by `carried`, as a paused task counted in its rounds,
// as the rounds file's count did not,
// with its spending counted on from the round's start, `carried.start`,
// taken for the reviewer's totals when it was last freed, as the file keeps none at the pause.
export function statsIn(text: string): Stats | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (isRecord(parsed)) {
    const { reviewers, highest } = parsed
    const ofOld = ([name, one]: [string, unknown]) => {
      if (!isRecord(one)) return [name, one]
      const { carried, withdrawnAt, lastRoundAt } = one
      const last = isRecord(highest) && NAME.test(name) ? highest[name.slice(-1).toUpperCase()] : undefined
      const old: Record<string, unknown> = isRecord(carried) && one.tasks === undefined ? carried : {}
      const { snapshots, kind, at, ms, start } = old
      const paused = aTask({ snapshots, kind, at, roundAt: at, msBeforePause: ms, pausedAt: withdrawnAt })
      const rounds = typeof one.rounds === 'number' ? one.rounds : 0
      const kept = { lastFinding: last, lastResultAt: lastRoundAt, lastPauseAt: withdrawnAt, ...one }
      const isPaused = isRecord(paused) && paused.pausedAt !== undefined
      return [name, isPaused ? { freeTotal: start, ...kept, tasks: [paused], rounds: rounds + 1 } : kept]
    }
    parsed = {
      ...parsed,
      reviewers: isRecord(reviewers) ? Object.fromEntries(Object.entries(reviewers).map(ofOld)) : reviewers,
      pausedReport: parsed.pausedReport ?? parsed.withdrawnReport,
    }
  }
  return aStats(parsed) as Stats | undefined
}

// Return the stats of the review at a path, read from its stats file the first time.
export async function statsOf($: EngineInterface, path: string): Promise<Stats> {
  const file = path.replace(/\.review$/, '.stats.json')
  const written = statsWritten
  const stamp = await stampOf($, file)
  // Whether a write of the plugin's own is under way or ended since the stamp was read
  const isOwnWrite = () => statsWriting > 0 || statsWritten !== written
  // Read the file again only on another hand's change, never around a write of the plugin's own,
  // as a hook that holds the cached stats across an await would write over what it read.
  // A look that failed keeps the stats read before, and the next look that works holds them,
  // per isHeldStamp.
  if (stats !== undefined && statsPath === path && (isOwnWrite() || isHeldStamp(stamp) || stamp === 'failed')) {
    if (!isOwnWrite() && isHeldStamp(stamp)) statsStamp = stamp
    return stats
  }
  // The file's text, undefined while it is missing, as a read tells after a look that failed,
  // or null when the read fails otherwise
  const text = stamp === '' ? undefined : await textOf($, file)
  // The stamp of the file as found, '' for a missing one, whatever the look gave,
  // and for one that neither a look nor a read reached, of which no stats are cached,
  // so that the stats made anew for it are written once a look finds no file,
  // as writeNow writes only then, and are read from the file once a look finds one
  const found = text === undefined || (text === null && stamp === 'failed') ? '' : stamp
  // A review with no stats file whose settings file is gone too, as once it ended,
  // gets stats of its own, held nowhere,
  // so that a hook before the poll forgets the review leaves nothing for a later review of the file
  if (found === '' && (await stampOf($, path.replace(/\.review$/, '.settings.json'))) === '') {
    return { reviewers: {} }
  }
  // None while no round has passed through this session yet, or the file is half written
  const kept = statsIn(text ?? '')
  // While the file is there but unread, as half written or broken, keep the stats read before,
  // or empty ones at a start, and hold the writes, so that the next call reads the file again
  // and nothing of it is written over.
  // A write of the plugin's own that came meanwhile keeps the stats read before too.
  // Once it stays unread at one stamp for as long as the slowest poll's wait,
  // the pane says so, as for a settings file that does not parse,
  // or as for a review file that does not read when its read fails, until a read works,
  // from when it was first found so, with the cause found last.
  const isUnread = kept === undefined && found !== ''
  if (!isUnread) statsError = undefined
  else if (!isOwnWrite()) {
    const now = await $.clock.now()
    if (stamp !== unreadStamp) {
      unreadStamp = stamp
      unreadSince = now
    }
    if (statsError !== undefined || now - unreadSince >= IDLE_POLL_MS) {
      const cause = text === null ? 'does not read' : 'does not parse'
      statsError = { text: `${file} ${cause}`, since: statsError?.since ?? unreadSince }
    }
  }
  // Whether the stats read before stand, as while the file is unread
  const isKept = () =>
    stats !== undefined && statsPath === path && (isUnread || isOwnWrite() || isHeldStamp(found))
  // The count a stats file made anew starts at, read before the stats are kept,
  // so that no await falls between keeping the path and keeping the stats
  const made = kept === undefined && !isKept() ? await nextRoundIn($, path) : {}
  // A call that came meanwhile and kept the stats of the same file gives them to this one too,
  // so that both hold one object and neither's change is lost
  if (isKept()) return stats as Stats
  // Stats made anew while the review file was unread keep what they noted meanwhile,
  // and take their count from the first read of it that works, from which on they are written
  if (kept === undefined && stats !== undefined && statsPath === path && statsStamp === 'uncounted') {
    if (made === undefined) return stats
    if (made.reports !== undefined) stats.reports = made.reports + (stats.reports ?? 0)
    statsStamp = found
    return stats
  }
  statsPath = path
  // An unread file, or a review file unread for the count of stats made anew,
  // holds the writes by a stamp that no file has, until a read works.
  statsStamp = isUnread ? 'unread' : made === undefined ? 'uncounted' : found
  stats = kept ?? { reviewers: {}, ...made }
  return stats
}

// Whether a look at the stats file finds it as the plugin last read or wrote it,
// as a look that works after one that failed does, unless it finds the file gone,
// since a read would drop the changes held since the failed look, which told nothing of a change
function isHeldStamp(stamp: string): boolean {
  return stamp === statsStamp || (statsStamp === 'failed' && stamp !== '')
}

// The count of rounds that a stats file made anew starts at:
// one past the highest `- Round:` field of the review file, per fieldsOf,
// which an ended review left there,
// so that no two rounds of one file share a number, else none, as for the first review of a file,
// or undefined while the review file is there but unread, as on an I/O error
async function nextRoundIn($: EngineInterface, path: string): Promise<{ reports?: number } | undefined> {
  const text = await textOf($, path)
  if (text === null) return undefined
  const plain = unfenced(text ?? '')
  const findings = [...plain.matchAll(NUMBERED)]
  const rounds = findings.flatMap((_, i) => [
    ...fieldsAt(plain, findings, i).matchAll(/(?<![^\n])- Round: (\d+)\r?(?![^\n])/g),
  ])
  const numbers = rounds.map(match => Number(match[1]))
  return numbers.length === 0 ? {} : { reports: Math.max(...numbers) + 1 }
}

// A file's text, read by ranges when it is over READ_MAX, as the engine refuses to read it whole,
// all of one version of the file, as a look after the last range finds it unchanged,
// read up to READ_TRIES times in all while it changes meanwhile, as a replace by set-fields does,
// whole again once a look after a whole read that failed finds it at READ_MAX or under,
// as a write may have shrunk it since,
// else undefined when it is missing, as a look after a failed read tells, per isMissing,
// or null when a read fails otherwise, or when the file changes at every try
async function textOf($: EngineInterface, path: string): Promise<string | null | undefined> {
  for (let tries = 0; tries < READ_TRIES; tries++) {
    const whole = await $.fs.read(path).catch(() => null)
    if (whole !== null) return whole
    const stat = await statOf($, path)
    if (stat === undefined) return undefined
    if (stat === null) return null
    if (stat.size <= READ_MAX) continue
    const pieces: string[] = []
    for (let offset = 0; offset < stat.size; offset += RANGE_BYTES) {
      const piece = await $.fs.read(path, { offset, length: RANGE_BYTES }).catch(() => null)
      if (piece === null) return null
      pieces.push(piece)
    }
    const after = await statOf($, path)
    const isSame = (key: 'size' | 'mtimeMs' | 'version') => after?.[key] === stat[key]
    if (isSame('size') && isSame('mtimeMs') && isSame('version')) return pieces.join('')
  }
  return null
}

// A path's stats, undefined when it is gone, or null when the look failed otherwise,
// per isMissing
async function statOf($: EngineInterface, path: string) {
  return $.fs.stat(path).catch((error: unknown) => (isMissing(error) ? undefined : null))
}

// Whether a look at a path failed as the path is missing,
// as only a rejection that ends in ` failed: ENOENT` says,
// while a refusal or an I/O error says nothing of whether it is there
function isMissing(error: unknown): boolean {
  return / failed: ENOENT$/.test(error instanceof Error ? error.message : String(error))
}

// A file's size and time of change, empty when it is gone, or `failed` when the look failed,
// which no file's stamp is,
// so that a change of the stats file by another hand, as a backfill, is read again
async function stampOf($: EngineInterface, path: string): Promise<string> {
  const stats = await statOf($, path)
  return stats === undefined ? '' : stats === null ? 'failed' : `${stats.size}:${stats.mtimeMs}`
}

// Write the stats file of this session's review, after the writes before,
// through a file of its own renamed over it.
export function writeStats($: EngineInterface): Promise<void> {
  statsWriting += 1
  statsQueue = statsQueue
    .then(() => writeNow($))
    .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
    .finally(() => {
      statsWriting -= 1
      statsWritten += 1
    })
  return statsQueue
}

async function writeNow($: EngineInterface): Promise<void> {
  if (stats === undefined || statsPath === '') return
  const path = statsPath.replace(/\.review$/, '.stats.json')
  try {
    // Write nothing for a review whose settings file is gone, as once it ended,
    // which the next poll forgets, so that a hook meanwhile makes no stats file anew
    if ((await stampOf($, statsPath.replace(/\.review$/, '.settings.json'))) === '') return
    // Leave another hand's change, as a backfill, for the next read rather than write over it;
    // this write's own change is then lost,
    // which only a change landing between the hook's read and this write costs.
    if (!isHeldStamp(await stampOf($, path))) {
      $.ui.log(`autoreview: the stats file ${path} is another hand's or unread, so a write was skipped`, {
        to: 'debug',
      })
      return
    }
    await $.fs.write(`${path}.new`, JSON.stringify(stats, null, 2))
    // A failed move leaves the change to the next write, as each one writes all the stats
    const moved = await $.process.run(['mv', `${path}.new`, path], { timeoutMs: 20000 })
    if (moved.exitCode !== 0) throw new Error(`the stats file ${path} was not written: ${moved.stderr.trim()}`)
    statsStamp = await stampOf($, path)
  } catch (error) {
    $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
  }
}

// Note the end of a turn of this session's, or a wait on the user within it,
// which counts its fixing, while the review is known,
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
  const all = await statsOf($, path)
  turnEndIn(all, at, startedAt, wasNoted ? undefined : await read($, notedTurn))
  await writeStats($)
}

// Note the start of a turn of this session's, or of its fixing anew around a wait within it,
// from which its fixing counts,
// while the review is known and that fixing still runs, as no end or wait came meanwhile,
// and return whether it did.
async function noteTurnStart($: EngineInterface, at: number): Promise<boolean> {
  const path = await read($, review)
  if (path === '') return false
  const all = await statsOf($, path)
  await forgetStaleTurn($, all)
  if (!isInTurn || turnStartedAt !== at) return false
  turnStartIn(all, at)
  await update($, notedTurn, () => at)
  keepStats($)
  return true
}

// End the fixing of a turn of this session's while its main loop waits on the user,
// and start it anew once it no longer does, and return whether either happened.
// A wait counts as its own while a call of its own waits for an answer,
// and a wait other than a permission prompt counts so until a step or a settle shows otherwise,
// per the turn.step hook, which starts the fixing anew per fixFrom,
// and settle, after which this does.
async function noteWait($: EngineInterface): Promise<boolean> {
  // The time is read first, so that no await falls between the wait's test and its change,
  // where a step's start would read the turn's state half changed
  const at = await $.clock.now().catch(() => undefined)
  const isOwnWait =
    waitingFor !== undefined && (asking.size > 0 || (waitingFor !== 'permission prompt' && !isWorkedThrough))
  if (isOwnWait && isInTurn) {
    const startedAt = turnStartedAt
    const wasNoted = isTurnNoted
    isInTurn = false
    isWaitingInTurn = true
    turnStartedAt = undefined
    turnEndedAt = at
    waitedMs = 0
    askedAt = asking.size > 0 ? at : undefined
    settledAt = undefined
    if (at !== undefined) {
      await noteTurnEnd($, at, startedAt, wasNoted).catch(error =>
        $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }),
      )
    }
    return true
  }
  if (isWaitingInTurn && asking.size > 0) askedAt ??= at
  if (isOwnWait || !isWaitingInTurn || at === undefined) return false
  await fixAgain($, isWorkedThrough ? (fixFrom(at) ?? at) : at)
  return true
}

// Start the fixing of a turn of this session's anew around a wait on the user within it, at a time:
// the wait's end, or once a step or a settle shows that the wait is not the main loop's own,
// per isAloneWaitedOn, the time fixFrom gives
async function fixAgain($: EngineInterface, at: number): Promise<void> {
  isWaitingInTurn = false
  isInTurn = true
  turnStartedAt = at
  isTurnNoted = true
  isTurnNoted = await noteTurnStart($, at).catch(error => {
    $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
    return false
  })
}

// Forget the start of a turn that this process did not note,
// as one whose process ended before the turn did, so that the time since counts as no fixing.
// The noted turn is held for the session, which keeps it through a reload of the plugin,
// but not into a later process.
async function forgetStaleTurn($: EngineInterface, all: Stats): Promise<void> {
  if (forgetStaleTurnIn(all, await read($, notedTurn))) keepStats($)
}

// Forget the start of a turn other than the one noted, and return whether it did.
export function forgetStaleTurnIn(all: Stats, noted: number): boolean {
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
function shareCost($: EngineInterface, all: Stats | undefined, agentId: string | undefined): Promise<void> {
  costQueue = costQueue
    .then(() => shareCostNow($, all, agentId))
    .catch(error => $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' }))
  return costQueue
}

async function shareCostNow($: EngineInterface, all: Stats | undefined, agentId: string | undefined): Promise<void> {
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

// Write the stats file soon, or at once, as steps come fast.
function keepStats($: EngineInterface, isNow = false): void {
  if (statsTimer !== undefined && !isNow) return
  statsTimer?.cancel()
  statsTimer = $.clock.after(isNow ? 0 : WRITE_MS, () => {
    statsTimer = undefined
    void writeStats($)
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
  const found = await mainWorktree($, where)
  if (!('main' in found)) {
    if ('failed' in found) {
      return { deny: `autoreview: git could not tell which repository ${where}, where ${name}'s first task says the snapshot was taken, belongs to, as it failed: ${found.failed}. Start ${name} again.` }
    }
    // A bare repository has no main worktree, which reviewers' worktrees go in
    if (found.isBare) {
      return { deny: `autoreview: ${where}, where ${name}'s first task says the snapshot was taken, belongs to a bare repository, which has no main worktree to hold its reviewers' worktrees, so no reviewer can start for it.` }
    }
    return { deny: `autoreview: ${where}, where ${name}'s first task says the snapshot was taken, is gone, no worktree of a repository, or a worktree whose main worktree git cannot tell, as a separate git folder's linked worktree, so ${name} cannot start in its worktree: name a worktree of the repository that holds the snapshot, as "<path>: <commit>", per the autoreview skill, and start ${name} again.` }
  }
  const { main, common } = found
  // The first repository's worktree never takes a `-<folder>`, which only a later one adds
  const worktree = `${main}/.claude/worktrees/${review}-${name}`
  const make = `git -C '${main}' worktree add --force --force --detach '${worktree}' '${commit}'`
  if ((await statOf($, worktree)) === undefined) {
    return { deny: `autoreview: ${name}'s worktree ${worktree} is missing: make it with ${make}, then start ${name} again.` }
  }
  // A worktree's own top folder of the snapshot's repository, by its common git folder:
  // not a stray folder inside the main one, which git places below its top,
  // nor another repository, nor a folder that git cannot read,
  // as one whose worktree's entry in the git folder is gone.
  // A run that failed, as on a timeout or a refusal, says nothing of the folder.
  const there = await $.process
    .run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-prefix'], {
      cwd: worktree,
      timeoutMs: 20000,
    })
    .then(
      ran => (ran.exitCode === 0 ? ran.stdout.split('\n') : undefined),
      (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
    )
  if (there !== undefined && !Array.isArray(there)) {
    return { deny: `autoreview: git could not tell whether ${worktree} is ${name}'s worktree, as it failed: ${there.failed}. Start ${name} again.` }
  }
  const [ownCommon, prefix] = there ?? []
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
  // A run that failed says nothing of where the worktree is, as above.
  const listed = await $.process
    .run(['git', 'worktree', 'list', '--porcelain'], { cwd: main, timeoutMs: 20000 })
    .then(
      ran => (ran.exitCode === 0 ? ran.stdout.split('\n') : { failed: ran.stderr.trim() || `exit code ${ran.exitCode}` }),
      (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
    )
  if (!Array.isArray(listed)) {
    return { deny: `autoreview: git could not tell where it lists ${name}'s worktree ${worktree}, as it failed: ${listed.failed}. Start ${name} again.` }
  }
  if (!listed.includes(`worktree ${worktree}`)) {
    return { deny: `autoreview: ${name}'s worktree ${worktree} is not where git lists it, as after a move by hand: run git -C '${main}' worktree repair '${worktree}', then start ${name} again.` }
  }
  return { cwd: worktree }
}

// Return the main worktree of the repository that a path is a worktree of,
// with the repository's common git folder,
// or, when there is none, whether the repository is bare, as git may also be unable to tell,
// or the path be gone,
// or the failure of a git run that failed:
// the folder above its common git folder when that is `.git`,
// else the work tree that its `core.worktree` names, as a submodule's does,
// else the path's own top folder when it is that main worktree, as a separate git folder's is.
async function mainWorktree(
  $: EngineInterface,
  where: string,
): Promise<{ main: string; common: string } | { isBare: boolean } | { failed: string }> {
  // No git run can start in a folder that is gone
  if ((await statOf($, where)) === undefined) return { isBare: false }
  // A run that failed, as on a timeout or a refusal, says nothing of the path,
  // so it gives the failure
  const run = (argv: string[]) =>
    $.process.run(argv, { cwd: where, timeoutMs: 20000 }).then(
      ran => (ran.exitCode === 0 ? ran.stdout.trim() : undefined),
      (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
    )
  const tops = await run([
    'git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel',
  ])
  if (typeof tops === 'object') return tops
  const [common, own, top] = tops?.split('\n') ?? []
  if (common === undefined) return { isBare: false }
  // A bare repository has none, wherever its git folder lies, `<project>/.git` included
  const bare = await run(['git', '--git-dir', common, 'config', '--bool', 'core.bare'])
  if (typeof bare === 'object') return bare
  if (bare === 'true') return { isBare: true }
  if (common.endsWith('/.git')) return { main: common.slice(0, -'/.git'.length), common }
  const worktree = await run(['git', '--git-dir', common, 'config', 'core.worktree'])
  if (typeof worktree === 'object') return worktree
  if (worktree) {
    // A relative `core.worktree` counts from the common git folder
    const out: string[] = []
    for (const part of (worktree.startsWith('/') ? worktree : `${common}/${worktree}`).split('/')) {
      if (part === '..') out.pop()
      else if (part !== '' && part !== '.') out.push(part)
    }
    return { main: `/${out.join('/')}`, common }
  }
  return own === common && top !== undefined ? { main: top, common } : { isBare: false }
}

// Return a reviewer's stats, kept from now on.
function reviewerIn(all: Stats, name: string): ReviewerStats {
  all.reviewers[name] ??= { tasks: [], rounds: 0 }
  return all.reviewers[name]
}

// Return an agent's facts, kept from now on.
function agentIn(all: Stats, id: string): AgentFacts {
  const agents = (all.agents ??= {})
  agents[id] ??= { ...NONE }
  return agents[id]
}

// Return the facts of this session's main loop, kept from now on.
function devIn(all: Stats): DevFacts {
  all.dev ??= { ...NONE, ms: 0 }
  return all.dev
}

// Note that an agent of this session did something now,
// and return the stats of this session's review, while it is known.
async function noteActive($: EngineInterface, agentId: string | undefined): Promise<Stats | undefined> {
  const at = await $.clock.now()
  const path = await read($, review)
  if (path === '') return undefined
  const all = await statsOf($, path)
  if (agentId !== undefined) agentIn(all, agentId).activeAt = at
  return all
}

// Return the agent at the top of an agent's tree, the one the main loop spawned,
// by the parents kept, or the agent itself while its parent is not known,
// or, of the agents named, the highest in the tree, when it holds any,
// as the old agent of a reviewer whose new agent took its tree over
// while the settings file names the old one.
function topOf(agents: Record<string, AgentFacts>, id: string, named?: ReadonlySet<string>): string {
  const seen = new Set([id])
  let top = id
  let highest = named?.has(id) ? id : undefined
  for (;;) {
    const parent = agents[top]?.parent
    if (!parent || seen.has(parent)) return highest ?? top
    seen.add(parent)
    top = parent
    if (named?.has(top)) highest = top
  }
}

// Return what each tree of agents spent, by the agent at its top, as topOf gives it,
// with when an agent of it last did anything.
function treesOf(
  agents: Record<string, AgentFacts>,
  named?: ReadonlySet<string>,
): Record<string, Total & { activeAt: number }> {
  const trees: Record<string, Total & { activeAt: number }> = {}
  for (const [id, one] of Object.entries(agents)) {
    const tree = (trees[topOf(agents, id, named)] ??= { ...NONE, activeAt: 0 })
    tree.input += one.input
    tree.output += one.output
    tree.cost += one.cost
    tree.activeAt = Math.max(tree.activeAt, one.activeAt ?? 0)
  }
  return trees
}

// Fold the figures of each agent gone from the agent list into its parent's,
// which its tree counts the same, so that the stats file keeps an entry for each agent that runs
// and for each reviewer and other agent the main loop spawned, but not for every one done,
// and return whether it folded any.
// An agent of those named, as the reviewers' agents, stays, as its tree counts under it, per topOf.
function foldGone(all: Stats, listed: ReadonlySet<string>, named: ReadonlySet<string>): boolean {
  const agents = all.agents ?? {}
  let isFolded = false
  for (const [id, one] of Object.entries(agents)) {
    const into = one.parent ? agents[one.parent] : undefined
    if (into === undefined || listed.has(id) || named.has(id)) continue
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
function spentIn(all: Stats, agent: string | undefined): Total {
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

// Return the sum of two totals, either maybe missing, or nothing when both are.
function plusTotal(one: Total | undefined, other: Total | undefined): Total | undefined {
  if (one === undefined || other === undefined) return one ?? other
  return { input: one.input + other.input, output: one.output + other.output, cost: one.cost + other.cost }
}

// The tasks, pauses, drops and results the hooks saw while this session's review was not known yet,
// as under a new session ID, kept to note once it is,
// each with its reviewer's name and agent, and for a task, whether a launch carried it
// and the agent whose live context that launch carried
const held: {
  kind: 'sent' | 'result'
  name: string
  agent?: string
  text: string
  at: number
  isLaunch?: boolean
  from?: string
}[] = []

// Return the path of this session's review, or hold what the hooks saw while it is not known.
async function reviewNow($: EngineInterface, seen: (typeof held)[number]): Promise<string | undefined> {
  const path = await read($, review)
  if (path !== '') return path
  held.push(seen)
  return undefined
}

// Remember this session's review once a write, a message, a launch or a command of its own names
// a review file or its settings file whose settings file gives this session's ID as `devSession`
// and holds a reviewer, unless the one in use still does,
// and note a review it names that is on the old state and rounds files, per noteOldFiles.
async function learnReview($: EngineInterface, text: string): Promise<void> {
  const named = [REVIEW_PATH, SPACED_REVIEW_PATH].flatMap(pattern => [...text.matchAll(pattern)])
  for (const path of new Set(named.map(([, base = '']) => `${base}.review`))) {
    const current = await read($, review)
    if (path === current) return
    const id = await $.session.id()
    // Keep the review in use while it is one, as this session may name another's files too.
    if (current !== '') {
      const kept = await settingsAt($, current)
      if (kept?.devSession === id && kept.reviewers?.length) return
    }
    const settings = await settingsAt($, path)
    if (settings?.devSession !== id || !settings.reviewers?.length) {
      await noteOldFiles($, path, true)
      continue
    }
    await update($, review, () => path)
    await $.store.set(`review:${id}`, path).catch(() => undefined)
    for (const seen of held.splice(0)) {
      if (seen.kind === 'sent') await noteSent($, seen.name, seen.agent, seen.text, seen.at, seen.isLaunch, seen.from)
      else await noteResult($, seen.name, seen.agent, seen.text, seen.at)
    }
    return
  }
}

// Recall this session's review after a restart, from the store, which keeps it by session ID,
// while its settings file still gives this session's ID as `devSession` and holds a reviewer,
// or is there but does not parse.
// Else find it in the review folder of the session's repository,
// by a settings file that gives this session's ID as `devSession` and holds a reviewer,
// as when the plugin first loads while the review is under way and has seen no write of it,
// noting a review it finds there on the old state and rounds files, per noteOldFiles.
async function recallReview($: EngineInterface): Promise<void> {
  if ((await read($, review)) !== '') return
  const stored = await $.store.get(`review:${await $.session.id()}`).catch(() => undefined)
  if (typeof stored === 'string' && stored !== '') {
    await learnReview($, stored)
    // A settings file that does not parse keeps the review the store names, as after a reload,
    // so that the pane shows its error.
    const isThere = (await statOf($, stored.replace(/\.review$/, '.settings.json'))) !== undefined
    if ((await read($, review)) === '' && isThere && (await settingsAt($, stored)) === undefined) {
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
    if (entry.kind !== 'file') continue
    if (entry.name.endsWith('.state.json')) {
      await noteOldFiles($, `${folder}/${entry.name.replace(/\.state\.json$/, '.review')}`, false)
    }
    if (!entry.name.endsWith('.settings.json')) continue
    await learnReview($, `${folder}/${entry.name}`)
    if ((await read($, review)) !== '') return
  }
}

// The reviews on the old state and rounds files that this session is told of, by path,
// and the time from which the next poll tells of each one found,
// or tells of again once a notice did not enter, or looks at again once its files did not read,
// by path,
// as a hook that holds a turn cannot send a message, which would wait on that turn
const oldTold = new Set<string>()
const oldDue = new Map<string, number>()

// Note a review at a path that this session names, or whose state file lists this session's ID
// in `sessions`, if it is on the old state and rounds files,
// `<review>.state.json` and `<review>.rounds.json`, which the plugin reads no more,
// with no settings file beside its state file, for the next poll to tell of, per tellOldFiles.
// A review this session names counts whatever its state file lists,
// as a conversation that goes on under a new ID is listed under its old one alone.
async function noteOldFiles($: EngineInterface, path: string, isNamed: boolean): Promise<void> {
  if (oldTold.has(path) || oldDue.has(path)) return
  // A review this session names whose files did not read is noted anyway,
  // for the poll to look again, while the folder scan looks again at its next poll
  const state = await oldStateOf($, path)
  if (state === undefined) return
  const sessions = state?.sessions
  if (!isNamed && (!Array.isArray(sessions) || !sessions.includes(await $.session.id()))) return
  if (oldTold.has(path) || oldDue.has(path)) return
  oldDue.set(path, 0)
}

// The state file of a review on the old state and rounds files, with no settings file beside it,
// else undefined, or null when a look or a read failed other than as the file missing,
// which says nothing of whether the review is on them
async function oldStateOf($: EngineInterface, path: string): Promise<Record<string, unknown> | null | undefined> {
  const settings = await statOf($, path.replace(/\.review$/, '.settings.json'))
  if (settings !== undefined) return settings === null ? null : undefined
  const text = await textOf($, path.replace(/\.review$/, '.state.json'))
  if (text === null || text === undefined) return text
  try {
    const state: unknown = JSON.parse(text)
    return isRecord(state) ? state : undefined
  } catch {
    return undefined
  }
}

// Tell this session of each review that noteOldFiles found on the old state and rounds files,
// and that still is, so that it migrates the review to the settings file, per the autoreview skill,
// once for each review while the plugin runs.
// A review whose state file does not list this session may be another session's,
// so the notice says so, and has this session migrate it only if it is its own, else tell the user.
// A notice that does not enter goes again RETRY_MS later.
async function tellOldFiles($: EngineInterface, now: number): Promise<void> {
  for (const [path, due] of oldDue) {
    if (now < due) continue
    oldDue.delete(path)
    oldTold.add(path)
    const again = async () => void oldDue.set(path, (await $.clock.now()) + RETRY_MS)
    // A review no more on the old files may be noted again, and one whose files did not read
    // is looked at again RETRY_MS later
    const state = await oldStateOf($, path)
    if (state === null) await again()
    if (state === undefined) oldTold.delete(path)
    if (state === null || state === undefined) continue
    const isListed = Array.isArray(state.sessions) && state.sessions.includes(await $.session.id())
    const old = `The review ${path} is on the old state and rounds files, which the autoreview plugin reads no more`
    const steps =
      'read the autoreview skill again, and migrate the review per its "Start a reviewer" section: ' +
      'rename the rounds file to the stats file first, then write the settings file from the state file, ' +
      'then delete the state file'
    const text = isListed
      ? `${old}: ${steps}.`
      : `${old}, and its state file does not list this session: ` +
        `if the review is this session's, ${steps}; else tell the user about it.`
    void $.prompt
      .submit({ text })
      .then(async ran => {
        if (ran.drop !== undefined) await again()
      })
      .catch(async error => {
        $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
        await again()
      })
  }
}

// Return the reviewer an agent ID or a name is of, with its agent:
// by its entry in the settings file of this session's review,
// else by its Agent call's description, which is its name, as before the settings file names it.
async function reviewerOf($: EngineInterface, key: string): Promise<{ name: string; agent?: string } | undefined> {
  const listed = (await $.agent.list().catch(() => [])).find(one => one.id === key || one.name === key)
  const id = listed?.id ?? key
  const path = await read($, review)
  const settings = path === '' ? undefined : await settingsAt($, path)
  const entry = settings?.reviewers?.find(one => one.agent === id || one.name === key)
  if (entry !== undefined) return { name: entry.name, agent: entry.agent ?? listed?.id }
  if (listed === undefined || !NAME.test(listed.description)) return undefined
  return { name: listed.description, agent: listed.id }
}

// Note a task, a pause, a drop or another message this session sends a reviewer,
// by message or by the launch of its agent,
// with the agent whose live context the launch carries, as an adopted reviewer's.
// A task that a launch carries starts at no totals, as the agent has spent nothing yet,
// but for what the tree of that agent spent.
async function noteSent(
  $: EngineInterface,
  name: string,
  agent: string | undefined,
  text: string,
  at: number,
  isLaunch = false,
  from?: string,
): Promise<void> {
  // Another message starts its talk, while a review is known
  if (!SENT.test(text) && !PAUSE.test(text)) {
    const path = await read($, review)
    if (path === '') return
    reviewerIn(await statsOf($, path), name).talkedAt = at
    await writeStats($)
    return
  }
  const path = await reviewNow($, { kind: 'sent', name, agent, text, at, isLaunch, from })
  if (path === undefined) return
  const all = await statsOf($, path)
  const settings = isLaunch || PAUSE.test(text) ? await settingsAt($, path) : undefined
  noteSentIn(all, name, agent, text, at, isLaunch, settings, from)
  await writeStats($)
}

// Return this session's rounds as its row counts them, its reports,
// counted on in a later review of a file from one past the highest `- Round:` the file holds,
// with a paused report that no round went on with yet as the one under way,
// or none before its first report in the first review of a file
export function devRoundCount(all: Stats): number | undefined {
  if (all.reports === undefined && all.pausedReport === undefined) return undefined
  return (all.reports ?? 0) + (all.pausedReport === undefined ? 0 : 1)
}

// Return what this session does in the round under way, which its first task began, and since when.
// Once a result of the round gave a finding, new or not, other than a question for the user,
// until the next round starts, a reviewer is launched on a full review with no task out,
// or the review pauses, it is fixing during its turns, but for its waits on the user within them,
// from the later of that result and the fixing's start, `turnAt`,
// and listening between them and during those waits,
// from the later of that result and its last turn's end or its wait's start,
// with the time of its fixing since that result as its fixing's, standing still while it listens.
// Else it is listening, as the DEV row has no idle or paused state:
// while a task is out, from the later of the round's first task and the oldest task out,
// else from the later of the last result and the end of this session's last turn, as `listenedAt`.
export function devStateOf(
  all: Stats,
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

// Give a reviewer launched with an old agent's live context, as an adopted reviewer,
// that agent's tree, which counts in the reviewer's row once the settings file names it,
// and till then in the row of the reviewer it names for the old agent, if any,
// and the old agent's stats when the settings file gives it another reviewer's name,
// so that its rounds and their times carry, but for its last finding, of the old name's letter,
// and return what that tree spent, from which the reviewer's first round counts.
function transplantIn(all: Stats, name: string, agent: string, from: string, settings: Settings | undefined): Total {
  const spent = spentIn(all, from)
  agentIn(all, from).parent = agent
  const old = settings?.reviewers?.find(one => one.agent === from)?.name
  const kept = old === undefined ? undefined : all.reviewers[old]
  if (old !== undefined && old !== name && kept !== undefined) {
    const { lastFinding, ...stats } = kept
    all.reviewers[name] = stats
    delete all.reviewers[old]
  }
  return spent
}

// Note in the stats a task, a pause or a drop sent a reviewer at a time,
// by message or by the launch of its agent, with the settings file, read for a launch,
// for whether a task is out and for the reviewer of the agent whose live context it carries,
// and for a pause, for whether it pauses this reviewer alone.
export function noteSentIn(
  all: Stats,
  name: string,
  agent: string | undefined,
  text: string,
  at: number,
  isLaunch: boolean,
  settings: Settings | undefined,
  from?: string,
): void {
  const transplanted =
    isLaunch && from !== undefined && agent !== undefined ? transplantIn(all, name, agent, from, settings) : undefined
  const one = reviewerIn(all, name)
  const [, pauseList] = text.match(PAUSE) ?? []
  if (pauseList !== undefined) {
    const pauseCommits = pauseList.split(/, /)
    const out = tasksOutOf(one)
    // The tasks of just its snapshots, else those whose snapshots are all among them
    const isJust = (task: Task) => isSameSnapshots(task.snapshots, pauseCommits)
    const isNamed = out.some(isJust) ? isJust : (task: Task) => holdsAll(pauseCommits, task.snapshots)
    const named = out.filter(isNamed)
    // A pause or a drop pauses each task out it names, which still counts as a round.
    // The task under way keeps what it ran and spent and when it began to,
    // for its late result and for the task that goes on with it,
    // and the next task out starts then, as on a result.
    const under = out[0]
    if (under !== undefined && isNamed(under)) {
      const clockAt = Math.max(under.at, freeSinceOf(one))
      const spent = spentIn(all, agent)
      const ran = plusTotal(under.start && since(spent, under.start), under.spentBeforePause)
      under.msBeforePause = at - clockAt + (under.msBeforePause ?? 0)
      if (ran !== undefined) under.spentBeforePause = ran
      delete under.start
      under.roundAt ??= clockAt
      one.lastPauseAt = at
      one.freeTotal = spent
      const next = out.find(task => !isNamed(task))
      if (next !== undefined) next.start = spent
    }
    for (const task of named) task.pausedAt = at
    // A paused report leaves this session's count of reports and counts as the one under way,
    // per devRoundCount, once, though the pause goes to every reviewer that holds it,
    // but for a pause of this reviewer while others run, as the round goes on for them
    const entries = settings?.paused === undefined ? (settings?.reviewers ?? []) : []
    const isAlone =
      entries.some(entry => entry.name === name && entry.paused === true) &&
      entries.some(entry => entry.paused !== true)
    const round = all.roundSnapshots ?? []
    const isReport = (task: Task) => task.kind === 'verifying' && isSameSnapshots(task.snapshots, round)
    if (!isAlone && all.roundIsReport === true && round.length > 0 && named.some(isReport)) {
      all.reports = Math.max(0, (all.reports ?? 0) - 1)
      all.roundIsReport = false
      all.pausedReport = round
      // The task sent again, at the same snapshot when nothing changed, then starts the round anew.
      delete all.roundSnapshots
    }
    return
  }
  const [, listed, skill] = text.match(SENT) ?? []
  if (listed === undefined) return
  const snapshots = listed.split(/, /)
  // Each snapshot takes the first line of its commit that no snapshot before it took,
  // and a later line of that form is the task's own text
  const pathOf: Record<string, string> = {}
  for (const [, dir = '', commit = ''] of text.matchAll(PATH)) {
    const i = snapshots.findIndex((one, i) => pathOf[`@${i}`] === undefined && isSameCommit([one], commit))
    if (i >= 0) pathOf[`@${i}`] = dir
  }
  const kind: Kind = skill === 'code-review' ? 'reviewing' : 'verifying'
  const isSame = (task: Task) => task.kind === kind && isSameSnapshots(task.snapshots, snapshots)
  // A task sent by message at a snapshot other than the round's starts a round of this session's.
  // So does a /check-fixes task at the round's snapshot to a reviewer
  // that answered a task of the round and holds no such task,
  // as a report that only declines goes at an unchanged snapshot.
  // A round of /check-fixes is a report, and every round's start ends the fixing of the one before.
  // A task a launch carries, as a reviewer's first, starts none,
  // unless every reviewer holds it, per the poll,
  // and nor does a task the reviewer holds already, as one sent again after a failed run.
  const isHeld = tasksOutOf(one).some(isSame)
  const isNewSnapshot = !isSameSnapshots(all.roundSnapshots ?? [], snapshots)
  // Its result in the round answered this very snapshot, not an earlier one
  // that a report held for it waited on, or came before results kept what they answered,
  // and the task is no report that the others had while this reviewer was paused
  const isReportAgain =
    skill === 'check-fixes' &&
    (one.lastResultAt ?? -1) >= (all.roundAt ?? 0) &&
    !CATCH_UP.test(text) &&
    (one.lastSnapshots === undefined || isSameSnapshots(one.lastSnapshots, snapshots))
  // A send noted late, as a Codex reviewer's after a reload, starts no round before the newest.
  const isLate = at < (all.roundAt ?? 0)
  // Nor does a paused task sent again at its own snapshot, as a /code-review that goes on there
  // while the others may be rounds ahead, and it leaves the newest snapshot sent as it is,
  // but for a report that a pause of the review took back, which starts its round anew.
  const isGoingOn =
    (kind === 'reviewing' || all.roundSnapshots !== undefined) &&
    one.tasks.some(task => task.pausedAt !== undefined && isSame(task))
  if ((isNewSnapshot || isReportAgain) && !isLaunch && !isHeld && !isLate && !isGoingOn) {
    startRound(all, snapshots, at, skill === 'check-fixes')
  }
  // A launch on a full review with no task out, as an added reviewer's,
  // ends the fixing of the round before, as a round's start does, but counts no report,
  // and a launch on a check, as an adopted or a warm reviewer's, ends nothing,
  // as it comes while this session fixes, nor does one noted late, after a result it came before.
  if (isLaunch && kind === 'reviewing' && at >= (all.firstResultAt ?? 0) && !isTaskOutIn(all, settings)) {
    endFixing(all, at)
  }
  if (at >= (all.lastTask?.at ?? 0) && !isHeld && !isGoingOn) all.lastTask = { snapshots, at, pathOf }
  if (!isHeld) {
    one.startedAt ??= at
    // A task sent while the reviewer holds paused tasks, a launch's too, goes on with all of them,
    // as those tasks sent again, in the round they count as already, and as the newest task sent,
    // each of them and those they went on with keeping its own record;
    // another starts a round of its own.
    // The first task out has its round's totals start now,
    // a launch's where the new agent's tree stands, with the old agent's tree it takes in,
    // or when the reviewer was last freed of the task under way,
    // unless it is idle, before its first task or since a result that left it no task out,
    // as what it spent since then went on that task, which it goes on with,
    // but for a launch that takes in no tree.
    const isFirst = tasksOutOf(one).length === 0
    const isWaking = wokeAtOf(one) === undefined
    const paused = one.tasks.filter(task => task.pausedAt !== undefined)
    if (paused.length === 0) one.rounds += 1
    else one.tasks = one.tasks.filter(task => task.pausedAt === undefined)
    const taken = paused.flatMap(({ taken: more = [], ...task }) => [task, ...more])
    const free = !isWaking && (!isLaunch || transplanted !== undefined) ? one.freeTotal : undefined
    const start = free ?? (isLaunch ? (transplanted ?? { ...NONE }) : spentIn(all, agent))
    one.tasks.push({ snapshots, kind, at, ...(isFirst && { start }), ...(taken.length > 0 && { taken }) })
  }
}

// Where a reviewer's quiet watch counts from: the start of its task under way,
// as `describe` times it, or undefined with none out or no review known.
async function floorOf($: EngineInterface, name: string): Promise<number | undefined> {
  const path = await read($, review)
  if (path === '') return undefined
  const one = (await statsOf($, path)).reviewers[name]
  const under = tasksOutOf(one)[0]
  return under === undefined ? undefined : Math.max(under.at, freeSinceOf(one))
}

// Start a reviewer's quiet watch anew once a send has moved where it counts from,
// as a task to one with none out or the pause of the task under way does,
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

// Note a task, a pause, a drop or another message that goes to a reviewer,
// by message or by the launch of its agent:
// a nudge starts its nudging, unless one it has not answered has,
// and a task, a pause or a drop ends it.
async function noteTo(
  $: EngineInterface,
  to: { name: string; agent?: string },
  text: string,
  at: number,
  isLaunch = false,
  from?: string,
): Promise<void> {
  const before = await floorOf($, to.name)
  await noteSent($, to.name, to.agent, text, at, isLaunch, from)
  if (NUDGE.test(text)) await update($, nudged, all => (all[to.name] === undefined ? { ...all, [to.name]: at } : all))
  if (SENT.test(text) || PAUSE.test(text)) {
    await unnudge($, to.name)
    await unquiet($, to.name, before)
  }
}

// Return a report from its result line on, or undefined when it gives no result.
// The line opens the report, or follows a warning the engine put before it,
// there only as the rules give it, maybe in marks,
// as a report may name a result further on that it is not.
function resultIn(report: string): string | undefined {
  const lines = report.trim().split('\n')
  const later = lines.slice(1, 5).findIndex(line => EXACT_RESULT_LINE.test(line.trim()))
  const at = RESULT_LINE.test(lines[0]?.trim() ?? '') ? 0 : later >= 0 ? later + 1 : -1
  return at < 0 ? undefined : lines.slice(at).join('\n').trim()
}

// What stands for the agent ID of a Codex reviewer, which is no agent of this session
function codexAgent(name: string): string {
  return `codex:${name}`
}

// The logs of the Codex reviewers, by path: each one's stamp as last read, the state it told,
// and how many of its lines the stats then held as noted
const codexLogs = new Map<string, { stamp: string; status: Reviewer['status']; logged: number }>()

// Note what the log of a Codex reviewer, which the codex-reviewer script writes, tells
// past the lines noted before, as the hooks note the messages and the turns of the others,
// and when Codex last did anything, by its events file or the start of its run,
// as a run stuck before its first event writes none, and return the reviewer's state:
// busy while a run is under way, failed once the last one failed, and idle otherwise.
// The log is read again once it changes, while a look at it fails, as nothing then tells,
// and once the stats hold other lines as noted, as stats read anew from their file do.
// A task it notes may start a round of this session's, with the review's reviewers given,
// before a later line ends that task.
async function noteCodex(
  $: EngineInterface,
  path: string,
  name: string,
  reviewers: { name: string; paused?: boolean }[],
): Promise<Reviewer['status']> {
  const agent = codexAgent(name)
  const base = `${path.replace(/\.review$/, '')}.${name}`
  const events = await statOf($, `${base}.codex-events.jsonl`)
  const noteActiveAt = (all: Stats, at: number) => {
    const one = agentIn(all, agent)
    one.activeAt = Math.max(one.activeAt ?? 0, at)
  }
  if (events) noteActiveAt(await statsOf($, path), Math.floor(events.mtimeMs))
  const file = `${base}.codex.jsonl`
  const stamp = await stampOf($, file)
  const known = codexLogs.get(file)
  const from = reviewerIn(await statsOf($, path), name).logged ?? 0
  if (stamp !== 'failed' && known?.stamp === stamp && known.logged === from) return known.status
  const text = await textOf($, file)
  if (typeof text !== 'string') return known?.status ?? 'idle'
  // The last piece is empty, or a line still being written
  const lines = text.split('\n').slice(0, -1).map(codexLineOf)
  const launch = lines.findIndex(line => line.type === 'sent')
  for (const [i, { type, at, text: said, input, output }] of lines.entries()) {
    if (i < from) continue
    const all = await statsOf($, path)
    // Before what follows writes the stats, so that no line is noted twice
    reviewerIn(all, name).logged = i + 1
    if (type === 'sent') {
      await noteTo($, { name, agent }, said, at, i === launch)
      startLaunchedRound(all, reviewers)
    }
    if (type === 'started') noteActiveAt(all, at)
    if (type === 'usage') Object.assign(agentIn(all, agent), { parent: '', input, output })
    // Any end of its run ends its nudging, as a turn's does
    if (type === 'result' || type === 'failed' || type === 'stopped') await unnudge($, name)
    const result = type === 'result' ? resultIn(said) : undefined
    if (result !== undefined) await noteResult($, name, agent, result, at)
    keepStats($)
  }
  const last = lines.filter(line => /^(?:started|result|failed|stopped)$/.test(line.type)).at(-1)?.type
  const status = last === 'started' ? 'busy' : last === 'failed' ? 'failed' : 'idle'
  codexLogs.set(file, { stamp, status, logged: Math.max(from, lines.length) })
  return status
}

// Return a line of a Codex reviewer's log, with nothing in place of what it lacks.
function codexLineOf(text: string): { type: string; at: number; text: string; input: number; output: number } {
  let line: unknown
  try {
    line = JSON.parse(text)
  } catch {
    line = undefined
  }
  const { type, at, text: said, input, output } = isRecord(line) ? line : {}
  const numberOf = (value: unknown) => (typeof value === 'number' ? value : 0)
  const stringOf = (value: unknown) => (typeof value === 'string' ? value : '')
  return {
    type: stringOf(type),
    at: numberOf(at),
    text: stringOf(said),
    input: numberOf(input),
    output: numberOf(output),
  }
}

// What the usage limits' notices read and write:
// the store's keys, a notice to this session, which resolves to whether it entered,
// a line for the debug log, the time, the windows whose notice is on its way,
// when a window's notice that did not enter may go again,
// and what the last notice of Codex's limit told, the end of the week it was sent in,
// and when a check first found that it had entered
export type LimitIo = {
  get: (key: string) => Promise<unknown>
  set: (key: string, value: string) => Promise<void>
  submit: (text: string) => Promise<boolean>
  log: (line: string) => void
  now: () => Promise<number>
  telling: Set<string>
  retryAt: Map<string, number>
  codexTold?: { what: string; end: number; at?: number }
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

// The hour a window of Claude's plan resets on,
// as the plan resets it on the hour, and readings may give that up to a second apart
const hourOf = (window: { resetsAt?: number }) =>
  window.resetsAt === undefined ? '' : String(Math.round(window.resetsAt / HOUR_MS))

// A time down to its second, in UTC, as `2026-12-31T16:15:00Z`
const secondOf = (time: number) => new Date(time).toISOString().replace(/\.\d+Z$/, 'Z')

// Send a usage limit's notice of a kind to this session,
// which may go again RETRY_MS later when it does not enter,
// and store each key's value once it enters, unless the review ended meanwhile,
// as its end forgot its keys, so that a later review of the file starts with none of them.
// Return whether it entered.
async function sendLimit(
  io: LimitIo,
  path: string,
  kind: string,
  text: string,
  sets: [string, string][],
): Promise<boolean> {
  io.telling.add(kind)
  const ending = endings.get(path) ?? 0
  try {
    if (!(await io.submit(text))) {
      io.retryAt.set(kind, (await io.now()) + RETRY_MS)
      return false
    }
    if ((endings.get(path) ?? 0) === ending) {
      for (const [storeKey, key] of sets) await io.set(storeKey, key)
    }
    return true
  } catch (error) {
    io.log(String(error))
    io.retryAt.set(kind, (await io.now()) + RETRY_MS)
    return false
  } finally {
    io.telling.delete(kind)
  }
}

// Tell this session once a window of the plan's usage reaches its share in the settings file,
// as the autoreview skill pauses the review then:
// once per window, its reset and its share,
// kept in the store by the review file for a reload,
// and for the session the conversation goes on in under a new ID,
// so that a resume the user asks for holds
// until the window starts anew or the share changes,
// as a share that changed while the review runs, or is paused at the other window's limit,
// forgets the notice told at the one before.
// While the user has the review paused, as at a limit whose window has autoresume off,
// keep the window's notice as told without telling it,
// so that the user's resume holds alike,
// and keep its key as kept in that pause until the review runs again;
// while it is paused at a window's limit, tell the other window's all the same,
// as the skill then pauses it at that limit instead.
// Keep with each notice, once it enters, which pause it took the place of, if any:
// the one the settings file names, else the other window's,
// while its notice is on its way, or entered with no pause in the settings file since,
// as this session writes the pause only once the notice's turn runs.
// The link ends at this session's first write of the settings file with a pause in it,
// or once a poll finds the review paused.
// Once the window whose limit paused the review starts anew,
// or the user raised the file's limit above the window's usage,
// or took it out, which needs no reading of the window,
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
// Return the notices on their way, which settle once each entered or did not.
export async function checkLimits(
  io: LimitIo,
  file: LimitFile,
  windows: Usage['windows'],
  now: number,
): Promise<Promise<boolean>[]> {
  // The notices on their way
  const onTheirWay: Promise<boolean>[] = []
  const tell = (kind: string, text: string, sets: [string, string][]) =>
    void onTheirWay.push(sendLimit(io, file.path, kind, text, sets))
  // A notice that entered counts as on its way to the settings file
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
  const limits = [
    { kind: 'seven_day', limit: file.weekLimit, name: 'weekly' },
    { kind: 'five_hour', limit: file.fiveHourLimit, name: '5-hour' },
  ].map(one => ({ ...one, toldKey: `${one.kind}LimitTold:${file.path}` }))
  // A notice kept in a pause counts no more once the review runs again,
  // nor does one told at a share other than the limit now,
  // which a pause at the other window's limit leaves no use for either
  for (const { kind, limit, toldKey } of limits) {
    const keptKey = `${kind}KeptPaused:${file.path}`
    const kept = file.isPaused ? undefined : await io.get(keptKey)
    if (typeof kept === 'string' && kept !== '') {
      await io.set(keptKey, '')
    }
    if (file.isPaused && (file.pausedWindow ?? kind) === kind) continue
    const told = await io.get(toldKey)
    if (typeof told === 'string' && told !== '' && told.split(':')[0] !== String(limit)) {
      await io.set(toldKey, '')
    }
  }
  // Each window with a reading,
  // and the one at whose limit the review is paused once that limit is off, by an empty reading
  // when it has none, as that pause then lifts whatever the usage
  const limited = limits.flatMap(one => {
    const isLifted = one.limit === undefined && one.kind === file.pausedWindow
    const window =
      windows.find(reading => reading.kind === one.kind) ??
      (isLifted ? { kind: one.kind, percentUsed: 0 } : undefined)
    if (window === undefined) return []
    const hasReset = window.resetsAt !== undefined && window.resetsAt <= now
    const isReached = one.limit !== undefined && !hasReset && window.percentUsed >= one.limit
    return [{ ...one, window, hasReset, isReached }]
  })
  const pauseText = ({ name, limit, window }: (typeof limited)[number]) =>
    pauseNotice(
      name,
      window.percentUsed,
      limit ?? 0,
      window.resetsAt === undefined ? undefined : secondOf(window.resetsAt),
    )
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
      const isOff = limit === undefined
      const isNewWindow = !isOff && (hasReset || hourOf(window) !== toldHour)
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

// What the limit of the plan that Codex runs on goes by of the review:
// some of what LimitFile gives, the share of that plan's weekly usage that pauses its reviewers,
// whether that pause lifts by itself, and every reviewer
export type CodexLimitFile = Pick<LimitFile, 'path' | 'isPaused'> & {
  codexLimit?: number
  autoresume: { codex: boolean }
  settingsReviewers: {
    name: string
    isCodex?: boolean
    paused?: boolean
    isAtLimit?: boolean
    limitEnd?: string
  }[]
}

// Tell this session, by the settings file and the weekly usage of the plan that Codex runs on,
// which Codex reviewers to pause at the limit of that usage, or to have go on,
// per the autoreview skill:
// while the usage is at the limit, each one that runs, unless the user resumed it past the limit,
// and with autoresume on for it, while the usage is under the limit, or there is none,
// each one paused at it.
// A pause's notice gives until when the limit holds, which is the end of the week.
// This session keeps it as the reviewer's `limitEnd` until the share changes
// or that pause lifts by itself,
// so one that runs with the end of this week was resumed past the limit in it.
// Readings may give one week's end a few seconds apart.
// A week that has ended counts as unused until a reading of the next one, as in the Cockpit.
// While the review is paused, or a notice is on its way or waits to go again, tell nothing.
// Tell the same again only an hour after a check first found that it had entered,
// should it still be due, but at once when it was not due meanwhile,
// and a pause also in a new week.
// Return the notice on its way, if any, as checkLimits does.
export async function checkCodexLimit(
  io: LimitIo,
  file: CodexLimitFile,
  week: CodexUsage | null,
  now: number,
): Promise<Promise<void>[]> {
  const kind = 'codex'
  const { path, codexLimit: limit } = file
  const hasReset = week !== null && week.resetsAt <= now
  const used = hasReset ? 0 : (week?.percentUsed ?? 0)
  const isReached = limit !== undefined && week !== null && !hasReset && used >= limit
  const isUnder = limit === undefined || (week !== null && used < limit)
  const weekEnd = week?.resetsAt ?? NaN
  const isThisWeek = (end: number) => Math.abs(weekEnd - end) < 60000
  const due = file.settingsReviewers.filter(
    one =>
      one.isCodex === true &&
      (isReached
        ? one.paused !== true && !isThisWeek(Date.parse(one.limitEnd ?? ''))
        : isUnder && file.autoresume.codex && one.isAtLimit === true),
  )
  const names = due.map(one => one.name).sort().join(', ')
  const what = `${path} ${endings.get(path) ?? 0} ${isReached ? 'pause' : 'go on'} ${limit} ${names}`
  const isOnItsWay = io.telling.has(kind)
  const told = io.codexTold
  if (told?.what !== what || (isReached && !isThisWeek(told.end))) delete io.codexTold
  else if (!isOnItsWay) told.at ??= now
  const isHeld = file.isPaused || isOnItsWay || now < (io.retryAt.get(kind) ?? 0)
  if (due.length === 0 || isHeld || now < (io.codexTold?.at ?? -Infinity) + HOUR_MS) return []
  const text = isReached
    ? codexPauseNotice(used, limit, names, secondOf(weekEnd))
    : codexResumeNotice(used, limit, names)
  io.codexTold = { what, end: weekEnd }
  const tell = async () => {
    if (!(await sendLimit(io, path, kind, text, []))) delete io.codexTold
  }
  return [tell()]
}

// Return since when the time in a reviewer's row runs, if it does:
// by its round's clock, or while it is busy with no task out,
// since the newest message of its talk, or since it began to finish,
// as the last round's time beside that state would read as the state's own
const runsSince = (one: Reviewer): number | undefined => one.roundSince ?? one.since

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

// Return a reviewer's counts of its last result's new findings by severity,
// with the unrated ones of the IDs given counted under the severities the review file gives them,
// once it gives each of them one, as the fixing session assesses them,
// else as they are, so that its row shows counts only when all are known
export function assessedIn(
  counts: Record<string, number>,
  unrated: string[] | undefined,
  ratedAs: Record<string, string> | undefined,
): Record<string, number> {
  const severities = (unrated ?? []).map(id => ratedAs?.[id])
  if (severities.length === 0 || severities.length !== counts.unrated) return counts
  const { unrated: _, ...rated } = counts
  for (const severity of severities) {
    if (severity === undefined) return counts
    rated[severity] = (rated[severity] ?? 0) + 1
  }
  return rated
}

// Return a result's new findings of the reviewer of a letter by severity,
// those of its letter numbered past its last finding, and the IDs of those counted as unrated,
// the number of its last finding with the result's,
// and how many findings the result gives, of any letter or none,
// a heading with no letter counting only with a severity, as one without may number a section,
// each finding once however often the result heads it,
// but for those of the numbers given as questions, which wait on the user, not on this session
export function newFindingsOf(
  body: string,
  lastFinding: number | undefined,
  own: string | undefined,
  questions: ReadonlySet<string> = new Set(),
): { found: Record<string, number>; unrated: string[]; last: number | undefined; given: number } {
  const found: Record<string, number> = {}
  const unrated: string[] = []
  let last = lastFinding
  const plain = unfenced(body)
  const headings = [...plain.matchAll(RESULT_HEADING)]
  const ids = new Map(
    headings.map(([, id, letter, number, heading = ''], i) => [
      id,
      {
        letter,
        number,
        severity: ratingOf(heading, fieldsAt(plain, headings, i)).severity,
      },
    ]),
  )
  for (const [id, { letter = '', number: digits, severity }] of ids) {
    // An outside finding's label belongs to no reviewer
    if (letter.length > 1) continue
    const number = Number(digits)
    if (letter !== own) continue
    // A new finding with no severity of the list,
    // in its `- Severity:` field or at its heading's end, counts as unrated
    if (number > (lastFinding ?? 0)) {
      found[severity ?? 'unrated'] = (found[severity ?? 'unrated'] ?? 0) + 1
      if (severity === undefined && id !== undefined) unrated.push(id)
    }
    last = Math.max(last ?? 0, number)
  }
  const given = [...ids].filter(
    ([id, { letter, severity }]) => !questions.has(id ?? '') && (letter !== '' || severity !== undefined),
  ).length
  return { found, unrated, last, given }
}

// Return the findings that a review file's text gives the status question,
// those with no letter in their IDs too.
function questionsIn(text: string): Set<string> {
  const plain = unfenced(text)
  const findings = [...plain.matchAll(NUMBERED)]
  const questions = findings.filter((_, i) => statusOf(fieldsAt(plain, findings, i)) === 'question')
  return new Set(questions.map(one => one[1] ?? ''))
}

// Note a reviewer's result as its turn hands it back to this session:
// it ends the oldest task, out or paused, whose snapshots its first line names,
// with the tasks out before it when it is out,
// else counts in the round of a task that went on with the paused task of those snapshots,
// and gives as new findings those of its own letter numbered past its last finding,
// which every result moves on, whether or not it ends a task.
async function noteResult(
  $: EngineInterface,
  name: string,
  agent: string | undefined,
  body: string,
  at: number,
): Promise<void> {
  const path = await reviewNow($, { kind: 'result', name, agent, text: body, at })
  if (path === undefined) return
  const all = await statsOf($, path)
  // The findings that the review file gives the status question,
  // else, while it does not read, those it gave at its last read that worked
  const text = await textOf($, path)
  if (text !== null) await update($, questionsRead, () => ({ path, ids: [...questionsIn(text ?? '')] }))
  const kept = await read($, questionsRead)
  const questions = new Set(kept?.path === path ? kept.ids : [])
  noteResultIn(all, name, agent, body, at, (await settingsAt($, path))?.paused !== undefined, questions)
  await writeStats($)
}

// Note in the stats a reviewer's result at a time, as noteResult does,
// with whether the review is paused, which keeps a result from starting its round's fixing,
// and the findings that wait on the user as questions, which start none either.
export function noteResultIn(
  all: Stats,
  name: string,
  agent: string | undefined,
  body: string,
  at: number,
  isPaused: boolean,
  questions: ReadonlySet<string> = new Set(),
): void {
  const one = reviewerIn(all, name)
  const first = body.split('\n')[0] ?? ''
  const commits = first.match(new RegExp(COMMIT, 'g')) ?? []
  // The commits it names that a task holds, or a paused task that one went on with:
  // it answers the oldest task, out or paused, of just those snapshots,
  // else it is the late result of a paused task of just those that one went on with,
  // else it answers the oldest that holds all of them,
  // else it is the late result of a paused task that one went on with and that holds all of them,
  // as in a review of several repositories
  // the two may share the snapshot of a repository that did not change,
  // else it answers the task that holds the most of them
  const named = commits.filter(commit => one.tasks.flatMap(recordsOf).some(task => holds(task, commit)))
  const isAllOf = (task: Task) => named.length > 0 && holdsAll(task.snapshots, named)
  const isExact = (task: Task) => isSameSnapshots(task.snapshots, commits)
  const exact = one.tasks.findIndex(isExact)
  const isExactLate = exact < 0 && one.tasks.some(task => task.taken?.some(isExact) === true)
  let i = exact >= 0 || isExactLate ? exact : one.tasks.findIndex(isAllOf)
  const isLate = i < 0 && (isExactLate || one.tasks.some(task => task.taken?.some(isAllOf) === true))
  if (i < 0 && !isLate) {
    const counts = one.tasks.map(task => heldOf(task.snapshots, named))
    const most = Math.max(0, ...counts)
    i = most > 0 ? counts.lastIndexOf(most) : -1
  }
  const own = NAME.test(name) ? name.slice(-1).toUpperCase() : undefined
  const { found, unrated, last, given } = newFindingsOf(body, one.lastFinding, own, questions)
  if (last !== undefined) one.lastFinding = last
  const answered = one.tasks[i]
  // A late result of a paused task that a task sent went on with,
  // as one that comes once the user resumed,
  // counts in the round of the task that went on with it, without ending that task
  const isFor = (task: Task) =>
    isExactLate ? isExact(task) : isLate ? isAllOf(task) : commits.some(commit => holds(task, commit))
  const holder = answered ?? one.tasks.find(task => task.taken?.some(isFor) === true)
  if (holder === undefined) return
  const done = answered ?? holder.taken?.find(isFor) ?? holder
  const freeSince = freeSinceOf(one)
  const totals = spentIn(all, agent)
  const out = tasksOutOf(one)
  if (done.pausedAt !== undefined) {
    // A result of a paused task, which the reviewer finished before the pause or drop reached it,
    // shows that the reviewer was on it till then, as it works one task at a time, in order,
    // since the latest of the pauses of it and of the tasks sent before it, each once it ran,
    // and when the reviewer last woke, else its last result.
    // So it ran that time, the runs of the tasks sent after it that began since then were its run,
    // and it spent what they spent
    // and what the reviewer's tree spent since the start of the task under way,
    // the totals from which its round's spending counts on,
    // else since the reviewer was last freed of the task under way,
    // and the task under way starts now.
    const records = one.tasks.flatMap(recordsOf)
    const before = records.filter(task => task.at <= done.at && task.msBeforePause !== undefined)
    const woke = wokeAtOf(one) ?? one.lastResultAt ?? 0
    const from = Math.max(woke, ...before.map(task => task.pausedAt ?? 0))
    const later = records.filter(task => task.at > done.at && (task.roundAt ?? -Infinity) >= from)
    const mark = out[0]?.start ?? one.freeTotal
    const spent = plusTotal(mark && since(totals, mark), spentBeforePausesOf([done, ...later]))
    done.msBeforePause = at - from + (done.msBeforePause ?? 0)
    if (spent !== undefined) done.spentBeforePause = spent
    done.roundAt ??= from
    for (const task of later) {
      delete task.roundAt
      delete task.msBeforePause
      delete task.spentBeforePause
    }
    if (out[0] !== undefined) out[0].start = totals
  }
  one.lastResultAt = at
  one.freeTotal = totals
  one.lastLeft = given
  // The round's first result that gives a finding that is no question,
  // even one that answers an earlier round's task,
  // starts its fixing, unless the review is paused, which ended the round's fixing,
  // or the result came before the round, as one noted late from a Codex reviewer's log
  if (!isPaused && at >= (all.roundAt ?? 0) && one.lastLeft > 0 && all.firstResultAt === undefined) {
    all.firstResultAt = at
  }
  if (answered === undefined) {
    // Its run and its new findings count in the round of the task that went on with it,
    // at that task's result
    one.lastSnapshots = done.snapshots
    done.lateFound = bothFound({ found, unrated }, done.lateFound)
    return
  }
  if (one.lastRoundMs !== undefined) one.prevRoundMs = one.lastRoundMs
  one.lastSnapshots = answered.snapshots
  // The tasks it ends,
  // whose rounds count the runs and late results of the paused tasks they went on with
  const ended = answered.pausedAt !== undefined ? [answered] : out.slice(0, out.indexOf(answered) + 1)
  const records = ended.flatMap(recordsOf)
  if (answered.pausedAt !== undefined) {
    // A result for a paused task ends that task's round,
    // which holds what it and the paused tasks it went on with ran and spent, as above
    one.lastRoundMs = ranMsOf(records)
    const spent = spentBeforePausesOf(records)
    if (spent !== undefined) one.lastRoundTotal = spent
    else delete one.lastRoundTotal
    one.tasks.splice(i, 1)
    // A late result of a paused report, a check rather than a first review at its snapshots,
    // gives this session's count the report back, once, unless a round has started since,
    // as its start takes the paused report out
    const back = all.pausedReport
    if (back !== undefined && answered.kind === 'verifying' && isSameSnapshots(answered.snapshots, back)) {
      all.reports = (all.reports ?? 0) + 1
      all.roundIsReport = true
      all.roundSnapshots = back
      delete all.pausedReport
    }
  } else {
    // It ends the task under way and every task out up to the one it answers.
    // The round ran from when its clock started, as the pane shows it, to the result,
    // after what those tasks and the paused tasks they went on with ran before.
    const under = out[0] ?? answered
    one.lastRoundMs = at - Math.max(under.at, freeSince) + ranMsOf(records)
    // What the round spent, and where the next one starts
    const spent = plusTotal(under.start && since(totals, under.start), spentBeforePausesOf(records))
    if (spent !== undefined) one.lastRoundTotal = spent
    else delete one.lastRoundTotal
    one.tasks = one.tasks.filter(task => !ended.includes(task))
    const next = tasksOutOf(one)[0]
    if (next !== undefined) next.start = totals
  }
  one.totalMs = (one.totalMs ?? 0) + one.lastRoundMs
  const counted = records.reduce((sum, task) => bothFound(sum, task.lateFound), { found, unrated })
  one.lastSeverities = counted.found
  if (counted.unrated.length > 0) one.lastUnrated = counted.unrated
  else delete one.lastUnrated
}

export const register: Register = on => {
  // Ask for the reviewers now, once the session has started.
  let pollNow: () => Promise<void> = async () => {}
  // Forget the cached trees of the work, as on a snapshot run,
  // so that the next poll builds them again
  let forgetTrees: () => void = () => {}
  // Poll fast until then, in milliseconds since the epoch, after a launch or a message.
  let fastUntil = 0

  // Keep in the stats file what the turns, the responses and the tools
  // of every agent of this session do while its review is known,
  // so that each reviewer's tree of agents counts its own, and DEV the rest.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    if (e.agentId === undefined) {
      isInTurn = true
      mainTurn = e.turnId
      isWaitingInTurn = false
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
    if (await noteActive($, e.agentId)) keepStats($)
    return started
  })
  // A wait of the main loop's on the user within a turn, as on its permission prompt or a dialog,
  // is no fixing: it ends the turn's fixing as the turn's end does,
  // and its end starts the fixing anew as a turn's start does, per noteWait.
  // A turn that ends while it waits counts nothing more, as its start is dropped.
  // A reviewer's permission prompt, which shows in this session, holds no fixing.
  const noted = (changed: boolean) => {
    if (changed) void pollNow()
  }
  on('session.state', async ($, e, next) => {
    const echoed = await next(e)
    const now = e.status === 'waiting' ? (e.waitingFor ?? '') : undefined
    if (now !== waitingFor) isWorkedThrough = false
    waitingFor = now
    noted(await noteWait($))
    return echoed
  })
  // Add each response's tokens to its agent's figures, or the main loop's,
  // which take its model from it, and each agent's cost rise to its own, per shareCost.
  on('turn.step', async function* ($, e, next) {
    // A step that starts while the session waits on the user
    // can show that the wait is not the main loop's, per isAloneWaitedOn,
    // so a fixing that the wait held goes on from the wait's start, as if it never stopped,
    // but for the main loop's own wait within it, per fixFrom,
    // and one that the wait has not held yet, as while its time is read, goes on.
    // A permission prompt is the main loop's own only while `asking` holds a call,
    // so a step leaves it as it is.
    if (isAloneWaitedOn(e.agentId) && waitingFor !== undefined && waitingFor !== 'permission prompt') {
      isWorkedThrough = true
      const waitAt = fixFrom(settledAt)
      if (isWaitingInTurn && waitAt !== undefined) {
        await fixAgain($, waitAt)
        void pollNow()
      }
    }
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
    keepStats($)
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
      keepStats($)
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
  // and any ends its nudging,
  // as it answers a nudge once it goes on or has stopped its background runs.
  on('turn.complete', async ($, e, next) => {
    // The turn's start and whether it is noted, before a queued turn's start can replace them
    const startedAt = turnStartedAt
    const wasNoted = isTurnNoted
    // Before anything that may throw or wait, so that the turn's end always shows,
    // and no queued turn that starts meanwhile is taken for ended
    if (e.agentId === undefined) {
      isInTurn = false
      isWaitingInTurn = false
      // No call of a turn's outlives it
      asking.clear()
      turnEndedAt = await $.clock.now().catch(() => undefined)
    }
    const endedAt = turnEndedAt
    const ended = await next(e)
    const all = await noteActive($, e.agentId)
    if (all !== undefined) {
      if (e.agentId === undefined) devIn(all).ms += e.durationMs
      keepStats($, true)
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
      const result = resultIn(handedBack ?? e.answer)
      // A run that an error or an interrupt ended gave no result,
      // but for a report it handed back first
      const isEnded = e.reason === 'error' || e.reason === 'aborted'
      if (agent !== undefined && isEnded && handedBack === undefined) failedRuns.add(agent)
      else if (agent !== undefined) failedRuns.delete(agent)
      if (result !== undefined && (handedBack !== undefined || !isEnded)) {
        await noteResult($, one.name, agent, result, await $.clock.now())
      }
      void pollNow()
    }
    return ended
  })
  // Keep each call that the main loop waits on whose permission check asks the user,
  // until it runs or ends, to tell its permission prompt from a reviewer's,
  // and note each change to that, as its prompt may come or go while a reviewer's shows,
  // which no change of the session's state shows.
  // While auto mode's classifier judges the call, no prompt waits on it,
  // nor once the main loop no longer waits on the subagent that made it, per leaveForeground.
  on('tool.check', async ($, e, next) => {
    const checked = await next(e)
    if (isMainLoops(e.agentId) && e.tool_use_id !== undefined && checked.decision === 'ask') {
      asking.set(e.tool_use_id, e.agentId)
      void noteWait($).then(noted)
    }
    return checked
  })
  // A call that auto mode's classifier judges leaves `asking` with no settle, as no prompt held it,
  // and the last one ends the span of the main loop's waits at the last settle in it,
  // per endAsking, unless a settle still reads the clock, which then ends it
  on('tool.judge', async ($, e, next) => {
    if (!isMainLoops(e.agentId)) return next(e)
    if (asking.delete(e.tool_use_id)) {
      if (asking.size === 0 && settling === 0) endAsking()
      void noteWait($).then(noted)
    }
    const judged = await next(e)
    if (judged.decision === 'ask') {
      asking.set(e.tool_use_id, e.agentId)
      void noteWait($).then(noted)
    }
    return judged
  })
  on('tool.run', async ($, e, next) => {
    if (settle($, e.tool_use_id)) void noteWait($).then(noted)
    return next(e)
  })
  // Note when an agent starts and ends a tool, as a long one shows nothing else done meanwhile,
  // and when a call that the main loop waits on ends, as on a refusal,
  // which settles its permission check, or an Agent call ends, per leaveForeground.
  on('tool.call', async ($, e, next) => {
    const loop = e.agentId ?? ''
    running.set(loop, (running.get(loop) ?? new Set()).add(e.tool_use_id))
    try {
      if (e.agentId === undefined) return await next(e)
      await noteActive($, e.agentId)
      const ran = await next(e)
      if (await noteActive($, e.agentId)) keepStats($)
      return ran
    } finally {
      const calls = running.get(loop)
      calls?.delete(e.tool_use_id)
      if (calls?.size === 0) running.delete(loop)
      const isSettled = settle($, e.tool_use_id)
      if (leaveForeground($, e.tool_use_id) || isSettled) void noteWait($).then(noted)
    }
  })
  // A question of the main loop's with the AskUserQuestion tool that the user answers,
  // in the turn whose launch of a reviewer the renderer refusal refused,
  // lets the turn's later launches through, as the user has answered whether to switch first;
  // one the user dismisses ends in an error
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const answered = await next(e)
    const isAnswered = answered.deny === undefined && answered.isError !== true
    const turn = mainTurn ?? ''
    if (e.agentId === undefined && isAnswered && (await read($, rendererRefusedIn)) === turn) {
      await update($, rendererRefusedIn, () => `${turn} answered`)
    }
    return answered
  })
  // Keep the agent that spawned each new agent, '' for the main loop,
  // so that what an agent spends counts for the tree it is in.
  // A spawn of the main loop's whose description is a reviewer's name launches it,
  // with its first task after the rules in its prompt, which may name the review,
  // and for an adopted reviewer, the line that gives it an old agent's live context,
  // whose tree and stats it takes over, per transplantIn.
  on('agent.spawn', async ($, e, next) => {
    const isLaunch = e.resume === undefined && e.parentAgentId === undefined && NAME.test(e.description)
    // Outside the fullscreen renderer, refuse the session's first launch of a reviewer,
    // and every other in the same turn until the user answers in it, per the AskUserQuestion hook,
    // while no agent of the session runs,
    // so that the user may switch to it first,
    // as Claude Code refuses /tui while an agent runs, and the panes work only there.
    if (isLaunch && fullscreen === false) {
      const refusedIn = await read($, rendererRefusedIn)
      const turn = mainTurn ?? ''
      const agents = await $.agent.list().catch(() => [])
      const isAnyRunning = agents.some(one => LIVE.includes(one.status))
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
    if (e.cwd === undefined && isLaunch) {
      const at = await worktreeFor($, e.description, e.prompt)
      if ('deny' in at) return at
      cwd = at.cwd
    }
    const spawned = await next(cwd === undefined ? e : { ...e, cwd })
    // A loop waits on a subagent it starts in the foreground until the Agent call ends,
    // but on no workflow agent, as its Workflow call ends once it launches the run
    if (spawned.agentId !== undefined && !e.background && e.tool_use_id !== '' && e.workflow === undefined) {
      foreground.set(spawned.agentId, { call: e.tool_use_id, ...(e.parentAgentId !== undefined && { parent: e.parentAgentId }) })
    }
    if (spawned.deny !== undefined || spawned.agentId === undefined || e.resume !== undefined) return spawned
    const agent = spawned.agentId
    if (isLaunch) await learnReview($, e.prompt)
    const path = await read($, review)
    if (path !== '') {
      agentIn(await statsOf($, path), agent).parent = e.parentAgentId ?? ''
      keepStats($)
    }
    if (isLaunch) {
      const i = e.prompt.search(FIRST_TASK)
      const at = await $.clock.now()
      const from = TRANSPLANT.exec(e.prompt)?.[2]
      if (i >= 0) await noteTo($, { name: e.description, agent }, e.prompt.slice(i), at, true, from)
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
    const usd = (await within($, $.session.usage()))?.cost?.usd
    lastCost ??= usd
    for (const one of (await within($, $.agent.list())) ?? []) {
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

    // What this session's review tells,
    // read again whenever its settings file or review file changes:
    // the review file's path, the reviewers, as the settings file gives them,
    // the count of the review file's findings by status and letter or label,
    // whether the review is paused, and at which window's limit,
    // the shares of the weekly and 5-hour usage at which it pauses,
    // and that of Codex's weekly usage at which the Codex reviewers do,
    // for which of these such a pause lifts by itself,
    // and the snapshots of a change with nothing new to review
    type Parsed = {
      path: string
      settingsReviewers: {
        name: string
        agent?: string
        startedAt?: number
        effort?: string
        model?: string
        // Whether it is paused while the others go on, and whether by the limit of Codex's plan,
        // and until when that limit held at the last such pause
        paused?: boolean
        isAtLimit?: boolean
        limitEnd?: string
        // Whether it is a Codex reviewer, which noteCodex follows by its log
        isCodex?: boolean
      }[]
      // The counts of the review file's findings, none while it has not read
      statuses?: Record<string, Record<string, number>>
      severities?: Record<string, Record<string, number>>
      categories?: Record<string, Record<string, number>>
      uncounted?: string[]
      ratedAs?: Record<string, string>
      unnamed?: string
      lacksKey?: string
      // Whether the file is a review of a colleague's MR, by HUMAN_REVIEW in it
      isHumanReview?: boolean
      isPaused: boolean
      // The window at whose limit the review is paused, as `five_hour`,
      // while that pause lifts by itself as the window starts anew
      pausedWindow?: string
      // The same while that pause waits for the user
      pausedBy?: string
      weekLimit?: number
      fiveHourLimit?: number
      codexLimit?: number
      autoresume: { week: boolean; fiveHour: boolean; codex: boolean }
      nothingNewAt: NothingNew[]
    }
    let parsed: { stamp: string; file: Parsed } | undefined
    // The stamp of the settings file when it was first found not to parse, and since when,
    // and the pane's error once it stayed so, as the fixing session may have left it broken
    let badSettings: { stamp: string; since: number } | undefined
    let settingsError: { text: string; since: number } | undefined
    // Since when the review file has not read, and the pane's error once it stayed so
    let badRead: number | undefined
    let readError: { text: string; since: number } | undefined
    // This session's review, as this session last named it,
    // while its settings file gives this session's ID as `devSession` and holds a reviewer,
    // as the end of a review deletes the settings file
    const reviewFile = async (): Promise<Parsed | undefined> => {
      const path = await read($, review)
      if (path === '') return undefined
      const settingsPath = path.replace(/\.review$/, '.settings.json')
      const brokenText = `${settingsPath} does not parse`
      const stats = await Promise.all([settingsPath, path].map(one => statOf($, one)))
      // A look that failed says nothing of whether the files are there,
      // so the review stays as read before, for the next poll to look again.
      if (stats.some(one => one === null)) return parsed?.file.path === path ? parsed.file : undefined
      if (stats.some(one => one === undefined)) {
        // Forget a review whose files are gone, as below, with the questions its file gave,
        // and once its settings file is gone, as at its end, what the plugin keeps of it
        parsed = undefined
        await update($, questionsRead, () => null)
        if (stats[0] === undefined) await forgetEnded($, path)
        await update($, review, () => '')
        return undefined
      }
      const stamp = `${path} ${stats.map(one => `${one?.size}:${one?.mtimeMs}`).join(' ')}`
      if (parsed?.stamp === stamp) return parsed.file
      const settings = settingsIn(await $.fs.read(settingsPath).catch(() => ''))
      // A settings file that does not parse, as while it is rewritten, keeps the one read before.
      // Once it stays so at one stamp of its own for as long as the slowest poll's wait,
      // the pane says so, from when it was first found so, at a start too.
      if (settings === undefined) {
        const settingsStamp = `${stats[0]?.size}:${stats[0]?.mtimeMs}`
        const now = await $.clock.now()
        if (badSettings?.stamp !== settingsStamp) badSettings = { stamp: settingsStamp, since: now }
        else if (now - badSettings.since >= IDLE_POLL_MS) {
          settingsError ??= { text: brokenText, since: badSettings.since }
        }
        if (parsed?.file.path === path) return parsed.file
        if (settingsError !== undefined) await noteError(settingsError.text, settingsError.since)
        return undefined
      }
      // A settings file that parses again takes its error off the board,
      // even after a reload, which forgets settingsError.
      if ((await read($, board)).error?.text === brokenText) {
        await update($, board, ({ error: _error, ...rest }) => rest)
      }
      badSettings = undefined
      settingsError = undefined
      if (settings.devSession !== (await $.session.id()) || !settings.reviewers?.length) {
        // Forget it, with the questions its file gave,
        // so that what the hooks see is held for the next review this session names.
        parsed = undefined
        await update($, questionsRead, () => null)
        await update($, review, () => '')
        return undefined
      }
      // A review file that does not read keeps the counts read before, else none,
      // while the rest comes from the settings file just read,
      // with no stamp kept, so that the next poll reads it again.
      // Once it stays so for as long as the slowest poll's wait, the pane says so,
      // as for a settings file that does not parse, until a read works.
      const got = await textOf($, path)
      if (got !== null) await update($, questionsRead, () => ({ path, ids: [...questionsIn(got ?? '')] }))
      const text = got ?? undefined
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
                ratedAs: kept.ratedAs ?? {},
                ...(kept.lacksKey !== undefined && { lacksKey: kept.lacksKey }),
                ...(kept.unnamed !== undefined && { unnamed: kept.unnamed }),
                ...(kept.isHumanReview === true && { isHumanReview: true }),
              }
      const file: Parsed = {
        path,
        settingsReviewers: (settings.reviewers ?? []).map(({ started, ...one }) => {
          const startedAt = Date.parse((started ?? '').replace(' ', 'T'))
          return { ...one, ...(Number.isFinite(startedAt) && { startedAt }) }
        }),
        ...counts,
        isPaused: settings.paused !== undefined,
        ...(settings.paused === 'five-hour' && { pausedWindow: 'five_hour' }),
        ...(settings.paused === 'weekly' && { pausedWindow: 'seven_day' }),
        ...(settings.paused === 'user' &&
          settings.pausedBy !== undefined && {
            pausedBy: settings.pausedBy === 'weekly' ? 'seven_day' : 'five_hour',
          }),
        ...(typeof settings.limits?.week === 'number' && { weekLimit: settings.limits.week }),
        ...(typeof settings.limits?.fiveHour === 'number' && { fiveHourLimit: settings.limits.fiveHour }),
        ...(typeof settings.limits?.codex === 'number' && { codexLimit: settings.limits.codex }),
        autoresume: {
          week: settings.autoresume?.week === true,
          fiveHour: settings.autoresume?.fiveHour === true,
          codex: settings.autoresume?.codex === true,
        },
        nothingNewAt: settings.nothingNewAt ?? [],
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
        const found = await mainWorktree($, where)
        const root =
          'main' in found ? found.main : common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : common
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

    // What a reviewer's stats and its tree of agents tell:
    // its task under way, timed from the latest of when it came,
    // when the task before it ended or was paused or dropped,
    // and when a late result of a paused task came,
    // with when its round began, with the paused tasks it went on with,
    // its rounds and their times, all its rounds' time so far included, what its tree spent,
    // how long its round under way ran so far, else the paused one's, else its last one,
    // and how long the round before that one took,
    // what its round under way spent, else the paused one's, which may be none, else its last one,
    // since when it is paused, when it holds only paused tasks,
    // since when it is free of the task under way, by its last result or the last pause,
    // when an agent of its tree last did anything,
    // and when the newest message of its talk went to it, past the end of its last task
    const describe = (one: ReviewerStats | undefined, spent: Total & { activeAt?: number }, now: number) => {
      const tasks = one?.tasks ?? []
      const records = tasks.flatMap(recordsOf)
      const under = tasksOutOf(one)[0]
      const freeSince = freeSinceOf(one)
      const clockAt = under === undefined ? undefined : Math.max(under.at, freeSince)
      // While no task is out, how long the paused tasks and those they went on with ran,
      // once any ran, and what they spent,
      // with what the reviewer spent since it was last freed of the task under way,
      // unless it is idle since a result that left it no task out,
      // as the next task sent goes on with every paused task
      const msBeforePause = ranMsOf(records)
      const hasPausedRound = under === undefined && records.some(task => task.msBeforePause !== undefined)
      const pausedMs = hasPausedRound ? msBeforePause : undefined
      // The rounds that ended, what the paused tasks and those they went on with ran,
      // each before its pause and on to its late result,
      // and the round under way since its clock started
      const totalMs =
        (one?.totalMs ?? 0) + msBeforePause + (clockAt === undefined ? 0 : Math.max(0, now - clockAt))
      const ran = under === undefined ? [] : recordsOf(under)
      const { activeAt = 0, ...totals } = spent
      // Zero the start on a reset, should the figures it was taken from drop
      if (under?.start !== undefined && isBelow(totals, under.start)) {
        under.start = { ...NONE }
        isStatsMoved = true
      }
      const free = wokeAtOf(one) === undefined ? undefined : one?.freeTotal
      const pausedSpent = hasPausedRound
        ? plusTotal(free && since(totals, free), spentBeforePausesOf(records))
        : undefined
      const round = under !== undefined ? spentOf(under, totals) : hasPausedRound ? pausedSpent : one?.lastRoundTotal
      const roundMs =
        clockAt !== undefined
          ? Math.max(0, now - clockAt) + ranMsOf(ran)
          : (pausedMs ?? one?.lastRoundMs)
      const prevRoundMs = clockAt !== undefined || pausedMs !== undefined ? one?.lastRoundMs : one?.prevRoundMs
      const pausedAt =
        under !== undefined || tasks.length === 0 ? undefined : Math.max(...tasks.map(task => task.pausedAt ?? 0))
      return {
        ...(under &&
          clockAt !== undefined && {
            task: {
              kind: under.kind,
              since: clockAt,
              roundAt: Math.min(clockAt, ...ran.map(task => task.roundAt ?? Infinity)),
              roundSince: clockAt - ranMsOf(ran),
            },
          }),
        rounds: one?.rounds ?? 0,
        ...(one?.startedAt !== undefined && { startedAt: one.startedAt }),
        ...(one?.lastResultAt !== undefined && { lastResultAt: one.lastResultAt }),
        ...(roundMs !== undefined && { roundMs }),
        ...(prevRoundMs !== undefined && { prevRoundMs }),
        ...(one?.lastRoundMs !== undefined && { lastRoundMs: one.lastRoundMs }),
        ...(totalMs > 0 && { totalMs }),
        ...(one?.lastSeverities !== undefined && { lastSeverities: one.lastSeverities }),
        ...(one?.lastUnrated !== undefined && { lastUnrated: one.lastUnrated }),
        ...(pausedAt !== undefined && { pausedAt }),
        ...(freeSince > 0 && { freeSince }),
        totals,
        ...(round !== undefined && { round }),
        ...(activeAt > 0 && { activeAt }),
        ...(one?.talkedAt !== undefined && one.talkedAt > freeSince && { talkingSince: one.talkedAt }),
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
    // when one that did not enter goes again, by window, and what Codex's last one told
    const limitIo: LimitIo = {
      get: key => $.store.get(key).catch(() => undefined),
      set: (key, value) => $.store.set(key, value).then(
        () => undefined,
        () => undefined,
      ),
      submit: text => $.prompt.submit({ text }).then(ran => ran.drop === undefined),
      log: line => void $.ui.log(`autoreview: ${line}`, { to: 'debug' }),
      now: () => $.clock.now(),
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
    // Whether a poll moved a start to 0 in the stats, which it writes once its rows are done
    let isStatsMoved = false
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
        const [claudes, codexWeek] = await Promise.all([read($, usage), read($, codexUsage)])
        const isReset = [...claudes.windows, ...(codexWeek === null ? [] : [codexWeek])].some(
          one => one.resetsAt !== undefined && one.resetsAt > polledAt && one.resetsAt <= now,
        )
        if (isReset) {
          $.ui.invalidate('ui.render')
        }
        if (polledAt > 0 && now - polledAt > AWAKE_MS) awakeAt = now
        polledAt = now
        const last = await read($, board)
        await recallReview($)
        // Not during this session's own turn, a wait on the user within it included,
        // so that a review migrated in that turn brings no notice
        if (!isInTurn && !isWaitingInTurn) await tellOldFiles($, now)
        const file = await reviewFile()
        // Leave the board alone until this load first knows a review,
        // so that a reload shows the rows of before until it finds the review again,
        // and empty it once a review it knew goes away, or once no review is named,
        // as after a reload that finds the review ended.
        if (!file) {
          isActive = false
          tickWhile(false, now)
          // A review still known, with a settings file that does not parse, keeps the panes up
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
        if (file.settingsReviewers.some(one => one.isCodex === true)) void readCodexUsage($, now)

        // The states of the Codex reviewers, by name, whose logs give what no hook sees
        const codexStatuses = new Map<string, Reviewer['status']>()
        for (const { name, isCodex } of file.settingsReviewers) {
          if (isCodex === true) codexStatuses.set(name, await noteCodex($, file.path, name, file.settingsReviewers))
        }

        const all = await statsOf($, file.path)
        // The windows the limits go by
        const windows = (await read($, usage)).windows

        // Check the usage limits as soon as the review file is found,
        // so that a row that fails to build stops none,
        // waiting for the store's reads and writes but not for the notices it sends
        await checkLimits(limitIo, file, windows, now)
        await checkCodexLimit(limitIo, file, await read($, codexUsage), now)

        // The reviewers' agents, at the tops of their trees,
        // a tree counting under the highest of its agents that the settings file names,
        // so that an old agent's tree that a new one took over counts in the old reviewer's row
        // until the settings file names the new one
        const tops = new Set(file.settingsReviewers.flatMap(one => (one.agent === undefined ? [] : [one.agent])))
        // The agents, with the parent of each one listed whose spawn the stats miss,
        // as a forked skill's, and what each tree of them spent
        const listed = await within($, $.agent.list())
        if (listed === undefined) throw new Error('the agent list did not answer')
        let hasNewParent = false
        for (const one of listed) {
          if (all.agents?.[one.id]?.parent !== undefined) continue
          agentIn(all, one.id).parent = one.parentId ?? ''
          hasNewParent = true
        }
        if (hasNewParent || foldGone(all, new Set(listed.map(one => one.id)), tops)) keepStats($)
        const agents = all.agents ?? {}
        const dev = all.dev
        const spent = treesOf(agents, tops)
        // The agents that work now: for each reviewer, those under it, by its agent,
        // and for this session, every one outside the reviewers' trees
        const working: Record<string, number> = {}
        let devWorking = 0
        for (const one of listed) {
          if (!LIVE.includes(one.status)) continue
          const top = topOf(agents, one.id, tops)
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
        const reviewerStatusOf = (
          id: string | undefined,
          agent: AgentInfo | undefined,
          isOut: boolean,
        ): Reviewer['status'] =>
          agent === undefined
            ? isOut && id !== undefined && failedRuns.has(id)
              ? 'failed'
              : 'idle'
            : agent.status === 'running' || agent.status === 'pending' || agent.status === 'waiting'
              ? 'busy'
              : agent.status === 'failed' || agent.status === 'killed'
                ? 'failed'
                : 'idle'
        const described = file.settingsReviewers
          .map(one => {
            const label = NAME.test(one.name) ? one.name.slice(-1).toUpperCase() : one.name
            const isOut = tasksOutOf(all.reviewers[one.name]).length > 0
            const status =
              codexStatuses.get(one.name) ??
              reviewerStatusOf(one.agent, listed.find(agent => agent.id === one.agent), isOut)
            const tree = one.agent === undefined ? undefined : spent[one.agent]
            const facts = describe(all.reviewers[one.name], tree ?? NONE, now)
            // Busy, or idle with its task out, as when its turn ended with no result
            const seen = seenSince.get(one.name)
            if (seen?.status !== status) seenSince.set(one.name, { status, at: now })
            const isWatched = status === 'busy' || (status === 'idle' && facts.task !== undefined)
            // No earlier than its task's start,
            // as a task sent to one long idle starts its watch anew
            const floor = Math.max(awakeAt, seenSince.get(one.name)?.at ?? now, facts.task?.since ?? 0)
            const isPaused = file.isPaused || one.paused === true
            const quietSince = isWatched && !isPaused ? quietSinceOf(facts.activeAt, now, floor) : undefined
            return { ...one, label, status, facts, quietSince }
          })
          .sort((a, b) => a.label.localeCompare(b.label))
        if (isStatsMoved) {
          isStatsMoved = false
          await writeStats($)
        }

        // How full a reviewer's context window is,
        // in percent of this session's window when it runs the same model, as the engine reads it
        const ownUsage = await within($, $.session.usage())
        if (ownUsage === undefined) throw new Error("the session's usage did not answer")
        const { context: ownContext, cost: ownCost } = ownUsage
        // This session's own context: the count of its last response,
        // else, as before its first response since a start or a compaction,
        // the engine's local estimate, which costs no request
        const estimated =
          ownContext.tokens !== undefined
            ? undefined
            : (await within($, $.session.usage({ breakdown: 'summary' })))?.context.breakdown?.totalTokens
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
          ({ label, name, agent, status, facts, startedAt, effort, model, paused, isAtLimit, isCodex }): Reviewer => {
            const { task, totals, round, pausedAt, freeSince, talkingSince, activeAt, lastUnrated, ...about } = facts
            // Its own loop's facts, whose last response gives its model and context
            const own = agent === undefined ? undefined : agents[agent]
            const modelId = own?.model ?? model
            return {
              label,
              name,
              ...(isCodex === true && { isCodex: true }),
              status,
              // On its task while busy, or idle with it out, as when its turn ended with no result,
              // and on its status alone otherwise, even with a task out
              ...((status === 'busy' || status === 'idle') &&
                task && { task: task.kind, since: task.since, roundAt: task.roundAt, roundSince: task.roundSince }),
              // Busy with no task out: talking since the newest message,
              // else finishing its last task since it started finishing it
              ...(status === 'busy' &&
                !task &&
                (talkingSince !== undefined
                  ? { isTalking: true, since: talkingSince }
                  : freeSince !== undefined && { since: freeSince })),
              // Whether it alone is paused while the others go on, and by its plan's limit,
              // and paused while it or the review is, and the pause took its task
              ...(paused === true && { isPaused: true }),
              ...(isAtLimit === true && { isAtLimit: true }),
              ...((file.isPaused || paused === true) &&
                status === 'idle' &&
                !task &&
                pausedAt !== undefined && { pausedAt }),
              ...about,
              ...(about.lastSeverities !== undefined && {
                lastSeverities: assessedIn(about.lastSeverities, lastUnrated, file.ratedAs),
              }),
              // As its entry in the settings file gives it,
              // else its first task, as the stats file holds it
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
        const devSpent = sumOf([dev ?? NONE, ...others])
        // A turn under way that started before the review was known is noted now, late,
        // so that it shows as fixing and a turn queued after it counts it,
        // and a stale turn's start is forgotten,
        // before a pause or a round's start counts the fixing,
        // so that the time since that start counts as no fixing
        const startedAt = turnStartedAt
        const turnNote = turnNoteOf(isInTurn, isTurnNoted)
        if (turnNote === 'late' && startedAt !== undefined) {
          const noted = await read($, notedTurn)
          if (turnNoteOf(isInTurn, isTurnNoted) === 'late' && startedAt === turnStartedAt) {
            turnLateIn(all, noted, startedAt)
            isTurnNoted = true
            await update($, notedTurn, () => startedAt)
            keepStats($)
          }
        } else if (turnNote === 'forget') await forgetStaleTurn($, all)
        // A pause ends the round's fixing, as the next round's start does.
        if (file.isPaused && all.firstResultAt !== undefined) {
          endFixing(all, now)
          await writeStats($)
        }
        const reviewerStats = file.settingsReviewers.map(one => all.reviewers[one.name])
        if (startLaunchedRound(all, file.settingsReviewers)) await writeStats($)
        const isTaskOut = reviewerStats.some(one => tasksOutOf(one).length > 0)
        // When the oldest task out went, as a launch's, which starts no round
        const oldestOutAt = Math.min(Infinity, ...reviewerStats.map(one => tasksOutOf(one)[0]?.at ?? Infinity))
        // From the round's first task; a task sent again within it starts no round
        const sentAt = all.roundAt ?? all.lastTask?.at ?? 0
        const results = reviewerStats.filter(one => (one?.lastResultAt ?? -1) >= sentAt)
        const lastResultAt = Math.max(0, ...results.map(one => one?.lastResultAt ?? 0))
        // The end of this session's last turn, as this process saw it, else as the stats keep it
        const turnEnd = turnEndedAt ?? all.turnEndAt
        const listenedAt = Math.max(lastResultAt, turnEnd ?? 0)
        const devRound = devStateOf(all, { isTaskOut, sentAt, oldestOutAt, listenedAt, turnEndedAt: turnEnd })
        const developer: Developer = {
          ...(dev?.model !== undefined && { model: modelName(dev.model) }),
          ...(dev?.effort !== undefined && { effort: dev.effort }),
          ...(Number.isFinite(reviewStart) && { startedAt: reviewStart }),
          totalMs: dev?.ms ?? 0,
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
        // and with the commit at its place in the settings file's snapshots of a change
        // with nothing new to review, when it gives one per row,
        // in the checkout that entry names, as after a merge that moved the work with no task,
        // else in the worktree the task names with it
        const sent = all.lastTask
        const named = Object.entries(sent?.pathOf ?? {})
        const pathOf = (commit: string, i: number) =>
          sent?.pathOf[`@${i}`] ?? named.find(([one]) => isSameCommit([one], commit))?.[1]
        const rows = (sent?.snapshots ?? []).map((commit, i, each) => {
          const nothing = file.nothingNewAt.length === each.length ? file.nothingNewAt[i] : undefined
          return { commit, nothingNew: nothing?.commit, path: nothing?.path ?? pathOf(commit, i) }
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
        // but a settings file's or a review file's that stays.
        const { isPaused, weekLimit, fiveHourLimit, codexLimit, autoresume } = file
        const pausedWindow = file.pausedWindow ?? file.pausedBy
        const { statuses, severities, categories, uncounted, unnamed, isHumanReview } = file
        // The session's usage gives no cost where the host keeps no cost ledger.
        const isPriced = ownCost !== undefined
        const rowsNow = {
          // Nothing tells what a Codex reviewer costs
          reviewers: reviewers.map(one => (isPriced && !codexStatuses.has(one.name) ? one : unpriced(one))),
          developer: isPriced ? developer : unpriced(developer),
          snapshots,
          reviewFile: openingOf(file.path, wheres),
          ...(ownCost?.hasUnknownPrice === true && { hasUnknownPrice: true }),
          ...(!isPriced && { hasNoCost: true }),
          ...(statuses !== undefined && { statuses, severities, categories, uncounted }),
          ...(unnamed !== undefined && { unnamed }),
          ...(isHumanReview === true && { isHumanReview }),
          isPaused,
          ...(pausedWindow !== undefined && { pausedWindow }),
          weekLimit,
          fiveHourLimit,
          codexLimit,
          autoresume,
          ...((settingsError ?? readError ?? statsError) !== undefined && {
            error: settingsError ?? readError ?? statsError,
          }),
        }
        if (JSON.stringify(rowsNow) !== JSON.stringify(last)) await update($, board, () => rowsNow)

        // Tell this session once a commit has moved the work past the last snapshot sent,
        // or past the snapshot of a change with nothing new to review, when there is one,
        // as another session's commit does, and it has stayed so for BEHIND_MS
        // with no task out, unless the review or every reviewer is paused,
        // as the autoreview skill then sends a round or marks the change as nothing new to review,
        // or waits for a change of this session's own to be done.
        // Once per set of HEADs, one per repository, kept in the store for a reload,
        // so that this session's own edits after it bring no other.
        // A message that does not enter goes again RETRY_MS later.
        // Out to a reviewer the settings file names, as a stats file's entries outlive theirs
        const isAnyOut = file.settingsReviewers.some(one => tasksOutOf(all.reviewers[one.name]).length > 0)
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
        // Not during this session's own turn, a wait on the user within it included,
        // which leaves the clock as it is,
        // as the session commits its own changes before it sends them.
        if (!isInTurn && !isWaitingInTurn) {
          const isPaused = file.isPaused || file.settingsReviewers.every(one => one.paused === true)
          const heads = isAnyOut || isPaused ? [] : await Promise.all(rows.map(headPast))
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
        // with its level-3 headings that name no finding,
        // once it has left the same out for LACKS_MS between this session's turns,
        // a wait on the user within a turn counting as the turn's,
        // and once for each set of what it leaves out, by all the IDs and headings in it,
        // unless the review is paused.
        // A finding with no letter in its ID needs no fix, so the pane alone names it for that.
        // A message that does not enter goes again RETRY_MS later.
        const lacks = file.isPaused ? [] : (uncounted ?? []).filter(lack => !lack.endsWith(NO_LETTER))
        const headings = file.isPaused ? undefined : unnamed
        const lacksKey = file.isPaused ? undefined : file.lacksKey
        const lacksStoreKey = `lacksTold:${file.path}`
        const toldLacks = lacksKey === undefined ? undefined : await $.store.get(lacksStoreKey).catch(() => undefined)
        const told = typeof toldLacks === 'string' ? toldLacks : undefined
        const step = lacksStep(lacksSince, lacksKey, now, isInTurn || isWaitingInTurn, told)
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
            .submit({ text: lacksNotice(lacks, headings) })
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
        // unless the review or the reviewer is paused,
        // or the last notice for it has not entered yet.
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
          // else talking or finishing the task its last result, pause or drop ended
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
          const retry = async () =>
            setTold(name, { activeAt, due: (await $.clock.now()) - quietSince + RETRY_MS })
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
              await retry()
              $.ui.log(`autoreview: the notice about ${name} did not enter`, { to: 'debug' })
            })
            .catch(async error => {
              $.ui.log(`autoreview: ${String(error)}`, { to: 'debug' })
              await retry()
            })
            .finally(() => telling.delete(name))
        }

        isActive = reviewers.some(one => one.status === 'busy')
        // Only a running time changes by the second, as the times a state began show as clock times
        tickWhile(developer.fixSince !== undefined || reviewers.some(one => runsSince(one) !== undefined), now)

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
    const up = await $.ui.panes()
    await $.ui.open({ id: PANE, title: await titleOf($), columns: COLUMNS })
    await putCockpitFirst($, up)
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
    await putCockpitFirst($, up)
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

  // Keep this session's review and its stats from what its own loop does as it goes:
  // a write, a message or a command that names the review learns where it is,
  // and a message to a reviewer, by its agent's ID or its name, notes what it sends.
  // A message that reached no agent counts for nothing.
  // Look at the reviewers right after the snapshot script,
  // so that the pane follows the work at once.
  on('tool.call', { tool: ['Bash', 'SendMessage', 'Write', 'Edit'] }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined) return ran
    // A write of the settings file with a pause in it applies the pause notices that entered,
    // so it ends their links, which a resume written in the same turn then leaves ended,
    // also when the call goes on to fail, as a Bash command may after its write
    if (e.tool !== 'SendMessage') {
      const path = await read($, review)
      const settingsName = path.replace(/\.review$/, '.settings.json').split('/').at(-1) ?? ''
      const named = e.tool === 'Bash' ? e.command : String(e.file_path ?? '')
      if (path !== '' && named.includes(settingsName) && (await settingsAt($, path))?.paused !== undefined) {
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
    // The same for a Codex reviewer, which this session sends its messages by a script
    if (e.tool === 'Bash' && /autoreview\/codex-reviewer/.test(e.command)) {
      fastUntil = (await $.clock.now()) + FAST_MS
      void pollNow()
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
      isPaused, pausedWindow, weekLimit, fiveHourLimit, codexLimit, autoresume,
    } = await read($, board)
    const nudges = await read($, nudged)
    const nudgedAt = (one: Reviewer | undefined) => nudgedAtOf(one, nudges, isPaused)
    // The usage of Claude's plan, a row per window that has a reading,
    // or before any reading, a limit, as a plan reports only the windows it has,
    // so that a limit on a window it lacks, as a bare `/autoreview pause <N>` sets, shows nothing:
    // the plan, while the review has a Codex reviewer, as every row is of Claude's plan otherwise;
    // the window's state, `paused` while its limit holds the review paused,
    // `user pause` in every row while the user does,
    // else `exceeded` once its usage has reached its limit, as after a resume there,
    // `active` while the limit has yet to be reached, and empty with no limit;
    // the share used, rounded down,
    // so that it reads as the pause share only once the plugin finds it so,
    // 0% once the window has reset since the reading, until a new one;
    // when it next resets, empty once it has reset; the share at which the review pauses;
    // and whether that pause lifts by itself as the window starts anew, which autoresume says.
    // A window with a limit but no reading shows only its state, that share
    // and whether its pause lifts by itself.
    // The last row is the week of the plan that Codex runs on, once Codex has told of it,
    // while the review has a Codex reviewer.
    // It is `paused` while its limit holds a Codex reviewer paused.
    // A row is bold and yellow while its state says that a pause is on, and gray otherwise.
    const readings = (await read($, usage)).windows
    const hasCodex = reviewers.some(one => one.isCodex === true)
    const codexWeek = hasCodex ? await read($, codexUsage) : null
    const limitOf: Record<string, number | undefined> = {
      five_hour: fiveHourLimit,
      seven_day: weekLimit,
      codex: codexLimit,
    }
    const resumesOf: Record<string, boolean | undefined> = {
      five_hour: autoresume?.fiveHour,
      seven_day: autoresume?.week,
      codex: autoresume?.codex,
    }
    const pausedRows: boolean[] = []
    // Whether a row says that the review is paused
    let isPauseShown = false
    const usageRows = Object.entries(WINDOWS).flatMap(([kind, [window, plan]]) => {
      const one = kind === 'codex' ? (codexWeek ?? undefined) : readings.find(reading => reading.kind === kind)
      const limit = limitOf[kind]
      if (one === undefined && (kind === 'codex' || limit === undefined || readings.length > 0)) return []
      const hasReset = one?.resetsAt !== undefined && one.resetsAt <= now
      const isReached = limit !== undefined && one !== undefined && !hasReset && one.percentUsed >= limit
      const isAtLimit = kind === 'codex' && reviewers.some(one => one.isAtLimit === true)
      const isPausedHere = !isAtLimit && isPaused === true && (pausedWindow ?? kind) === kind
      isPauseShown ||= isPausedHere
      pausedRows.push(isAtLimit || isPausedHere)
      return [
        [
          window,
          ...(hasCodex ? [plan] : []),
          isAtLimit || isPausedHere
            ? !isAtLimit && pausedWindow === undefined
              ? 'user pause'
              : 'paused'
            : limit === undefined
              ? ''
              : isReached
                ? 'exceeded'
                : 'active',
          one === undefined ? '' : `${hasReset ? 0 : Math.floor(one.percentUsed)}%`,
          one?.resetsAt === undefined || hasReset ? '' : shortDateTime(one.resetsAt, now),
          limit === undefined ? '' : `${limit}%`,
          limit === undefined ? '' : resumesOf[kind] === true ? 'on' : 'off',
        ],
      ]
    })
    // The window, a plan such as Claude, a state such as user pause, a share such as 100%,
    // a time such as 11-19 03:03, a share such as 98%, and on or off
    const usageLines = linesOf(
      [['WINDOW', ...(hasCodex ? ['plan'] : []), 'state', 'used', 'resets', 'pause at', 'autoresume'], ...usageRows],
      [
        { width: 5 },
        ...(hasCodex ? [{ width: 6 }] : []),
        { width: 10 },
        { isNumber: true, width: 4 },
        { width: 11 },
        { isNumber: true, width: 4 },
        { width: 10 },
      ],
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
    // A Codex reviewer's cells hold a dash for what Codex does not tell, as its cost and context,
    // or has not told yet, as its tokens until a run ends, since every run takes some
    const toldCells = (one: Reviewer, tokens: Tokens | undefined, cells: string[]) => {
      if (one.isCodex !== true) return cells
      const isTold = tokens !== undefined && tokens.input + tokens.output > 0
      return cells.map(cell => (cell === '' || (cell === '0' && !isTold) ? '—' : cell))
    }
    // The agents as two tables.
    // The first gives each agent as a whole, the developer, the fixing session, first,
    // with its reviewers drawn under it as a tree:
    // its model and effort, when it started,
    // how many of its subagents work now,
    // how long all its rounds took, each from when its clock started to its result,
    // so counting any time it spent stuck or idle with its task out,
    // the round under way so far included, and a round a pause cut short,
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
          ...toldCells(one, one.tokens, [...agentCells(one.tokens), contextText(one.context)]),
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
    // or while it talks or finishes with no task out, how long it has,
    // a talk since the newest message, and its last round's time,
    // the tokens of its round,
    // and how many new findings its last result gave of each severity, as crit, maj and min,
    // last, as a round's result comes at its end.
    // DEV's row, first, gives its rounds, as devRoundCount counts them,
    // what it does in the round under way, fixing or listening, and since when,
    // and its fixings as a reviewer's rounds:
    // while a round's fixing goes on, fixing or listening,
    // how long it has fixed so far and how long its last fixing took,
    // else how long its last fixing took, and the one before it,
    // each the time of its turns but for its waits on the user within them,
    // from a round's first result that found something other than a question for the user
    // to the next round's start, a launch on a full review with no task out, or a pause.
    const timeCell = (ms: number | undefined) => (ms === undefined ? '' : elapsedInTwoUnits(ms))
    const atCell = (ms: number | undefined) => (ms === undefined ? '' : shortDateTime(ms, now))
    // The rounds' totals: their tokens, a dash where the rows hold dashes and no figure,
    // and the new findings of each severity of the reviewers' last results that show their counts,
    // as a row with a finding that the review file gives no severity yet shows none,
    // so that the totals sum the rows above them,
    // none while no row shows counts
    const roundTotal = reviewers.reduce<Tokens>((sum, one) => plus(sum, one.roundTokens), { input: 0, output: 0 })
    const roundCells = reviewers.map(one => toldCells(one, one.roundTokens, tokenCells(one.roundTokens)))
    const roundTotals = tokenCells(roundTotal).map((cell, i) => {
      const shown = roundCells.map(cells => cells[i]).filter(Boolean)
      return shown.length > 0 && shown.every(one => one === '—') ? '—' : cell
    })
    const rated = reviewers.filter(one => one.lastSeverities !== undefined && (one.lastSeverities.unrated ?? 0) === 0)
    const severityTotals = Object.keys(SEVERITIES).map(name =>
      rated.length > 0 ? String(rated.reduce((sum, one) => sum + (one.lastSeverities?.[name] ?? 0), 0)) : '',
    )
    // Whether a reviewer waits on the user or on a window of the plan's usage,
    // its task paused, if any
    const hasPaused = (one: Reviewer) =>
      one.status !== 'busy' &&
      one.task === undefined &&
      (one.pausedAt !== undefined || (one.isPaused === true && one.status === 'idle'))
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
        ...reviewers.map((one, i) => {
          // The state and when it began:
          // on its task since its round began, before any pause,
          // as "full review" or "verifying",
          // or nudging since this session first nudged it;
          // busy with no task out, talking since a message went to it,
          // else finishing its last task since it ended;
          // paused since a pause took its task,
          // or with no time for one paused by itself while it had none out;
          // failed once its run failed;
          // finished since its last round ended,
          // or with no time for one with rounds and no time of its last result;
          // else ready, as a new one, with no rounds.
          const [state, at] =
            nudgedAt(one) !== undefined
              ? ['nudging', nudgedAt(one)]
              : one.task !== undefined
                ? [TASKS[one.task], one.roundAt]
                : one.status === 'busy'
                  ? [one.isTalking ? 'talking' : 'finishing', one.since]
                  : hasPaused(one)
                    ? ['paused', one.pausedAt]
                    : one.status === 'failed'
                      ? ['failed', undefined]
                      : one.lastResultAt !== undefined
                        ? ['finished', one.lastResultAt]
                        : [one.rounds > 0 ? 'finished' : 'ready', undefined]
          const since = runsSince(one)
          const hasOwnTime = since !== undefined && one.roundSince === undefined
          return [
            one.label,
            String(one.rounds),
            state,
            atCell(at),
            // While it runs, worked out as it is drawn, as DEV's is, so that it moves each second
            timeCell(since !== undefined ? Math.max(0, now - since) : one.roundMs),
            timeCell(hasOwnTime ? one.lastRoundMs : one.prevRoundMs),
            ...(roundCells[i] ?? []),
            // None while its last result gave a new finding with no severity
            // that the review file gives none yet, as its counts are not known then
            ...Object.keys(SEVERITIES).map(name =>
              one.lastSeverities === undefined || (one.lastSeverities.unrated ?? 0) > 0
                ? ''
                : String(one.lastSeverities[name] ?? 0),
            ),
          ]
        }),
        // The totals, under the rows with no line between, as the agents table's are,
        // under `total` written across the empty cells before them
        ['', '', '', '', '', '', ...roundTotals, ...severityTotals],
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
    // past any change the settings file says has nothing new to review:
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
    // yellow when nudging or paused, as a window's row is, red when failed, and gray otherwise.
    const styleOf = (one: Reviewer | undefined) => {
      const isWorking = one?.status === 'busy' || one?.task !== undefined
      const isPausedRow = one !== undefined && hasPaused(one)
      const hasFailed = one?.status === 'failed' && !isPausedRow
      const isNudged = nudgedAt(one) !== undefined
      const isBold = isWorking || hasFailed || isNudged || isPausedRow
      return {
        bold: isBold,
        dimColor: !isBold,
        color: hasFailed ? 'error' : isNudged || isPausedRow ? 'warning' : undefined,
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
    // The pane draws no heading either, as its tab names it while more than one pane is open,
    // and a pane cannot tell whether another plugin's pane beside it has the tabs drawn,
    // so a pane open alone goes unnamed.
    // Its top line is empty, as the findings pane's is.
    // While the review is paused, the usage rows say so, or when none does, a line under them,
    // as a pane open alone draws no tab with its title.
    return (
      <Box flexDirection="column">
        <Text> </Text>
        {hasUsage && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{usageLines[0]}</Text>
            <Text dimColor>{ruleOf(usageLines)}</Text>
            {usageLines.slice(1).map((line, i) => (
              <Text bold={pausedRows[i]} dimColor={!pausedRows[i]} color={pausedRows[i] ? 'warning' : undefined}>
                {line}
              </Text>
            ))}
          </Box>
        )}
        {isPaused === true && !isPauseShown && (
          <Text bold color="warning">
            review paused
          </Text>
        )}
        {(hasUsage || isPaused === true) && <Text> </Text>}
        {!hasAgents && <Text dimColor>no agents</Text>}
        {hasAgents && (
          <Box flexDirection="column" overflowX="scroll">
            <Text>{agentLines[0]}</Text>
            <Text dimColor>{ruleOf(agentLines)}</Text>
            {agentLines.slice(1, -1).map((line, i) => {
              // The row of a reviewer paused while the others go on is bold and yellow,
              // which tells it from the others while the whole review is paused too.
              const isMarked = reviewers[i - (developer === undefined ? 0 : 1)]?.isPaused === true
              return (
                <Text bold={isMarked} dimColor={!isMarked} color={isMarked ? 'warning' : undefined}>
                  {line}
                </Text>
              )
            })}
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
    const { statuses, severities, categories, uncounted, unnamed, isHumanReview, error } = await read($, board)
    // The review file's findings by status: a row per letter that its findings carry,
    // then per outside label, as the agents table has a row per reviewer,
    // and a column per status, in the order of the file's status lines,
    // but for posted, which shows only for a review of an MR or once a finding is Posted,
    // then a column per severity, worst first, each with 0 where it has no findings,
    // so that the table keeps its columns and its width,
    // and under all the row's findings that it counts under a status,
    // with the totals under them when there are two rows or more,
    // and a dotted line after the letters, the statuses' columns and the severities',
    // and under the tables, each lack that leaves findings out of a count, with the first three,
    // and then the level-3 headings that name no finding, with the first three.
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
    // No heading, as on the Cockpit, only an empty line at its top
    return (
      <Box flexDirection="column">
        <Text> </Text>
        {statuses === undefined && <Text dimColor>no review file read</Text>}
        {statuses !== undefined && !hasFindings && (uncounted ?? []).length === 0 && unnamed === undefined && (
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
        {hasFindings && ((uncounted ?? []).length > 0 || unnamed !== undefined) && <Text> </Text>}
        {(uncounted ?? []).length > 0 && <Text color="warning">Left out of a count: {uncounted?.join('; ')}</Text>}
        {unnamed !== undefined && <Text color="warning">{unnamed}</Text>}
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
