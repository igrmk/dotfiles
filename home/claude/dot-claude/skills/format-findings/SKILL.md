---
name: format-findings
description: >-
  Render code review findings as a numbered list that keeps its numbers for the whole conversation:
  a heading with number, summary, category and severity,
  then Path, Details, Failure and Fix fields each.
  Use when reporting a review's findings, and again on every change to the list.
argument-hint: "[letter]"
---

# format-findings

One format for review findings, in any project, from the first report to the last re-render.
The `review-human` skill sets its own heading and layout for a finding written as a comment.

## What goes in

- Report only; never fix anything unless asked.
- Every defect belongs in the enumerated list.
  Never state one in prose, in another finding's body, or in a fix suggestion.
- When a comment at or near the code documents a choice as deliberate, that is the answer.
  Report a finding against it only when you can show its reasoning or its numbers are wrong,
  and say so explicitly.
- Always look for simplifications, in new code and in fixes as much as in the diff.
- Don't ask for the user's semantic line breaks or em-dashes in someone else's code.

## Numbering

- Enumerate findings and never renumber.
  A dropped finding leaves a gap; a new one takes the next unused number.
- Open each finding with a heading: its number, a one-line summary, its category and its severity.
  Never use markdown ordered-list syntax: the renderer renumbers items and erases gaps.
- When invoked with a letter, prefix every number with it in uppercase, e.g. `## B5.`.

## Fields

Every rendered finding carries every field:

```
## 5. Query runs once per row (efficiency, major)
- **Path:** `pkg/store/query.go:42`
- **Details:** statement of the defect, then what it rests on.
- **Failure:** concrete inputs or state, then the wrong output or crash.
- **Fix:** the one change that resolves it.
```

- Put each field in a bullet with a bold label,
  indenting its continuation lines by two spaces.
- `Path:` is repo-relative `file:line` and points at the line the finding anchors to.
- Category is one of these slugs: correctness, security, robustness, efficiency, simplification,
  consistency, style, test-coverage and docs,
  where security is what lets someone run, read, change or block what they should not,
  and docs take in code comments and commit messages.
  When none of them fits a finding, give it the closest,
  and report as another finding that this list lacks a category for it.
- Severity comes after the category:
  critical when it breaks what the user relies on, or loses or exposes data,
  major when it gives a wrong result, misleads the user,
  as a wrong doc or rule that someone follows, or costs much,
  and minor when it costs little, as an unclear comment, a wrong one that nothing acts on,
  style or a small simplification.
  Rate a finding by what its code does with any input that can reach it, in any state it can reach:
  a branch not merged or shipped yet, or defaults that hide the failure, make it no milder.
  Mark a judgment call after the severity, e.g. `(style, minor, judgment call)`,
  and a finding that its review found only plausible so too, e.g. `(correctness, major, plausible)`.
  When none of them fits a finding, give it the closest,
  and report as another finding that this list lacks a severity for it.
- When a finding has something to say that no field holds, as the format forgot a field for it,
  put it in the closest field, and report as another finding that the format lacks that field.
- The failure scenario is concrete: inputs, state, then the outcome.
  A measured figure goes there, with where it was measured.
- `Fix:` names the one change that resolves it.
  Where the finding is a judgment call, or needs no change, as a question the code answers,
  the fix may be to change nothing.

## Writing

- Write each finding to stand alone, so one can be handed over without the rest of the list.
  Never point at another finding by number; restate what the reader needs.
- Prefer wording a reader understands without reading the code.
- Don't use synonyms for well-defined terms: one term per concept.
- Pick the term a human understands over code jargon.
- Put code, commands, paths and identifiers in backticks, headings included.

## Re-rendering

- Re-render the whole list on every change: a dropped finding, an answered question,
  a new one added.
  Read line numbers from the code as it stands.
- Drop declined and accepted findings; their numbers stay unused.
  A judgment call left as is is declined.
  A decline that `/check-fixes` disputes stays among the open findings,
  with a `Declined:` field holding the reason and a `Disputed:` field answering it,
  both right after `Path:`.
- Keep posted comments after the open ones, under a `# Posted` heading, each as its heading only.
- Keep fixed findings after those, under a `# Fixed` heading,
  until the user asks what is left or narrows the list another way;
  from then on render only what they asked for.
- A fixed finding's `Fix:` names the change actually made.
- Always render the list in the reply,
  unless the `review-file-only` skill leaves it out of the reply,
  even when a findings tool has reported the same findings to the UI
  and its instructions say not to duplicate them.
