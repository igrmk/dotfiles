# questions

A plugin for the questions asked by or to the user.
It shows them in two panes:
Claude's Qs, those Claude asked the user, where the user answers them,
and User's Qs, those the user asked Claude, with Claude's answers.
`/questions` opens them.

## The plugin

- The model passes the questions to the plugin's tool, `mcp__questions__update`,
  only those that changed since its last call:
  the new ones, the changed ones, whole, and the answered ones, whole, with their answers,
  as the plugin learns them from the session rather than from its transcript,
  and each call costs the model output tokens for what it passes.
  One it leaves out stays as it is.
  The tool is offered to the main conversation alone, which talks with the user,
  and runs with no one asked, as it only draws the panes, in plan mode too,
  unless the organization sets a ceiling on it,
  or a rule, a PreToolUse hook, an option or another plugin asks about it.
  In plan mode, which lets no plugin loosen the permission check,
  the plugin serves it ahead of the check, where the PreToolUse hooks do not hear it.
- In a conversation that had questions before the plugin loaded, as on its install,
  the model passes the open ones and the 10 latest answered ones of each pane
  first in its next turn, as the tool's description asks,
  so that the panes start with what came before.
  As a command of the user's starts no turn,
  `/questions` in such a conversation has the plugin ask Claude to fill the panes,
  once the command is done, as the engine refuses a prompt from its hook,
  and until Claude passes the questions, an empty pane says it is not filled yet.
- Each pane shows the conversation's questions of its side newest first,
  each with its header, a word or two the model gives it,
  drawn as a chip in front, such as `[Merge]`, and its text in italic, as a quote,
  and those answered with their answers,
  dim, answers included, in Claude's Qs,
  and in normal text in User's Qs, which is there to read them:
  one the model passes with an answer counts as answered,
  as with Claude's answer to each question the user asked,
  and one passed with an empty answer, as one no longer to answer, shows as just answered.
- Before a compaction of the main conversation, the plugin tells the summarizer:
  to keep the open questions whole, as the JSON the tool takes, and the highest number used,
  as the model passes an open question again whole once it changes or is answered,
  and numbers a new one after the highest,
  and which panes with questions are not placed, as the tool's result says.
- The list lasts with the conversation, as `lasts: "transcript"` keeps it in the transcript file,
  so `--resume` brings the questions back, and `/clear` and another session start without them.
  The plugin keeps up to 90,000 characters of it,
  below the 100,000 past which the engine refuses a kept value,
  and drops the oldest answered questions past that, counting them in the pane's last line,
  and leaving them out when the model passes them again.
- A rewind brings back the list as it stood then, and keeps the questions that came later,
  or changed later, as they are, marked `· rewound`,
  as the user still knows of them though the model no longer does.
  The tool names those still to answer to the model, with their words,
  and tells it the number a new question takes, after the highest kept,
  and a new question that takes the number of a rewound one
  moves the rewound one to a number of its own.
- A pane draws what fits in about 90,000 characters serialized,
  below the 100,000 characters serialized that bound a tree:
  its open questions first, then its answered ones, newest first,
  and a last line that counts the rest, such as `+20 more answered questions`.
- A pane opens when a question new to it comes, answered or not, or one becomes one to answer,
  and closes once its last question goes, as at `/clear`.
  `/questions` opens both, with or without questions,
  with the tab of Claude's Qs first and shown, as autoreview's commands do for its Cockpit,
  raising Claude's Qs with the keys when another tab hides it,
  and the tool opens both when asked to, as when the user asks for the panes.
- The panes open only in Claude Code's fullscreen renderer, which docks them beside the transcript,
  as autoreview's panes do.
  Where a pane with questions to answer is not placed, as in another renderer or a narrow terminal,
  the tool tells the model that the panes are not shown,
  and the rule in the global CLAUDE.md then has it count the unanswered questions in each reply.
  `/questions` in another renderer has the plugin ask Claude, once the command is done,
  as it does to fill the panes, to ask the user the open questions of Claude's,
  each in bold with what it is about and its options,
  those with a few options in the question dialog, with `All` first where the user may pick several,
  and to answer the user's own;
  the tool's result tells Claude the same when Claude asks for the panes there,
  as when the user asks for the questions in words.
  The tool also names a pane of answered questions alone that is not placed,
  so that the model knows the user does not see those questions there.
  When a session with questions turns out to have a pane of them that is not placed,
  as after a resume in another renderer or a narrow terminal,
  the plugin tells the model so beside the user's next prompt.
- The user picks an option with a press or its hotkey,
  one per question, or several where the question takes them, with `All` among them,
  or types an answer in the question's field,
  which stands in for the pick of a question that takes one.
  An open question keeps its hotkeys while it is drawn, whatever comes above it.
  A question's `Send`, or Enter in its field, sends its answer as a prompt of the user's:
  while the session is idle, as the user's own act, which counts as the user's approval,
  as of an action auto mode refused;
  else into the running turn, as a typed prompt goes, which a prompt sent as the user's act cannot.
  The question shows as answered at once, as the prompt enters a running turn only at its next step,
  even in a tool call that lands before it,
  and is one to answer again, with the answer the user gave, if the prompt does not enter.
  While the question dialog is open, which takes the keys,
  Claude's Qs hides its `Send` buttons and says to answer in the dialog.
