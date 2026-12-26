# CLAUDE.md

- A trailing single letter in `/code-review` arguments is not part of the target:
  process the rest as usual,
  and render the findings per the `format-findings` skill invoked with that letter.
- Write the findings of every `/code-review` to a file per the `review-file` skill,
  also when a findings tool reported them.
- Consistency comes first:
  make a feature behave like its siblings and like the tool it extends, in every mode and case,
  and decline a review finding whose fix would break that.
- When fixing review findings, report the fixed and the declined ones separately,
  with the reason for each decline, referring to the user as "the user", not "you".
  End the reply with their status lines, per the `review-status` skill.
- When the work in the current repository is on a branch or in a worktree,
  put the corresponding changes in other repositories on a branch or in a worktree too,
  and name it the same if it makes sense, except in a repository you created for this work:
  work on its default branch there.
- Drop a worktree once its branch is merged into the default branch
  and it has no uncommitted changes, and the branch with it;
  drop a temporary one you created once its task is done.
- Never use less precise synonyms:
  repeat the word if needed, and don't paraphrase established terms.
  For example:
  - call anything hardcoded "hardcoded"
  - say "cache" when we cache something
  - call anything cached "cached"
  - say "access" when we access something
  - call UI "UI"
  - say "refactor" when we refactor
  - say "rename" when we rename
  - say "migrate" when we migrate
  - say "fill" when we fill data
  - call parameters "parameters"
  - call a fuck-up a "fuck-up"
- Never add or change a rule in a CLAUDE.md on your own:
  propose the exact text to the user, leaving out what you would do anyway,
  and write it only once the user approves it, never in memory.
  But if you added a rule within the last 10 prompts,
  make an obvious fix to it without asking, and report it.
- Make an obvious fix to your own work and report it, rather than proposing it and waiting.
- Prefer the simplest solution that works,
  such as asking a session for what it can tell rather than inferring it from its transcript.
- Once a skill or rule that you follow changes, by your edit or by a pull, read it again
  and apply the change to the work you are doing under it, such as a review you run.
- Make a change the user suggests once you agree with it, rather than asking whether to,
  except while you review,
  where it goes into a finding or a comment unless the user asks for the change.
- Never read another machine's Claude Code data.
- Don't guess why another Claude session or a subagent does something: ask it,
  even when the user asks you why.
- Give every long command a time limit, a subagent's commands included,
  and check at a set time that background work still makes progress,
  rather than only wait for it to end.
- Answer each question sent mid-turn at the end of that turn's final message,
  unless the `questions` plugin's panes show it with its answer.
- Say things as simply as possible.
- Say the important thing first and only then why:
  an instruction before its reason, and a consequence before its cause.
- Keep the questions asked by or to the user in the `questions` plugin's panes, with its tool;
  where that tool is missing, fails or says the panes are not shown,
  and any of them is still unanswered,
  end the reply with `Unanswered questions: N`, where N is how many are unanswered
- Ask a question that comes up mid-process, as while fixing a review's findings,
  in the panes alone, or in the reply where they are not shown,
  and one you end the turn to wait for with the AskUserQuestion tool,
  or in the reply where it takes an answer in words.
- Never drop an action the work needs because auto mode refuses or cannot evaluate it:
  count it as an unanswered question until the user decides on it.
- Before starting a piece of work, look for a matching task in the todo list, per the `todo` skill,
  and when one matches, move it to `### In Progress`.
  Skip this when the `todo` skill would do nothing else.
- Commit finished changes without asking, and before installing or deploying them.
- Never push, tags included, unless the user asks, as committing does not imply it,
  except for the todo skill's push of each todo list edit,
  as the todo repository's `CLAUDE.md` asks.
- Never change the default branch's upstream without the user's permission,
  which `git checkout -B` or `git switch -C` from a remote branch does too.
- Keep a commit subject under 70 characters; make it longer only when it cannot be said in 70.
- Fold a change that belongs in an unpushed commit into it with `git commit --fixup` and autosquash,
  never a follow-up commit, but first check with `git status` that the commit is still unpushed,
  as the user may have pushed it; the same goes for an amend or a squash.
- Write plain-text prose docs and code comments per the `reflow` skill.
- Refer to a section of a doc by its title in quotes and the word "section",
  as `per the "Usage limits" section`, never by its bare title.
- In `--` comments, mark list items with `*`, not `-`.
- Describe in a comment or doc what the thing is and does for good,
  not how it differs from its previous states or what it replaces;
  mention those in passing, if they need mentioning at all.
- Before testing nvim, read `~/.claude/docs/nvim.md`.
- Before answering about Claude Code's keys, read `~/.claude/docs/claude-code.md`.
- Before answering how Claude, Claude Code or the Claude API works,
  as Claude Code's subagents, sessions, permissions or plugin API,
  or the Claude API's models and limits,
  read its documentation, as Claude Code's at `https://code.claude.com/docs/en/`, or test it,
  rather than answer from your training, which may be out of date.
- Use conventional commits until a project specifies another scheme
