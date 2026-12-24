# autoreview

A skill and its plugin that run a code review in the background:
the fixing session starts reviewers, sends each a snapshot of the work, fixes what they find,
and shows them in the Autoreview Cockpit.
`SKILL.md` says how it runs; this file says why it is built so.

## Reviewers are subagents

Each reviewer but a Codex one is a subagent of the fixing session, started with the Agent tool,
not a background session of its own, started with `claude --bg`, because:

- The fixing session sends a reviewer a task with `SendMessage` and gets the result as its report,
  while background sessions need names, resumes, launch flags and messages between sessions.
- A reviewer's permission prompts show in the fixing session, where the user answers them,
  while a background session waits as blocked until the user attaches to it.
- The plugin learns the reviewers' states in its own process, from `$.agent.list()`,
  while background sessions need a `claude agents --json --all` process per look.
- A terminal that supports the OSC 7501 program status protocol, as kitty 0.51 does,
  shows the fixing session as working while a reviewer works, after the session's turn has ended,
  while a background session shows in no terminal that is not attached to it.
  A terminal without the protocol gets the state in its tab title instead,
  which turns idle as the turn ends.
- A review still outlives the fixing session's process:
  a reviewer's transcript keeps its context,
  and `SendMessage` to its agent ID starts it again, even in a later run of the fixing session.

What it costs:

- The user cannot attach to a reviewer, and reaches it only through the fixing session.
- Every reviewer but a Codex one runs in the fixing session's permission mode
  and with its allow and deny rules.
- A reviewer's run under way stops as the fixing session's process ends,
  unless that session runs in the background, and goes on only once the fixing session runs again.
- A subagent's prompt cache lasts five minutes, less than a reviewer waits between tasks,
  so the plugin gives reviewers an agent type, `autoreview:reviewer`, whose cache lasts an hour,
  or five minutes while the Claude subscription uses usage credits.
- Claude Code refuses to switch renderers with `/tui` while a reviewer runs,
  and the Cockpit works only in its fullscreen renderer,
  so in another renderer, the plugin refuses the first reviewers' launches until the next turn,
  or until the user answers a question of the AskUserQuestion tool in that turn,
  for the user to switch first, as later the user can switch only while no reviewer runs,
  as after a round that leaves nothing or once every reviewer has paused its task.

## Codex reviewers go by a script

The fixing session talks to a Codex reviewer through the `codex-reviewer` script,
which runs `codex exec` once per message on one thread,
not through a Claude subagent that relays the messages,
as a relay costs Claude's tokens for each message and report, and may reword them.

- No hook of the plugin sees what Codex does,
  so the script logs each message, report and end of a run beside the review file,
  and the plugin notes the log's new lines as it notes the other reviewers' messages and reports.
- No permission prompt can reach the user from `codex exec`,
  so Codex's Auto-review answers them, by `--approve-for-me`,
  which holds Codex about as much as auto mode holds the other reviewers:
  its commands read any file, SSH keys included,
  and those that need more than its sandbox are checked.
  A permission profile that denies a path would protect the keys,
  but Codex then runs the allowed commands in the sandbox too, which stops SSH.
  The rules above each message name the deny rules of Claude Code's settings instead.
- Of the fixing session's environment, Codex gets `HOME`, `USER`, `PATH` and `SSH_AUTH_SOCK` alone,
  as the other variables may hold secrets.
- Codex searches the web in OpenAI's stored copy of it, `--web-search cached`,
  so that a search or a page it reads reaches no site.
- `codex exec` does not tell how much of the plan's usage is spent,
  so the plugin asks Codex's app server, `codex app-server`,
  for the Cockpit's row of the plan `Codex` and for the limit on that plan's week.
  Asking spends none of it.
- The script moves the reviewer's worktrees to the snapshots,
  as Codex's sandbox keeps git's data read-only.

## Every task names the review file

Every task carries the line "The review file is <path>.":

- The plugin builds a new reviewer's worktree path from the review file's name,
  `<main worktree>/.claude/worktrees/<review>-rw-<letter>`,
  and refuses to start the reviewer when that worktree is missing,
  rather than reading a worktree path from the task,
  which could name any folder, where the reviewer would stay for good.
- A reviewer reads there a finding that a task names without giving it whole.

## A report's findings come in one file

A report that names findings, or goes out while some are open, question, disputed or posted,
names its round file, as `<review>.<commit>.round.md`,
which the `findings` script copies from the review file:
the whole findings the report covers and the open, question, disputed and posted ones,
which each reviewer reads in one read, with the Read tool's `allow_large`.
Each read of a reviewer sends its whole context again, which costs,
at Opus 5.5's prices of $0.20 per million tokens of cache reads,
$8 of 1-hour cache writes and $20 of output:

- Finding by finding in the review file, with `grep` and slices of a 1 MB file,
  round 89 took 47 reads of about 200k tokens of context each, 9.5M tokens, about $1.90.
- In the report, the fixing session would write round 89's findings
  and the open, question, disputed and posted ones, 15k tokens,
  once per reviewer, as `SendMessage` takes one recipient and no file,
  47k tokens of output, about $0.95,
  and they would stay in its context, about $0.40 to cache and $1 a round to read again,
  until a compaction.
- One file read in one read: about 300k tokens of context per reviewer, about $0.20 a round.

The findings' text enters each reviewer's context in every way, at the same cost.
So the report does not repeat
what the findings' `- Fix:`, `- Accepted:` and `- Declined:` fields say.
