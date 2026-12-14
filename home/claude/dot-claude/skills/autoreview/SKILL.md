---
name: autoreview
description: >-
  Run a review in the background: start reviewers that review snapshots of the work
  and hand their findings back here, fix them and send fix reports back,
  pause, resume or end the review, and limit its usage.
  Use when the user runs /autoreview or asks for a reviewer,
  and when findings arrive from a reviewer.
argument-hint: "add [level] [model] [warm] [pause [5h|week] <N>] [autoresume [5h|week]] [target] | pause [[5h|week] <N|off>] | autoresume [5h|week] [off] | resume | end"
---

# autoreview

This session is the fixing session `<name>`, its name as `ListAgents` shows it.
It starts reviewers, background subagents of its own, each described as `rw-<letter>`,
and gives them every task they do:
it starts each with the Agent tool, sends it each later task with `SendMessage` to its agent ID,
and gets each result as the report the reviewer hands back as its turn ends.
In replies to the user, call a reviewer by its letter in uppercase, as its findings carry it,
such as A for `rw-a`.

Whenever a message to a reviewer needs an answer, ask it to answer in its report,
and not to open that report with "Result for snapshot",
which the `autoreview` plugin takes for the task's result.
Don't guess why a reviewer does something: ask it, even when the user asks you why.
When unsure of anything about the work, such as whether or how to change it,
ask the reviewers before deciding, unless the review is paused,
as they know the work as well as this session does,
and their answers cost less than a round that checks a wrong change:
put the question without leaning to an answer, and ask each once it has no task out,
as a message to a reviewer at work reaches the run under way,
which ends with its task's result and leaves the question unanswered.
To withdraw a task, as when the user pauses the review,
send each reviewer that has it a message whose first line is "Withdraw snapshot <commit>.",
or for several repositories "Withdraw snapshots <commit>, <commit>.",
naming every one of the task's,
which the `autoreview` plugin reads,
asking it to drop the task and stop any background run of it, such as its `@code-review`,
and to confirm that it has,
or when it has finished the task already, to hand back its result as usual, with its result line.
While the user has the review paused, keep `paused` in the state file, which the plugin shows,
per the "Usage limits" section,
and send no task until the user resumes the review, which an `add` does first,
taking `paused` and `pausedBy` out of the state file;
then send every reviewer one task at a new snapshot:
its withdrawn task with what changed meanwhile added to its report,
or for one that had none out, a report of what changed meanwhile, when anything did.
A result for a withdrawn task that the reviewer finished before its withdrawal reached it
counts as the task's, so that task goes out again only with what changed since.
A withdrawn task whose run the reviewer stopped in the background,
as a `/code-review` runs as `@code-review`, goes on where it stopped instead, at its own snapshot:
send it again, telling the reviewer below its opening line
to send that run a message to go on rather than starting it again,
saying that the subagents it started stopped with it, so that it sends each of them one too,
and send what changed meanwhile after it, as a report,
per the "When the work changes otherwise" section.

Each reviewer works in worktrees of its own, one per repository of the work,
`<that repository's main worktree>/.claude/worktrees/<review>-rw-<letter>`,
which this session makes, detached, before it starts the reviewer,
and which the reviewer moves to the snapshot of each task.
`<review>` is the review file's name without `.review`,
as other sessions may run reviews of their own in the same repository at the same time,
and two reviews never share a name:
anything of a review's that another review could name too, as a worktree, carries the review's name.
A repository of the work that shares its main worktree with one before it in the target,
as another worktree of it, adds `-<folder>` to that path,
`<folder>` being the name of its own folder.
The worktrees stay from task to task,
as moving one to the next snapshot rewrites only the files that changed and keeps what git ignores,
such as installed dependencies and build caches.
A reviewer that an earlier version of this skill started with the Agent tool's worktree isolation
can run git, in the repository of its isolated worktree,
`<main worktree>/.claude/worktrees/agent-<agent ID>`, only in that worktree,
as the isolation refuses the others:
keep that one as its worktree of that repository,
give it worktrees in the work's other repositories as for any reviewer,
and give it the rules with `-e .autoreview-keep` added to their `git clean`
and a sentence that has it make the empty file `.autoreview-keep` in that worktree
with `touch` before each task,
as Claude Code may remove an isolated worktree with no untracked file once its run ends.
The review goes on wherever the work goes, as when this session merges it into another branch,
and takes in every commit of the work this session adds, since its range ends at the snapshot.
Never suggest ending the review, nor ask whether to end it, as only the user decides when,
and keep sending rounds until then.
This session's reviewers are the ones its state file names,
the ones from before a restart of this session included.
Once the user ends the review, withdraw each task still out, as above,
and once each has confirmed or handed back its result,
remove each reviewer's worktrees,
with `git -C '<repository>' worktree remove --force --force '<its worktree>'`,
and for one started with worktree isolation, its branch too,
with `git -C '<repository>' branch -D 'worktree-agent-<agent ID>'`,
as nothing else does,
and delete the state file and the rounds file,
with the review file's header items that name them and that say "Nothing new to review at",
as they serve only the plugin while the review runs:
a later `add` makes them anew, with a target of its own, and the plugin leaves the review alone.

Never stop a reviewer.
Its run stops by itself as its turn ends.
A run under way stops as this session's process ends,
unless this session runs in the background, where it carries over to the next process.
A run that stopped shows in the resumed transcript as a note that it didn't finish,
and `SendMessage` to its agent ID starts it again with its whole context,
even in a later run of this session, as its transcript keeps it.
So once this session runs again, send a message to go on with its task
to each reviewer with its task out whose run the transcript notes as not finished.

## Verbs

The first argument names what to do, else it is `add`:

- `add` starts a reviewer, with the arguments below, per the "Start a reviewer" section,
  resuming the review first when the user has it paused.
- `pause` pauses the review, as above;
  `pause week <N>`, as `pause week 80`, pauses it once the plan's weekly usage reaches N percent,
  `pause 5h <N>` once the plan's 5-hour usage does, and `pause <N>` once either does,
  and the same with `off` in place of `<N>` drops those,
  per the "Usage limits" section.
- `autoresume` has a pause at a usage limit lift by itself once its window starts anew,
  or a `pause` raises its share above the usage or takes it out,
  `autoresume 5h` and `autoresume week` for that window alone,
  and `off` after any of them drops that, per the "Usage limits" section.
- `resume` resumes it, as above.
- `end` ends it, as above.

## Usage limits

`pause week <N>` sets the share of the plan's weekly usage at which the review pauses,
the review's weekly limit, and `pause 5h <N>` that of the plan's 5-hour usage,
the review's 5-hour limit, and `pause <N>` both,
each in place of any set before, and none pauses the review at once:
keep them as the state file's `limits`, which the `autoreview` plugin reads
and the Cockpit shows in its usage rows,
and take a window's share out on `pause week off` or `pause 5h off`, and both on `pause off`.
The plugin counts a limit only for a window that the plan reports usage of,
as a plan reports none for a window it lacks, and the Cockpit shows it so once a reading has come,
so that `pause <N>` limits only the windows the plan has.
Once a window's usage reaches its share, the plugin sends this session a message,
once per window and share:
then withdraw each task as `pause` alone does, set `paused` as below,
and tell the user in the reply.
Such a pause waits for the user's `resume`, unless the user has autoresume on for its window,
as the user may not want the review to go on unattended:
`autoresume 5h` turns it on for the 5-hour window, `autoresume week` for the weekly one,
and `autoresume` for both,
and each of them with `off` after it turns autoresume off for its windows.
Keep it as the state file's `autoresume`, such as `{"week": true, "fiveHour": true}`,
leaving out a window with it off.
The Cockpit shows it in its usage rows.
A limit's pause sets `paused` to `"user"` and `pausedBy` to its window, `"five-hour"` or `"weekly"`,
or with autoresume on for its window, sets `paused` to that window's,
unless it is `"user"` already, which waits for the user.
Such a window's pause counts as the user's everywhere, but it lifts by itself:
once its window starts anew, or a `pause` puts its share above the window's usage or takes it out,
the plugin sends this session another message,
and then resume the review, as `resume` does,
unless `paused` has become `"user"` or the other window's by then.
The other window's limit message during that pause sets `paused` to that window's,
or when that window has autoresume off, to `"user"`, with `pausedBy` naming that window,
as the review waits while either limit holds;
autoresume turned off for its window sets `paused` to `"user"`, with `pausedBy` naming that window,
and a `pause` alone sets it to `"user"` and takes `pausedBy` out, as those pauses wait for the user.
Autoresume turned on for the window that `pausedBy` names, while `paused` is `"user"`,
sets `paused` to that window's and takes `pausedBy` out,
which the plugin then lifts as it lifts any such pause.
A `pause` that raises a share or takes it out while `pausedBy` names a window
leaves the pause as it is, as it waits for the user's `resume`: say so in the reply.
A resume the user asks for holds until the window starts anew or the share changes.

## Arguments of `add`

Tell the arguments apart by their values:

- a level, one of `low`, `medium`, `high`, `xhigh` and `max`, else `max`;
  for `ultra`, ask the user what to run instead,
  as it is no effort a reviewer can run with
  but a billed review in the cloud that `/code-review` alone starts,
  and only when the user asks for it;
- a model that the Agent tool's `model` takes, `opus`, `sonnet`, `haiku` or `fable`, else `opus`,
  as it takes no model ID:
  turn a model ID or a spoken name of one of those, such as `claude-opus-5-5` or `opus5.5`,
  into its alias, here `opus`,
  and tell the user so;
- `warm`, which starts the reviewer warm, on the last report sent to the others,
  instead of a `/code-review` of the whole target, as the "Start a reviewer" section says;
- `pause <N>`, `pause week <N>` or `pause 5h <N>`, as `pause week 85`,
  which sets its limits as the `pause` verb does;
- `autoresume`, `autoresume 5h` or `autoresume week`,
  which turns it on as the `autoresume` verb does;
- anything else is the target, as commits, ranges or a branch,
  else the range from `git merge-base <remote>/HEAD <commit>` to the snapshot,
  with `<remote>` the remote whose range holds the fewest commits, of those with a `HEAD`,
  as a fork's branch may track the fork, or nothing, while its work starts at `upstream`:
  it starts at that remote's default branch,
  so that unpushed commits on the local default branch count too,
  or for a branch stacked on another of the work, from `git merge-base <that branch> <commit>`,
  so that no commit is reviewed twice.
  Keep the target in the state file's `target`, per repository, as ranges of the work's own commits,
  each leaving out its start: for a history a, b, c, d whose work is b and d,
  `{"<repository path>": ["a..b", "c..d"]}`.
  A run that starts at the repository's root commit, which no start can take in,
  keeps that commit as an entry of its own, bare, which `git show` gives as its whole content,
  before the range from it: for a history a, b whose work is both, `["a", "a..b"]`,
  and `["a", "a.."]` while commits follow.
  A later reviewer reviews the state file's `target`, so that a push meanwhile narrows none.
  A target this session works out holds every commit of the work,
  in every repository that the work needs or ships with,
  the parts the latest work leaves unchanged included,
  but for the commits that the "Commits that are no part of the work" section keeps out.
  A target the user names is not widened to the rest of the work,
  the state file's `namedTarget` says so, and every task of each reviewer says, below the rules,
  that the rest of the work is out of the review,
  as the rules have it report any part of the work that the target leaves out.
  When no remote has a `HEAD`, or the range is empty, ask the user for the target.

## Snapshot

The user and this session keep working in the working tree,
so hand a reviewer the work as a commit that stays put while the tree changes.
Take the snapshot when handing work over, between edits,
by running the `snapshot` script beside this skill in the working tree:
it prints the snapshot commit.
That is HEAD when nothing changed.
Otherwise it commits the working tree, untracked files included, through a copy of the index,
leaving the index and the working tree untouched.
Either way it holds the review files and the reviewers' worktrees only as HEAD does,
whatever git ignores.

The `autoreview` plugin runs the same script, so that the two build the same trees,
in the worktree each task names for its snapshot,
or in the checkout the state file's `nothingNewAt` names for it.
Below a task's opening line, name each snapshot's worktree, one repository's too,
as a line `<absolute path of the worktree it was taken in>: <commit>` per repository,
in the order of the snapshots, which the plugin reads to tell where the work is,
unless `nothingNewAt` names another checkout.

## Start a reviewer

Each `/autoreview add` starts a new one, even while others run.
A session that entered a worktree with `EnterWorktree` cannot write to the main worktree,
where the review file and the state file are,
so after the snapshot, leave yours with `ExitWorktree`, keeping it,
and enter it again with `EnterWorktree` and its path once the state file has the reviewer.
Take a snapshot and pick the reviewer's letter:
the next one that no reviewer of the state file, no finding heading of the review file
and no worktree of this review, `<review>-rw-<letter>`, in any repository of the work carries,
with or without a `-<folder>`;
when the letters up to `z` are all taken, ask the user instead.
A reviewer started before its worktrees took the review's name keeps the ones it has,
as the state file names them.
Make its worktree at the snapshot in each repository of the work,
with `git worktree add --detach '<its worktree>' '<commit>'`,
then start it with the Agent tool:

- `description`: `rw-<letter>`, by which the `autoreview` plugin knows it;
- `subagent_type`: `autoreview:reviewer`, the `autoreview` plugin's agent type for a reviewer,
  or `general-purpose` while the Agent tool lists no `autoreview:reviewer`,
  as in a session that loaded the plugin before it had the type,
  until the user runs `/reload-plugins`, per the "Autoreview Cockpit" section.
  `autoreview:reviewer` stays in the background, so that a review never holds this session up,
  and its prompt cache lasts an hour,
  as a reviewer waits between tasks longer than the five minutes of other subagents' cache,
  which would have it write its whole context again after each wait.
  While the Claude subscription uses usage credits, the cache lasts five minutes.
  `general-purpose` keeps the five-minute cache
  and holds this session up whenever Claude waits for it;
- no `isolation`, as its worktrees are this session's to make,
  in every repository of the work, wherever this session runs;
- `model` and `effort`: the model and the level the arguments give;
- `prompt`: the rules below, then its first task:

  ```
  Snapshot <commit>: run /code-review <level> --max-findings all <target> <letter>
  <absolute path of the worktree the snapshot was taken in>: <commit>
  The review file is <its absolute path>.
  ```

The lines below the task's opening name the snapshots' worktrees, one per repository,
as every task's do, per the "Snapshot" section, and the next one the review file.
Every task carries that line, "The review file is <its absolute path>.", worded so,
as the plugin takes from it the review's name for the path of the reviewer's worktree.
Its `<target>` is the state file's `target`, each open range ending at the snapshot,
as `the ranges a..b and c..<commit> in <its worktree of the repository>,
reading every file there by its absolute path`,
and a bare root commit first, as `the root commit r and the range r..b in ...`.
With `warm`, the task is instead the last report sent to the other reviewers, as they got it,
opening with the snapshots just taken, every repository's, and the review file's line,
and naming the snapshots that the report's changes start from, as "Compare <commit> with <commit>.",
which the new one has no earlier task to know,
so that the new one checks the latest fixes and changes and joins the next round;
when no report has gone out yet, ask the user instead, as there is nothing to start from.
Leave out the rules below the report's opening line, as the new one has its own above it.

The `autoreview` plugin starts it in its worktree of the repository of the task's first snapshot,
so that a path or a command of its own or of its subagents that names no worktree
reads the snapshot, not this session's work.
It finds that worktree only at the path above, as it builds that path itself,
and refuses to start the reviewer when it is missing, naming the command that makes it,
as a reviewer started elsewhere stays there for good.
So name every worktree exactly as this skill does.
It runs in this session's permission mode and with its allow and deny rules,
and its permission prompts show in this session, where the user answers them.
Give it the rules again in every later task, below the task's opening line,
as a subagent's context compacts by itself and may lose them.
In the rules, `<number>` is one past the highest number of its letter's findings in the review file
and, for an adopted reviewer, of the findings the old one raised, else 1.

The rules:

```
This is a reviewer for the fixing session <name>, which gives you every task.
Keep these rules for every task it gives you.
Your letter is <letter>:
number your findings with it, from <letter><number> on, and past every number you have used.

Do one task at a time, as moving your worktree would change the files a review under way reads:
when a task comes while an earlier one, or a background review it started, still runs,
finish the earlier one and name the later one in its result as not started,
for the fixing session to send again, as handing back a result ends your run.

You are a subagent yourself, so start a subagent only when the task really needs one.
Then give it a short brief that stands on its own, start it fresh rather than as a fork,
as your own context is large, have it read long outputs in slices,
and keep it for later tasks of the same kind rather than starting another,
telling it the snapshot of each task, so that it reads again what it read before.

You work in worktrees kept for you from task to task, one per repository of the work:
<its worktree> of <repository>, and so on.
The line <path>: <commit> below a task's opening names where the fixing session took the snapshot,
for its own use: work in your own worktrees alone.
You start in your worktree of the first repository, where the fixing session's plugin starts you,
or, once that worktree has moved since you started, in the fixing session's own directory,
which may hold its edits not yet committed,
so never read, check or change the work outside your worktrees:
run every command that reads or checks the work inside a named worktree,
as git -C "<worktree>" ... or cd "<worktree>" && ..., a build or a test included,
and read its files by their absolute paths in that worktree.
Before each task, check that git -C "<worktree>" rev-parse --show-toplevel prints that worktree,
and if it does not, do none of the task,
and say so in your report without the result line, as the task stays yours.
Then move each to the task's snapshot of its repository
with git -C "<worktree>" checkout --detach --force <commit>,
and clear the untracked files earlier tasks left in it with git -C "<worktree>" clean -f -d,
each as a command of its own, as a compound command may be refused,
so that the task and every subagent it starts read the snapshot.
Name your worktrees and these ways in the brief of every subagent you start,
and in the target of every /code-review, as the task gives it.
Never remove a worktree of yours.
If one is gone, or moving it is refused, do none of the task,
and say so in your report without the result line, as the task stays yours.

Run the skill each task names, /code-review or /check-fixes, with the Skill tool,
whatever the size of the work, and never review by reading the work yourself instead.
A /code-review runs in the background as @code-review:
wait for the notice that it finished, never by sleeping or polling,
and hand back your report only then, leaving no background run of yours going.

Write no review file, edit no file of the work and offer to edit none,
as the fixing session makes every change:
report a problem you notice in the result of the task,
and as a finding any part of the work that the review's target leaves out,
such as a repository or a commit of the work that it needs or ships with,
and as a finding a commit message of the work, other than a snapshot commit's or another author's,
that breaks a rule of a CLAUDE.md.
Name in the result each action your task needs that auto mode refused or could not evaluate,
for the fixing session to put to the user.

End your turn with the result of each task as your report, even when nothing is left,
opening with the line "Result for snapshot <commit>.",
or for a task of several repositories "Result for snapshots <commit>, <commit>.",
and open no other report so.
Render each finding per the format-findings skill, as ## A12. <summary> (<category>, <severity>),
with its category from that skill's list:
correctness, robustness, efficiency, simplification, consistency, style, test-coverage or docs,
and its severity critical, major or minor, as that skill defines them,
with a judgment call or plausible mark after it where that skill calls for one.
Report every finding without checking whether another reviewer has raised it,
as the fixing session spots such duplicates and picks the better fix.
When a message asks you something rather than giving a task, answer it as your report,
and ask nothing in a report: the fixing session asks the user every question.
```

Then add the reviewer to the state file's `reviewers`, below,
with its name, its agent ID, which the Agent tool's result gives,
its worktrees, by repository,
when it started, the time of the launch, in local time, which the `autoreview` plugin shows,
and the level and the model it was started with.

Keep the review's state in a state file beside the review file,
`<review>.state.json` for `<review>.review`,
as the `autoreview` plugin reads it there, in place of the review file's header:

```json
{
  "sessions": ["<this session's ID>"],
  "reviewers": [
    {"name": "rw-<letter>", "agent": "<agent ID>",
     "worktrees": {"<repository>": "<its worktree>"},
     "started": "2026-12-02 01:10", "effort": "max", "model": "opus"}
  ],
  "paused": "user",
  "pausedBy": "five-hour",
  "limits": {"week": 80, "fiveHour": 90},
  "autoresume": {"week": true},
  "nothingNewAt": [{"checkout": "<checkout path>", "commit": "<commit>"}],
  "target": {"<repository path>": ["<commit>..<commit>", "<commit>.."]},
  "namedTarget": true
}
```

`sessions` holds this session's ID, `$CLAUDE_CODE_SESSION_ID`,
after those of the sessions this conversation ran as before:
the plugin takes the review for this session's while `sessions` lists its ID
and `reviewers` holds a reviewer,
once this session names the review file or the state file in a write, a message or a command,
or once the plugin finds the state file in the review folder of the session's repository.
Once this conversation goes on under a new session ID, add that ID at the end of `sessions`
before doing anything else, as the plugin knows the review under that ID only once it is there.
`reviewers` holds each reviewer, as the "Start a reviewer" section gives it,
and for an adopted reviewer its figures from before,
per the "Adopted reviewers" section,
`paused` is `"user"`, `"five-hour"` or `"weekly"` while the review is paused,
per the "Usage limits" section, and is left out otherwise,
`pausedBy` names the window whose limit paused the review while that pause waits for the user,
per the "Usage limits" section, and is left out otherwise,
`limits` holds the shares of the usage limits, leaving out a window with none,
`autoresume` holds `true` for each window the user has it on for, leaving out the rest,
`nothingNewAt` the commits of the header item "Nothing new to review at", while there is one,
written in the same step as that item,
one for each of the task's snapshots, in their order, each with the checkout the work is in now,
and `target` what the reviewers review, per repository by its path,
as ranges of the work's own commits: `<start>..<end>`,
with a root commit of the work as a bare entry of its own,
and the last left open as `<start>..` while this session adds commits of the work there,
taking each of them in.
Keep it current as tasks change the target, per the "Commits that are no part of the work" section,
and when a rebase or a squash gives the work's commits new hashes,
rewrite every commit it names to them.
`namedTarget` is true while the target is one the user named, and is left out otherwise,
so that every task carries the note that the rest of the work is out of the review.
`before`, where the state file has it, holds what this session did before the plugin counted it,
in the shape of a reviewer's `before`, which the plugin adds to this session's row:
its time, tokens and cost, with no rounds, as the rounds file keeps this session's reports.
The plugin keeps a file of its own beside them, the rounds file, `<review>.rounds.json`:
the rounds of each reviewer, from the tasks, withdrawals and results that pass through this session,
and the tokens, cost, model, context and activity of each reviewer and of this session,
as the "Autoreview Cockpit" section counts them.
It counts the rounds from the first task that passes through this session after the file is made,
so a review begun before has none of its earlier rounds.
Name both files in the review file's header, after its resume item, as the plugin's own,
each path as the open command names the review file:
relative to the directory that command enters when the file is under it, else absolute:

```markdown
- Internal files of the `autoreview` plugin:
  - State: `<path of the state file>`
  - Rounds: `<path of the rounds file>`
```

Create the review file when this session has none, in the default place, where the plugin finds it,
so that the user can open it right away and watch the findings come in.

## Adopted reviewers

A reviewer the user hands over, a session of its own run from elsewhere,
such as one started by hand or under an earlier version of this skill,
cannot become a subagent, as nothing starts a subagent from a session's context.
Nor can one of this session's own reviewers that the user asks to replace,
as to give it a newer agent type or name, change into the new one.
Adopt each by a transplant instead, which keeps nearly all it knows:

- Once it has sent the result of every task it had, render its live context as text,
  with the `live-context` script beside this skill:
  `<this skill's folder>/live-context '<its transcript>' > '<a file in this session's scratchpad>'`,
  its transcript being `~/.claude/projects/*/<session ID>.jsonl`,
  or for a subagent, `~/.claude/projects/*/<this session's ID>/subagents/agent-<agent ID>.jsonl`.
  That is its last compaction summary, the messages that compaction kept,
  and every message, tool call and result after it, whole,
  so that the new one holds what the old one held.
  It holds no thinking, as a model's reasoning handed to another can trip the model's safeguards.
- Start a reviewer as the "Start a reviewer" section says, with the old one's model and level,
  from its state file entry when it has one, else the arguments',
  as the new one holds the old one's whole live context,
  and with the letter the old one carries when nothing but the old one carries it,
  else the next one,
  keeping the old one's worktrees when the new one keeps its letter, rather than making them anew,
  but for an isolated worktree, which the last step removes.
  Move each kept worktree that is elsewhere with `git worktree move`
  to the path that the review and the new one's name give, where the plugin starts it.
  Below the rules, before its first task, give it the line
  "The file <path> is your previous live context: read all of it as your own memory,
  in slices, before the task.
  Where it differs from the rules above, as in how you hand back results, follow the rules.",
  its first task being a report of what changed since the old one's last task, or that nothing did,
  naming the letter its findings now carry when it differs from the transcript's,
  at a snapshot taken now, as every report is,
  opening "Snapshot <commit>: run /check-fixes on this report.",
  so that the plugin counts its result as a round,
  with the `<path>: <commit>` lines and the review file's line,
  which the plugin reads to start it in its worktree.
- Give the new one, in its state file entry, the start of the old one,
  and as `before` what the rounds file lacks of the old one under the new one's name,
  which the `autoreview` plugin adds to the new one's row:
  `{"rounds": <rounds>, "ms": <their time in milliseconds>,
  "input": <tokens>, "output": <tokens>, "cost": <dollars>,
  "lastMs": <its last round's time in milliseconds>,
  "lastAt": <when that round ended, in milliseconds since the epoch>,
  "prevMs": <the time of the round before it, in milliseconds>,
  "lastSeverities": <that round's new findings of each severity, as {"major": 2, "minor": 3},
  with those whose `- Severity:` fields gave none of `critical`, `major` and `minor`,
  nor their headings' parentheses at their end, as "unrated">}`,
  `lastMs` shown as its last round until the new one starts a round of its own,
  and as the round before until it starts a second,
  `prevMs` as the round before until it starts one,
  and `lastAt` as when it finished and `lastSeverities` until it ends one.
  `before` always holds the tokens and cost of one that ran as this session's subagent,
  which the new one's agent does not count,
  from the rounds file's `agents` entries of its agent ID and of every agent under it by `parent`,
  taking those entries out of the rounds file when they go into `before`,
  as the plugin would count it in this session's row too;
  one that ran as a session of its own brings none, as nothing kept them for it.
  It holds the rest only when the new one's name is another,
  as the rounds file keeps a reviewer's rounds by its name,
  unless its key in the rounds file's `reviewers` is renamed to the new one's name.
  For one adopted before, add the rounds, time, tokens and cost of its own `before` too,
  whatever the name, as the rounds file holds them under none.
- Add the findings it raised that the review file lacks,
  under that letter and with the numbers they had,
  and with their statuses as this session knows them.
- Give the old one no task from then on, and leave it as it is,
  taking its entry out of the state file's `reviewers` once the new one has its own.
  Once the new one has handed back its first result,
  remove each worktree the old one kept, in every repository of the work,
  with `git -C '<repository>' worktree remove '<its worktree>'`
  when that worktree was kept for it alone, as a reviewer's is, and not the user's,
  and the new one does not keep it,
  and ask the user when git refuses, as for a worktree with changes.
  For an isolated one, delete its `.autoreview-keep` first,
  as git refuses to remove a worktree that holds it,
  and its branch after, with `git -C '<repository>' branch -D 'worktree-agent-<agent ID>'`,
  as the end of the review does.

## When findings arrive

- Add them to the review file, one for all reviewers, per the `review-file` skill,
  each with the number of the round that brought it, as the Cockpit counts this session's rounds:
  the rounds file's `reports`, plus one while it holds a `withdrawnReport`,
  and so 0 for the findings of the first review.
- Fix the findings of each result as it arrives, in the working tree,
  rather than wait for the slowest reviewer,
  and where a later result brings a better fix for a finding, make that one instead.
  Take the snapshot and send the fix report only once every reviewer with a task
  has handed back its result, so that each round costs each reviewer one check,
  as the reviewers read only snapshots.
  A report with no result line that says a worktree of its is gone:
  make it again where it was, at the task's snapshot,
  with `git -C '<repository>' worktree add --force --force --detach '<its worktree>' '<commit>'`,
  as git keeps a deleted worktree registered, and may keep it locked,
  and send the reviewer its task again, which keeps its context and its figures.
  One that says moving its worktree was refused:
  count the refused command as an action auto mode refused, per the next step,
  as a reviewer runs in this session's permission mode and rules,
  and send the task again once the user has decided.
  Any other report that opens with no result line, as when a reviewer's turn ended
  while a background run of its own went on, is no result:
  ask it once for the result with `SendMessage`,
  or when it asks something, answer it so, or ask the user what only the user can answer.
  The Agent tool's notice that a reviewer finished may come before its report:
  wait for the report, which follows.
  A notice that its run failed, as on an error of the API, brings no report:
  send it its task again with `SendMessage`, which starts it again with its context.
  A result that names a later task as not started, as one that came while it worked:
  send it that task again with `SendMessage`, as its run ended with the earlier result.
  Busy is not working either:
  a reviewer may wait on what never comes,
  such as a subagent of its own that waits for a line its log never writes,
  an idle one with its task out may wait on a background run of its own that never ends,
  and one may stay busy after its result on a background run it left behind.
  When one on its task, or busy after its result, has done nothing, nor its subagents,
  for ten minutes, and again each time that time doubles,
  the `autoreview` plugin sends this session a message, unless the review is paused.
  Then read the ends of its transcript and of its subagents' transcripts written last,
  among which the work under way is,
  in `~/.claude/projects/*/<this session's ID>/subagents/`, as `agent-<agent ID>.jsonl`.
  When it is stuck, tell it with `SendMessage`, in a message whose first line is "Go on.",
  what is stuck and to go on,
  or after its result, which background runs of its own to stop,
  asking it to say so in its report, which ends its nudging in the `autoreview` plugin;
  otherwise, as on a long command, leave it until the next such message.
  A reviewer's permission prompt shows in this session, where the user answers it.
- Tell the user in the reply about every check a reviewer says it skipped,
  such as one that would restart a shared service, since no other step passes it on,
  and count each action a reviewer names as one auto mode refused or could not evaluate
  as an unanswered question until the user decides on it, as with this session's own.
- Fix the ones you agree with and decline the rest with reasons, unless the user asks to choose.
  Make the simplest change that covers each failure, which may be simpler than the suggested fix,
  as a check that replaces a parser, and say so in the report;
  decline a suggested fix whose code or rules cost more than the failure it covers.
  A fix that a project rule makes ask-first, such as changing a test, or one that deletes data,
  waits for the user's OK: ask the user.
  So does a judgment call whose choice is the user's.
  So does a fix that changes the permissions or other settings,
  or a part of a `CLAUDE.md` that the reviewed work leaves alone, such as by adding a rule,
  which a reviewer's finding cannot authorize;
  a fix to the lines that the reviewed work changes in a `CLAUDE.md` goes ahead,
  since the user asked for that change.
  Each finding that waits only on the user's decision is Question until the user answers,
  with a `- Progress:` field saying what it asks, per the `review-file` skill.
  Call it a question for the user, not something the review waits on, as it holds nothing up:
  the reviewers review whatever snapshot they get.
- Once every reviewer with a task has handed back its result,
  and the round has fixed, accepted or declined a finding,
  take a snapshot and send every reviewer the same report.
  For each finding fixed, accepted or declined, whichever reviewer raised it,
  the report says what problem the finding names and how it was fixed,
  or why it was accepted or declined,
  so that the reviewers that did not raise it check it without reading the review file.
  The report also gives the review file's line, "The review file is <its absolute path>.",
  for the findings' other fields,
  ends with the status lines per the `review-status` skill and opens with:

  ```
  Snapshot <commit>: run /check-fixes on this fix report.
  ```

  A round that fixed, accepted and declined nothing, as when every finding left is a Question,
  sends no report: the next one goes once the user answers, or the work changes otherwise.

## When the work changes otherwise

Every change to the work goes to every reviewer, not only fixes of findings.
Once a change other than a fix is done, such as one the user asked for,
take a snapshot and send every reviewer the report of what changed
since the last snapshot sent, with the review file's line, opening with:

```
Snapshot <commit>: run /check-fixes on this report.
```

This goes for every change, new code, a new branch, new repositories and rewrites included:
a reviewer gets `/code-review` only as it starts, unless warm,
and at any other time only once the user has given permission for that `/code-review`,
as each costs a whole review per reviewer:
ask the user first, and send a request to check, look for or focus on something
as a `/check-fixes` task, which is no such permission.
Send it to a reviewer with a task out once that task's result is back,
rather than withdrawing that task to widen it or sending it at once,
as a message to a subagent at work reaches the run under way,
which ends with that task's result and leaves the new task undone.
While the results of a round still come, and its fixes sit in the working tree,
hold the report and send it with the round's fix report instead, as one snapshot holds both,
so that no reviewer checks those fixes twice.

When nothing that changed since the last snapshot sent has to do with the work,
as when the only change is another session's commit to other files,
send it to no reviewer, as there is nothing in it to review,
unless the user asked to check it, per the "Commits that are no part of the work" section.
Take a snapshot instead and put it in the review file's header,
as the item "- Nothing new to review at `<commit>`.",
or for several repositories "- Nothing new to review at `<commit>`, `<commit>`.",
one for each of the task's snapshots, in their order, in place of any such item before,
and in the state file's `nothingNewAt`, each with the checkout the work is in now,
as the main worktree once a worktree of the work is merged and dropped,
naming a checkout that holds several snapshots once for each,
as the main worktree twice when two worktrees of the work are merged into it,
so that the `autoreview` plugin shows the work there, as not changed since.
Write them so too when the work moves to another checkout with nothing new to review,
as at such a merge or a `git worktree move`.
Take the item out once a task goes out,
naming in it the commits that went to no reviewer as no part of the work,
per the "Commits that are no part of the work" section.
Once a commit, such as another session's, has moved the work past the last snapshot sent,
or past the one that item names, and five minutes have passed with no task out,
the `autoreview` plugin tells this session so, unless the review is paused.
Then send a round or write that item,
or, for a change of this session's own not done yet, as while it waits on the user,
wait until it is done.

## Commits that are no part of the work

Commits that are no part of the work land among the work's:

- other sessions' commits, on a branch they commit to as well, such as a shared main;
- the user's own commits for another matter;
- this session's commits for another matter, such as a rule the user asks for;
- the default branch's commits that the work takes in, by a rebase onto it or a merge.

Keep them out of the state file's `target`, so that no reviewer reviews them:
once such commits land on top of the work,
close the open range at the work's last commit before them,
and open the next one at the newest of them, as `<that commit>..`,
moving its start on to each later one that lands before the work's next commit.
Leave them out of the reports too, which tell the work's changes alone,
or name them there as no part of the work when a diff between snapshots holds them.
When the user asks to check them, such as pulled updates,
the reviewers check, as a change,
those that have to do with the work, such as by touching its files,
and the rest only when the user asks for those as well:
take a snapshot and send every reviewer a report asking to check those updates,
not naming them as no part of the work, which `/check-fixes` leaves out,
per the "When the work changes otherwise" section.
Those the reviewers check are part of the work from then on:
put them in the state file's `target`, as for the work's own commits.

## Several repositories

When the work spans several repositories, keep one review file and one set of reviewers,
and treat every repository alike.
Count each worktree of the work as a repository of its own,
as when the work is split into branches of one repository, each in a worktree,
such as one to deploy now and one to clean up later,
since every reviewer reviews all of this session's work.
Leave out a repository whose snapshot holds nothing past where its range would start
and no root commit of the work, as a worktree with no commits of the work yet,
from the target, the snapshots and the checkout items until it holds something.
Run each repository's commands in it, as `( cd '<repository>' && ... )`,
since this session may run in another repository or outside them all,
such as in a folder that holds them.
Take the repositories in the order the target names them:

- Place the review file, with its checkout items,
  as the `review-file` skill gives them for several repositories,
  and give the state file's `target` the entries of each repository.
- Take a snapshot in each repository, and open each task with all of them, in that order,
  as `Snapshots <commit>, <commit>: run /code-review ...`, which the `autoreview` plugin reads,
  with a line `<absolute path of the worktree it was taken in>: <commit>` per repository below it,
  as for a task of one,
  by which the plugin tells the worktree of each snapshot,
  as the worktrees of a repository hold each other's commits.
- Give `/code-review` one target that names every repository's ranges alike,
  each in the reviewer's worktree of it, a root commit of the work first,
  as `the ranges a..b and c..<commit> in <its worktree>
  and the root commit r and the range r..b in ...,
  reading every file there by its absolute path`:
  one review of them all finds what it would in each,
  where a review per repository multiplies the cost by their number.

A session with several review files, as from before a split of the work counted as one review,
merges them into the first:
move the others' findings and checkout items into it,
and their state files' reviewers and `target` entries into its state file,
taking them out of the others, so that the plugin finds the first alone.

## Questions once nothing is left

Once every reviewer with a task has handed back its result and nothing is left,
repeat in that reply each question the user asked since the last such reply,
or since the review began, with its answer, as the replies on results in between bury them,
unless the `questions` plugin's panes show them, as User's Qs keeps each with its answer.

## Autoreview Cockpit

The `autoreview` plugin in this skill's folder, the folder of a Claude Code plugin as well,
shows the plan's usage, the reviewers and this session in a pane, the Autoreview Cockpit:
the usage as this session's responses report it,
and as the plugin fetches it for the whole account about once a minute, whichever is newer,
so that it follows what other sessions spend while this one is idle;
the reviewers' and this session's states and since when, rounds, tokens and context windows,
this session's context window estimated, with a `~`,
until its first response since a start or a compaction,
how long each reviewer's round under way has run, a paused one included, else its last,
and the one before it,
how many new findings of each severity its last result gave, none while one is unrated,
with the reviewers' round tokens and new findings totaled under them
when there are two reviewers or more,
and how many subagents work for each, for this session those outside the reviewers' trees,
with the total under them when there are two agents or more,
this session's rounds, as the reports it sent,
and each repository's snapshot in the newest task, but for one whose checkout is gone,
and whether the work has changed since,
and the folder to open the review file from and its path there,
as the review-file skill's command to open it gives them.
A second pane, Autoreview Findings, a tab beside the Cockpit, shows
how many of the review file's findings have each status, by the letter or label they carry,
and each severity, and in a table of their own, each category,
and under its tables, for each thing some findings lack, such as the `- Status:` field,
names the first three that lack it and how many more do, as a count leaves them out.
Once the same lacks have stood a minute between this session's turns,
the plugin sends this session a message that names them, once for each set of them,
unless the review is paused.
Then fix the review file per the review-file skill.
The two panes' tabs read A-rev Cockpit and A-rev Findings, short beside other plugins' tabs.
The Cockpit shows this session as fixing during its turns once a result of a round found something,
until the next round starts, a reviewer is launched on a full review with no task out,
or the review pauses, and as listening otherwise, between its turns too, for results and messages.
Where the reviewers' rows give their round times, its row gives its fixings:
the fixing under way so far, else the last, and the one before it,
each the time of its turns from the round's first result that found something,
so that the fixing under way stands still between its turns.
It counts each reviewer's tokens, model, context and activity
from the steps of its subagent and of the subagents it started, which this session sees,
and this session's own from its other steps,
each reviewer's cost as the sum of those the agent list gives its subagent
and the subagents it started,
and this session's as the rest of the session's,
or, where the list gives none, the session's cost as it rose up to each of their responses,
all from when it knows the review on,
and keeps them in the review's rounds file.
`/autoreview-dollars` shows costs in the pane in place of tokens:
each round's, each reviewer's, and this session's since the review began.
`/autoreview-tokens` shows tokens as input and output again,
with each agent's cost beside its tokens.
Each cost is a part of Claude Code's estimate, which `/cost` totals for the session,
headed `~cost` in the pane, and not the bill, which it can run over or under,
and usage within a subscription's plan costs no dollars.
Where Claude Code does not give the costs, as on a host that keeps no cost ledger,
the pane leaves them empty and says so under the agents table.
The pane notes under the agents table when this session priced a model of no known price
at another model's rates, as `/cost` does.
A reviewer shows as nudging, while busy, or idle with its task out, unless the review is paused,
from when this session first sent it a message to go on until its next report,
or a task or a withdrawal goes to it;
else as full review or verifying while on its task,
talking or finishing while busy with no task out, paused, failed,
finished once it has ended a round, here or before its adoption, or else ready, as a new one.
The panes work only in Claude Code's fullscreen renderer,
which shows them beside the transcript in a terminal of 110 columns or more, else above the prompt.
In that renderer, the plugin opens them by itself in a wide enough terminal,
and `/autoreview-cockpit` and `/autoreview-findings` open them at any width;
in another, those commands say that the panes work only in fullscreen.
Claude Code refuses to switch renderers with `/tui` while a reviewer runs,
so the plugin refuses a session's first launch of a reviewer outside the fullscreen renderer,
and every other launch in its turn, when no agent of the session runs:
then tell the user that the panes work only in fullscreen,
ask whether to switch first with `/tui fullscreen`, which restarts this session,
and start no reviewer until the user has switched or chosen to stay in this renderer,
then start it again with the same Agent call, its letter and worktree as they stand.
Once reviewers run, the user can switch only while none runs,
as after a round that leaves nothing, or once a pause has had every reviewer drop its task,
as Claude Code holds a command typed during a turn until the turn ends,
which, in a round that leaves something, comes after the next report has started the reviewers.
When the user asks for the panes while a reviewer runs, tell the user to pause the review,
and once every reviewer that had a task out has confirmed its withdrawal or handed back its result,
tell the user to run `/tui fullscreen` and then resume the review.

Claude Code loads the plugin as a session starts and on `/reload-plugins`, which only the user runs,
so a session started before the plugin was installed, or before it had its agent type,
shows no pane, or lacks the type, until the user runs `/reload-plugins` or restarts the session:
ask the user for `/reload-plugins` when the user asks for the pane in such a session,
and when a reviewer is started as `general-purpose` for want of the type.
