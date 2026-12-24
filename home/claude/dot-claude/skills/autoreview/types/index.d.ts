// A reviewer of this session, a background subagent of its,
// or one that OpenAI's Codex runs, through the codex-reviewer script,
// as the autoreview skill names it: `rw-<letter>`
export type Reviewer = {
  // Its letter, such as `A`, as its findings carry it, or its whole name when it is named otherwise
  label: string
  // Its name, as `rw-<letter>`
  name: string
  // Its state. A Codex reviewer's goes by its script's log: busy while a run is under way,
  // failed once the last one failed, and idle otherwise, as once a pause stopped it.
  // Any other's goes by its agent's in the agent list:
  // busy while it runs a turn, is about to, or is held, as on an Agent call of its own,
  // failed once it failed or was stopped,
  // or once the list dropped it with its task out
  // after a run that an error or an interrupt ended, having handed back no report,
  // and idle otherwise, as between its turns,
  // and once it ended or the list dropped it, as a message goes on with it then
  status: 'busy' | 'failed' | 'idle'
  // The task under way, whose result it has not handed back yet, unless paused,
  // while it is busy on it, or idle with it out, as when its turn ended with no result:
  // a first review, or a check of what was updated since, fixes and other changes alike.
  // A row neither busy nor idle leaves it out.
  task?: 'reviewing' | 'verifying'
  // When it started on that task, or busy with no task out,
  // when the newest message of its talk went to it, else when it started finishing:
  // when its last task ended, by its result or its pause, in milliseconds since the epoch
  since?: number
  // While on that task, when its round began, before any pause that cut it short,
  // and when its round's clock would have started had no pause stopped it,
  // from which the pane works out how long the round has run, in milliseconds since the epoch
  roundAt?: number
  roundSince?: number
  // While busy with no task out, whether a message went to it
  // since its last result or pause, so that it talks rather than finishes its last task
  isTalking?: boolean
  // When it started, as its entry in the settings file gives it, else when it got its first task,
  // in milliseconds since the epoch
  startedAt?: number
  // The model it last ran with, else the one it was started with, such as `Opus 5.5`,
  // and the effort it was started with, such as `max`
  model?: string
  effort?: string
  // How many tasks it was given, first reviews and checks alike,
  // with a paused task and the task sent next, which goes on with it, as one
  rounds: number
  // How many new findings the results of its last round gave of each severity,
  // as `{ critical: 1, minor: 3 }`,
  // those that carry its letter numbered past its last finding,
  // and as `unrated` those with no severity of the list,
  // in their `- Severity:` fields or at their headings' end,
  // which the rounds table counts under the severities the review file gives them,
  // and shows no counts while the review file gives any of them no severity
  lastSeverities?: Record<string, number>
  // When its last result that counted in a round came, in milliseconds since the epoch
  lastResultAt?: number
  // How long its round under way ran so far, else the paused one's while no task is out,
  // else its last round, and how long the round before that one took, in milliseconds,
  // each from when its clock started to its result,
  // with what the paused tasks in it ran, each before its pause and on to its late result
  roundMs?: number
  prevRoundMs?: number
  // How long its last round that ended took, in milliseconds
  lastRoundMs?: number
  // How long all its rounds took, in milliseconds, each from when its clock started to its result,
  // the round under way so far included, and what its paused tasks ran
  totalMs?: number
  // The tokens it and its subagents used while the review was known,
  // and in its round under way, else the paused one's while no task is out, else its last one,
  // from when its clock started to its result,
  // or, once the round goes on with paused tasks,
  // from when the reviewer was last freed of the task under way,
  // unless it was idle since a result that left it no task out,
  // with what the paused tasks in it spent, each before its pause and on to its late result,
  // with their cost, as for Tokens
  tokens?: Tokens
  roundTokens?: Tokens
  // How many of its subagents work now
  subagents?: number
  // How full its context window is, as its last response reported it
  context?: Context
  // Whether Codex runs it, as its entry in the settings file says
  isCodex?: boolean
  // Whether it alone is paused while the others go on, as its entry in the settings file says,
  // and whether the limit of Codex's plan paused it, rather than the user
  isPaused?: boolean
  isAtLimit?: boolean
  // When a pause of the review or of it took its last task out, in milliseconds since the epoch,
  // while the review or it stays paused and it is idle, holding only paused tasks
  pausedAt?: number
}

// Tokens a session used: input, cache writes included, which leaves out cache reads, and output,
// with the cost in US dollars, as Claude Code estimates it, where known, of all its requests,
// which takes in what the token counts leave out,
// as cache reads, fees and requests that are no step, as a web tool's or auto mode's classifier's,
// or for the developer, the session's cost that no reviewer's tree took,
// every mod's `$.model` calls among it,
// or, where the agent list gives no agent's cost,
// the session's cost as it rose up to each of the agent's responses, other loops' requests among it
export type Tokens = { input: number; output: number; cost?: number }

// How full a session's context window is: the input tokens its last response was answered over,
// and their share of the window in whole percent, when the window is known,
// or the engine's estimate of them before a first response, as after a compaction
export type Context = { tokens: number; percent?: number; isEstimate?: boolean }

// The fixing session, which the pane calls the developer:
// the model and the effort it last ran with,
// when the review began, in milliseconds since the epoch,
// how long its turns took since then, in milliseconds,
// the tokens that no reviewer's tree used since then, its own and its other subagents',
// with their cost, as for Tokens, how full its context window is,
// and how many of its subagents work now, outside the reviewers' trees
export type Developer = {
  model?: string
  effort?: string
  startedAt?: number
  totalMs?: number
  tokens?: Tokens
  context?: Context
  subagents?: number
  // Its rounds: the reports it sent, one per round, as a /check-fixes task at a new snapshot,
  // or again at the round's snapshot to a reviewer that answered a task of the round,
  // a paused one counting as the one under way until its late check comes back
  // or the next round begins, which takes its number,
  // counted on in a later review of a file from one past the highest `- Round:` the file holds;
  // what it does in the round under way and since when,
  // as fixing during its turns, but for its waits on the user within them,
  // once a result of the round found something other than a question for the user,
  // until the next round starts, a reviewer is launched on a full review with no task out,
  // or the review pauses, or listening otherwise, as the row shows it neither idle nor paused;
  // while the round's fixing goes on, how long its fixing that ended since that result took,
  // and while it fixes, when that fixing started, from which the pane adds the time since;
  // and how long its last fixing took, and the one before it,
  // each the time of its turns but for its waits on the user within them,
  // from a round's first result that found something other than a question for the user
  // to the next round's start, a launch on a full review with no task out, or a pause
  rounds?: number
  state?: 'fixing' | 'listening'
  since?: number
  fixSince?: number
  fixMs?: number
  lastFixMs?: number
  prevFixMs?: number
}

// A reading of the plan's usage, as this session last measured it or fetched it for the account:
// when it was taken, in milliseconds since the epoch,
// and its windows, such as `five_hour` at 34 percent, with when each resets
export type Usage = {
  at: number
  windows: { kind: string; percentUsed: number; resetsAt?: number }[]
}

// The weekly usage of the plan that Codex runs on, as Codex last told it, and when it resets
export type CodexUsage = { percentUsed: number; resetsAt: number }

// A repository of the review, with its snapshot, as the last task the fixing session sent names it,
// in its checkout: the one the settings file's nothingNewAt names, as after a merge,
// else the worktree the task names with its snapshot
export type Snapshot = {
  // The repository, by the name of its main worktree's folder,
  // and the branch checked out in its checkout,
  // or the branch that a rebase under way detached it from, or `detached` when it has none,
  // or empty when git fails to tell
  repo?: string
  branch?: string
  // Its snapshot in that task
  commit: string
  // Whether a snapshot taken now in its checkout would hold a tree other than that commit's,
  // and other than that of the settings file's snapshot of a change with nothing new to review,
  // when the file gives one;
  // absent when it is not known, as while the pane first works it out, which isChecking says,
  // when git fails at it, or when no checkout is named, by nothingNewAt or the task
  hasNewChanges?: boolean
  isChecking?: boolean
}

export type Board = {
  reviewers: Reviewer[]
  developer?: Developer
  snapshots: Snapshot[]
  // Where to open the review file from, and its path there,
  // as the review-file skill's command to open it gives them
  reviewFile?: { dir: string; file: string }
  // Whether this session's cost took in a model of no known price at another model's rates,
  // the note `/cost` prints
  hasUnknownPrice?: boolean
  // Whether Claude Code does not give this session's cost, as where its host keeps no cost ledger,
  // so that the board holds no costs
  hasNoCost?: boolean
  // How many of the review file's findings have each status,
  // by its name in lowercase, such as fixed,
  // and by the letter they carry, or the label of findings from outside the reviewers, as XIG
  statuses?: Record<string, Record<string, number>>
  // How many of the findings that statuses counts have each severity, critical, major or minor,
  // in their `- Severity:` fields, else at their headings' end, as older review files give it,
  // by the letter or the label they carry, as for statuses
  severities?: Record<string, Record<string, number>>
  // How many of the findings that statuses counts have each category
  // of the format-findings skill's list, in their `- Category:` fields,
  // else first in the parentheses at their headings' end,
  // by the letter or the label they carry, as for statuses
  categories?: Record<string, Record<string, number>>
  // The findings that a count leaves out for what they lack,
  // each lack once with the first three findings that have it and how many more do,
  // as "A1, A2, A3 and 642 more have no `- Status:` field under the heading":
  // a `- Status:` field under its heading with a status of the review-file skill's,
  // or a `- Severity:` or `- Category:` field with one of the format-findings skill's lists,
  // or in an older review file the same in the parentheses at the heading's end,
  // and those whose heading is in a code fence, which count as no finding.
  // One with no letter in its ID is named for its status as any other,
  // and for the missing letter too, which the message to this session leaves out,
  // as the review-file skill allows such an ID.
  // The board holds neither these nor the counts while the review file has not read.
  uncounted?: string[]
  // What names the review file's level-3 headings that name no finding, as set-fields reads them,
  // as "`### Notes` names no finding, so set-fields edits nothing in the review file",
  // which the board holds while it holds the counts
  unnamed?: string
  // Whether the review file is a review of a colleague's MR,
  // by the sentence the review-human skill puts in its header,
  // for which the findings table shows the posted column, as it does once a finding is Posted
  isHumanReview?: boolean
  // Whether the settings file says the review is paused
  isPaused?: boolean
  // The window at whose limit the review is paused, as `five_hour`,
  // whether that pause lifts by itself or waits for the user,
  // or none while the user paused the review otherwise
  pausedWindow?: string
  // The shares of the plan's weekly and 5-hour usage at which the review pauses, in percent,
  // as the settings file gives them
  weekLimit?: number
  fiveHourLimit?: number
  // The share of the weekly usage of Codex's plan at which the Codex reviewers pause, in percent
  codexLimit?: number
  // Whether the pause at each limit lifts by itself, as the settings file says
  autoresume?: { week: boolean; fiveHour: boolean; codex: boolean }
  // A failure that keeps the rows from being current,
  // such as a poll that failed or a settings file that does not parse,
  // and when it began, in milliseconds since the epoch
  error?: { text: string; since: number }
}

declare module 'claude-code' {
  interface PluginState {
    autoreview: {
      board: Shaped<Board>
      usage: Shaped<Usage>
      // The usage of Codex's plan, read and shown while the review has a Codex reviewer.
      // It is null until a read first gives the week's usage and its end,
      // and while Codex tells of no weekly window,
      // and stays as last read once the last Codex reviewer has gone.
      codexUsage: Shaped<CodexUsage | null>
      // Whether the user closed the Cockpit by hand,
      // so that it stays closed until `/autoreview-cockpit`
      closed: Shaped<boolean>
      // Whether the user closed the findings pane by hand,
      // so that it stays closed until `/autoreview-findings`
      findingsClosed: Shaped<boolean>
      // The panes by their IDs in the order this plugin found them placed,
      // which the tabs follow
      placedOrder: Shaped<string[]>
      // The path of this session's review file,
      // whose settings file gives this session's ID as `devSession` and holds a reviewer,
      // as a write, a message, a launch or a command of its own named it or its settings file,
      // as the store recalled it after a restart, or as found in the repository's review folder;
      // empty until then, and again once the settings file gives another session's ID
      // or holds no reviewer,
      // or the review file or the settings file is gone
      review: Shaped<string>
      // Whether the Cockpit shows tokens as input and output,
      // with each agent's estimated cost beside them, or the estimated costs in their place
      unit: Shaped<'tokens' | 'dollars'>
      // The main loop's turn in which the plugin refused this session's first launch of a reviewer
      // outside Claude Code's fullscreen renderer, by its ID, '' for one before any turn,
      // as it refuses every other launch of that turn too,
      // until the user answers a question of the AskUserQuestion tool in it,
      // per its tool.call hook, which then adds ` answered` after the ID; null until then
      rendererRefusedIn: Shaped<string | null>
      // For each reviewer told of as quiet, by name: when its tree last did anything then,
      // which marks its quiet stretch, and how long quiet it is to be before the next notice
      quietTold: Shaped<Record<string, { activeAt: number; due: number }>>
      // When this session first nudged each reviewer, by name,
      // in milliseconds since the epoch,
      // with a message that opens "Go on." or "Stop your background runs.",
      // until its turn ends with a report, or a task, a pause or a drop goes to it,
      // so that its row shows it nudging since then,
      // while it is busy, or idle with its task out, and the review runs
      nudged: Shaped<Record<string, number>>
      // When the turn of this session's that this process last noted in the stats started,
      // in milliseconds since the epoch, or 0 before one,
      // so that a turn whose process ended before the turn did counts no fixing
      notedTurn: Shaped<number>
      // The findings that the review file at a path gave the status question, by their IDs,
      // at its last read that worked, for a result that comes while the file does not read,
      // after a reload too; null before such a read, and once the review is forgotten
      questionsRead: Shaped<{ path: string; ids: string[] } | null>
    }
  }
}
