# autoreview

A skill and its plugin that run a code review in the background:
the fixing session starts reviewers, sends each a snapshot of the work, fixes what they find,
and shows them in the Autoreview Cockpit.
`SKILL.md` says how it runs; this file says why it is built so.

## Reviewers are subagents

Each reviewer is a subagent of the fixing session, started with the Agent tool,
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
- Every reviewer runs in the fixing session's permission mode and with its allow and deny rules.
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
