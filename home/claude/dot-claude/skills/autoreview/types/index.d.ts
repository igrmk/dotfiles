// A review session of this session, as the autoreview skill names it: `<session name>-rw-<letter>`
export type Reviewer = {
  // Its letter, such as `A`, as its findings carry it, or its whole name when it is named otherwise
  label: string
  // When neither busy nor waiting, blocked as its job ended its turn needing an answer on a task,
  // failed as its job ended on an error, and idle otherwise,
  // as when its session has ended, or when it asked the user something with no task out
  status: 'busy' | 'waiting' | 'blocked' | 'failed' | 'idle'
  // The task whose result it has not sent yet, unless withdrawn,
  // while it is busy on it, or idle with it out, as while its own background run does it:
  // a first review, or a check of what was updated since, fixes and other changes alike.
  // A row neither busy nor idle leaves it out.
  task?: 'reviewing' | 'verifying'
  // When it started on that task, in milliseconds since the epoch
  since?: number
  // While busy with no task out, whether it took up a message or the user's text
  // since its last result or withdrawal, so that it talks rather than finishes its last task
  isTalking?: boolean
  // When it or a subagent of its last wrote to a transcript, in milliseconds since the epoch,
  // while it is busy, or idle with its task out, and has written nothing for ten minutes since,
  // once the fixing session has nudged it since,
  // with a message with text that is no task and no withdrawal,
  // unless the review is paused,
  // as when it waits on what never comes, on a background run left after its result,
  // or runs a long command; its row then shows it nudging, with how long
  quietSince?: number
  // When it started, as its Attach line gives it, else when it got its first task,
  // else when its session started, in milliseconds since the epoch
  startedAt?: number
  // The model and the effort it last ran with, such as `Opus 5.5` and `max`
  model?: string
  effort?: string
  // How many tasks it was given, first reviews and checks alike, less those withdrawn
  rounds: number
  // How many of the review file's findings carry its letter
  findings: number
  // How many new findings its last result gave, those that carry its letter
  // numbered past the highest its earlier results gave that letter
  lastFound?: number
  // When its last round finished, by its result, in milliseconds since the epoch
  lastRoundAt?: number
  // How long its last round took, in milliseconds:
  // from when its clock started, as the pane shows it while it is busy, to its result
  lastRoundMs?: number
  // How long all its rounds took, in milliseconds, each from when its clock started to its result
  totalMs?: number
  // The tokens it and its subagents used, all told,
  // and in its round under way, else in its last one, from when its clock started to its result
  tokens?: Tokens
  roundTokens?: Tokens
  // How full its context window is, as its last response reported it
  context?: Context
  // The level it was launched with, as its Attach line gives it
  launchEffort?: string
  // When a pause of the review took its task, in milliseconds since the epoch,
  // while the review stays paused and it is idle with no task out
  pausedAt?: number
}

// Tokens a session used: input, cache writes included, which leaves out cache reads, and output
export type Tokens = { input: number; output: number }

// How full a session's context window is: the input tokens its last response was answered over,
// and their share of the window in whole percent, when the window is known
export type Context = { tokens: number; percent?: number }

// The fixing session, which the pane calls the developer:
// the model and the effort it last ran with,
// when the review began, in milliseconds since the epoch,
// how long its turns that ended since then took, in milliseconds,
// the tokens it and its subagents used since then, and how full its context window is
export type Developer = {
  model?: string
  effort?: string
  startedAt?: number
  totalMs?: number
  tokens?: Tokens
  context?: Context
}

// A reading of the plan's usage, as a session's last response reported it:
// when it was taken, in milliseconds since the epoch,
// and its windows, such as `five_hour` at 34 percent, with when each resets
export type Usage = {
  at: number
  windows: { kind: string; percentUsed: number; resetsAt?: number }[]
}

// A repository of the review, as a checkout line of the review file names it,
// with its snapshot in the last task the fixing session sent
export type Snapshot = {
  // The repository, by the name of its main worktree's folder,
  // and the branch checked out in the snapshot's worktree,
  // or the name of the worktree's folder when it is detached;
  // when that worktree is gone, its folder's name, as isGone says, and no branch
  repo?: string
  branch?: string
  // Absent when that task names no snapshot of the repository, or no such task is known
  commit?: string
  // Whether a snapshot taken now in its worktree would hold a tree other than that commit's,
  // and other than that of the review file's snapshot of a change with nothing new to review,
  // when the file gives one;
  // absent when it is not known, as while the pane first works it out, which isChecking says,
  // or when git fails at it
  hasNewChanges?: boolean
  isChecking?: boolean
  // Whether its worktree is gone, which leaves its repo the name of the worktree's folder
  isGone?: boolean
}

export type Board = {
  reviewers: Reviewer[]
  developer?: Developer
  snapshots: Snapshot[]
  // Whether the review file says the review is paused
  isPaused?: boolean
  // The shares of the plan's weekly and 5-hour usage at which the review pauses, in percent,
  // as the review file gives them
  weekLimit?: number
  fiveHourLimit?: number
  // A failure of the pane's own that keeps the rows from being current,
  // such as `claude agents` failing, and when it began, in milliseconds since the epoch
  error?: { text: string; since: number }
}

declare module 'claude-code' {
  interface PluginState {
    reviewers: {
      board: Shaped<Board>
      usage: Shaped<Usage>
      // Whether the user closed the pane by hand,
      // so that it stays closed until `/autoreview-cockpit`
      closed: Shaped<boolean>
      // The directory where the work is, as the worktree this session stepped out of, keeping it;
      // empty until the session first enters or leaves a worktree or takes a snapshot,
      // or takes the directory of the session it went on from
      workDir: Shaped<string>
    }
  }
}
