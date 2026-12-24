---
name: review-file
description: >-
  Store code review findings in a Markdown file read in vim,
  with every code location a gF-jumpable path:line.
---

# review-file

Write the findings per the `format-findings` skill to a file.
Its re-rendering rules, which drop, group or narrow findings, are for the reply:
the file keeps every finding in place, per the "The file" section.

## The file

- Start the file only in the conversation where the user ran the review,
  never in an agent that a `/code-review` runs, or its subagents, and never in a reviewer:
  its fixing session keeps the file, per the "Reviewers" section.
  In another conversation, update the file the user names instead of starting one.
- Write it where the user says,
  by default in the reviewed repo's main worktree
  to `.claude/reviews/<feature-name>-<prefix>-<YYYY-MM-DD>-<seq>.review`.
  Keep one file per conversation and letter, except per the "Reviewers" section.
  Leave out `-<prefix>` when no letter was given,
  and add `-<seq>`, numbered from 2, only when another conversation already used the name.
  For a review of several repos, the default place is the directory the session was started in,
  or, when that directory is inside a repo, that repo's main worktree.
- A session that entered a worktree with `EnterWorktree` cannot write to the main worktree:
  to write the file there, leave the worktree with `ExitWorktree`, keeping it, write the file,
  and enter the worktree again with `EnterWorktree` and its path.
- The file is the record of the review: never drop a finding from it.
  Keep findings as `###` headings in the "Findings" section,
  adding each at the end of the file as it comes,
  and never move one, so that nothing jumps while the user watches the file.
  Give each a `- Status:` field right after its heading:
  `Open`, `Question` for a finding that waits only on the user's decision, `Disputed`, `Fixed`,
  `Accepted` for a finding that is no judgment call and whose own Fix asks to change nothing,
  `Declined`, or `Posted` for a comment posted on a colleague's MR, per the `review-human` skill.
  Write the status in its field in lowercase, as `- Status: open`.
  A judgment call left as is is Declined, per the `format-findings` skill,
  so that `/check-fixes` weighs its reason.
  When none of them fits a finding, give it the closest,
  and report as another finding that this list lacks a status for it.
  As the status changes, change that field, the outcome fields that go with it,
  and the status lines,
  with the `set-fields` script beside this skill, which does all of them in one call,
  as `<this skill's folder>/set-fields '<review file>' A12 status fixed A12 fix '<the change>'`,
  each text wrapped per the `reflow` skill to the width it will have in the file,
  since the script keeps its line breaks,
  counting its label and the indent that the script adds, which its later lines leave out,
  keeping only their indent under the field's text, as two spaces for a nested item's wrapped line.
  The outcome fields are the `- Fix:` of a fixed finding, naming the change made,
  `- Accepted:`, `- Declined:`, `- Disputed:` and `- Progress:`.
- Give each finding its category and its severity, per the `format-findings` skill,
  each as a field of its own right after its status, `- Category:` and then `- Severity:`,
  in place of the parentheses that end a finding's heading in a reply,
  so that its heading is its number and summary alone, as `### A12. Query runs once per row`,
  except a comment for an MR, which carries neither, per the `review-human` skill.
  Right after its severity, give a judgment call a `- Judgment call: yes` field,
  then a finding that its review found only plausible a `- Confidence: plausible` field,
  and no other finding either of them.
- In the "Status" section, give a plain line per status that has findings, with their numbers,
  such as `Open: A3`, in the order of the statuses above, each line's numbers in the file's order,
  wrapped per the `reflow` skill,
  with an empty line between two statuses, since a long one wraps into the next.
- A declined finding gets a `- Declined:` field with the reason, right after `- Path:`.
  A disputed one keeps that field, with a `- Disputed:` field answering the reason right after it.
  An accepted one gets an `- Accepted:` field right after `- Path:`,
  saying why nothing needs to change.
  A fixed one whose fix a later change replaces, or whose code it removes, stays Fixed,
  as its fix was made, and its `- Fix:` field goes on to name that change, once someone notices it.
  One whose defect the change brings back, as a revert does, is Open again,
  its `- Fix:` field naming that change.
- When a change moves the code that an open, question, disputed or posted finding points at,
  update the line numbers,
  in its Path and other fields and in a heading's anchor per the `review-human` skill alike,
  so that gF still lands on them.
  A fixed, accepted or declined finding keeps its numbers as its record of the code it was about.
- When a rebase or a squash gives the work's commits new hashes,
  move to them only the hashes that a finding's `- Fix:` or `- Progress:` field gives
  for the commits holding its fix, a part of it or a later change to it,
  and that its `- Declined:` field may give for another finding's fix that does what it asks,
  checking that the field still holds for each,
  as a squash may fold a later change into one,
  and keep every other hash, as each names a commit as it was when its field was written.
- When adding a finding that says only "the snapshot", name that commit there,
  as the file holds findings of many snapshots.
- A commit that no ref holds may be gone, as git's gc prunes such commits,
  so give each record what it measured and what that gave, so that it stands on its text alone.
- A finding fixed in part, with the rest declined, is Fixed,
  with a `- Declined:` field for that rest.
  One whose rest is still to do stays Open,
  and one that waits only on the user's decision is Question,
  each with a `- Progress:` field right after `- Path:`
  saying what is done and what is left or what it asks the user,
  except a comment for an MR, which the `review-human` skill handles.
  Once the user answers, a Question finding becomes Open,
  with the answer in its `- Progress:` field, or, when the answer is to change nothing,
  Accepted or Declined, as the list above tells them apart, with the user's reason.
- The user runs vim from the reviewed repo's checkout.
  Put the command that checks out what was reviewed in the header,
  adding `git pull` when the local branch is behind its upstream.
  When the branch is checked out in another worktree, `cd` to that worktree instead.
  For several repos, give each its own such item, all worded alike,
  in the order the review's target names them.
- Once the reviewed branch is merged into the default branch,
  point that command at the main worktree, since the branch's worktree is dropped after the merge.
- Put the command that resumes the conversation that ran the review in the header,
  with its session ID from `$CLAUDE_CODE_SESSION_ID`.
  Add the session name when it has one,
  from the last `customTitle` in `~/.claude/projects/*/<session ID>.jsonl`,
  and rewrite the header when the user renames the session,
  and whenever the conversation that ran the review writes the file under a new session ID,
  as after the user leaves for the agents view, which `$CLAUDE_CODE_SESSION_ID` then gives.
  In Codex, the command is `codex resume <session ID>`, with the ID from `$CODEX_THREAD_ID`,
  and the item gives no session name.
  Another conversation that updates the file leaves the resume item alone,
  except per the "Reviewers" section.
- Whenever you create the file, give the command to open it:
  the reviewed repo's checkout command from the header, followed by `&& vi <path>`,
  the path relative to the directory that command enters when the file is under it, else absolute.
  For several repos,
  the command is `cd <the directory that holds the file's .claude folder> && vi <path>`.
- Update the file on every change to the list, `/check-fixes` results included,
  editing the lines that change, and write it whole only when creating it,
  or when first updating a file whose layout or statuses differ from this skill's,
  to put it in this one,
  such as a file with `## Open`, `## Fixed` and `## Declined` sections
  in place of `- Status:` fields, or with each finding's category and severity in its heading,
  or with a status capitalized in its `- Status:` field, as `- Status: Fixed`,
  or with a mark after its severity, as `- Severity: minor, judgment call`,
  or with a status this skill no longer has, as `Dropped`, which is now `Fixed`,
  its `- Dropped:` field going into its `- Fix:` field.
  Then rename a `.md` file to `.review`, where the editor colors the statuses,
  and give the command to open it again.
- Wrap per the `reflow` skill.
- Open every code fence on a line of its own, not after a list marker,
  and close it, an indented one before any text indented less, with a tab counting as one space,
  as a fence left open may hide the findings and fields below it.
  Indent a field's fenced code with its fence, and put none in the "Status" section.
  The `set-fields` script fails while a fence never closes, while that section holds one,
  and while fenced code holds a finding's heading at a line's start.
- Keep a finding's fields together right under its heading, and indent each field's later lines,
  also those that quote another field,
  as an empty line ends the fields, and so does a line not indented that opens no field.
  Only its Path, Details and Failure fields, and those after them, may go on below an empty line,
  as with a table, with the lines there indented, and an empty line may follow those.
  The `set-fields` script fails an edit that sets a field whose label its finding has only below,
  and one after which a line below the fields would read as a field.
- Keep field labels plain, e.g. `- Fix:`, since vim shows bold markers as raw asterisks.

## Reviewers

The fixing session of reviewers, as the `autoreview` skill names them,
keeps one file for the findings of all of them, with no letter in its name.

- Keep the file read-only for the user, as this session rewrites it all the time:
  put the line "Written by `<fixing session name>`: do not edit this file." under its title,
  and give the command to open it with `vi -c 'setlocal readonly'` in place of `vi`,
  which keeps that file read-only, and not the files opened from it.

- Add each finding as it arrives, keeping the reviewer's wording,
  and give it the layout of the "The file" section where it lacks it:
  plain labels, its category and severity in their fields, assessed by you where it lacks them,
  its marks in fields of their own, a `- Round:` field right after its severity and marks,
  with the number of the round whose result brought it, as the `autoreview` skill counts them,
  so that the user finds a round's findings by that number, its locations per the "Paths" section,
  and wrapped per the "The file" section,
  then rebuild the status lines with the `set-fields` script run with no edits,
  as `<this skill's folder>/set-fields '<review file>'`.
  Replace it when the reviewer renders it again, such as with its Path's line moved,
  or as partly fixed, with a `- Progress:` field,
  keeping the outcome fields this session gave it, its round, and its status,
  unless the rendering finds it left, which makes it Open, but for a Question one,
  which stays so until the user answers,
  or disputes its decline, which makes it Disputed,
  and merging the new rendering's `- Progress:` field into the one it has.
- Change only its status, the outcome fields that go with it and its line numbers,
  per the "The file" section,
  and a category or severity outside the `format-findings` skill's lists
  to the one of its list it belongs to, else the closest.
  Where no status, category or severity fits a finding, or no field holds what it has to say,
  tell the user in the reply that its list or the format lacks one for it,
  in place of another finding, as this session numbers no findings of its own.
- Add each finding the user reports from outside the reviewers,
  such as a colleague's MR comment, as it comes, with a category and a severity you assess,
  and with who raised it and the label they gave it, if any, in its Details.
  Label each such reporter's findings with X and two uppercase letters from A to Z, as XIG1, XIG2,
  so that no outside label takes a letter that a reviewer would number its findings with.
  The two letters are the reporter's initials,
  or the first two letters of a single name, as XIG for Igor,
  or random ones when the reporter is unknown or another reporter in the file has that label.
  Keep a bare number the reporter gave, as XIG3 for 3, unless another finding has it,
  and number the rest after the highest number with that label in the file.
- A conversation that adds reviewers to a file another conversation started
  points the resume item at itself, as on a rename.

## Paths

- A location in the reviewed repo is `<repo-relative path>:<line>`.
  In a review of several repos,
  it is the path of the file in the checkout that its repo's checkout item enters,
  not in a reviewer's worktree,
  relative to the directory the open command enters when it is under that directory, else absolute.
- Write a location in the file bare, with no backticks around it,
  except in a comment to paste on an MR, per the `review-human` skill,
  where it goes in backticks, since GitLab renders a `__` in a bare path as bold.
- A location in another repo is `<absolute path>:<line>`.
  Add that repo's checkout command to the header, before the reviewed repo's.
- A place in the file itself is named by what holds it, never by its line,
  which each edit above it moves:
  a finding's number and field, as `C205's Failure`,
  or a line outside the findings by its section, as the "Status" section's `Fixed:` line,
  in a Path too, over the `format-findings` skill's `file:line`
  and its rule against pointing at another finding by number.

## Header

```markdown
# Review of `<what was reviewed>`

- Check out: `cd <absolute repo path> && <command>`
- Resume `<session name>`: `cd <directory Claude started in> && claude -r <session ID>`

## Status

Open: A3

Fixed: A1, A2

## Findings

### A1. …
```
