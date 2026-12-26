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
  A question needs an ID of `Q`, a number of one to nine digits and up to three lowercase letters,
  such as `Q1`, and words, both strings,
  so that no ID reads as a field every object has, such as `constructor`:
  the tool leaves out one that lacks either, and says so,
  and refuses a call whose every question lacks one.
  A field of words that holds no string reads as left out.
  The tool's result names the questions to answer that each pane shows,
  and those too long for the panes to draw,
  which the model then asks in the reply where Claude's Qs leaves them out,
  and answers there where User's Qs does,
  and the number a new question takes, past every number used, a dropped question's too.
  The tool is offered to the main conversation alone, which talks with the user,
  and refuses a call from a subagent,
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
  what each is about after an almost-equal sign, `≈`, which reads as about,
  and those answered with their answers, each after a double arrow, `⇒`,
  which set the two apart.
  Each mark starts the first line of its text,
  or where the text starts with a list, a table, a heading, a quote or code, the line above it,
  in the color of the question's chip while the question waits for the user,
  open in Claude's Qs or unread in User's Qs, and dim with its text after.
  At the right end of its first line, dim, comes the local time the pane first held it,
  such as `14:05`, with its day once that is not today, as `Dec 19 14:05`,
  and its year once not this year, as of the pane's last drawing,
  in a column of its own, at least two spaces past the question's lines, which wrap beside it,
  and the time stays as the model changes the question or merges a follow-up into it.
  One that waits for nothing is dim, its answer included:
  one answered in Claude's Qs, or read in User's Qs.
- What a question is about and Claude's answers draw as Markdown, in both panes,
  as Claude Code draws a reply: lists, tables, bold, code and links.
  An answered question still draws what it is about, under its heading.
  On the terminal, a table wider than the room the pane gives it draws as a grid of text,
  with its cells wrapped as Claude Code wraps a table wider than the terminal:
  each column as wide as its longest word and a share of the room left,
  by how much more its widest cell needs.
  The terminal sizes a table to its own width, not to a pane's, and the pane would wrap it.
  One whose longest words leave it too little room draws as a list of its rows,
  each by its first cell, with its other cells under it, each by its column's heading,
  or one with no rows as a list of its headings.
  A table ends at a line with no pipe or one that starts another block,
  as a heading, a bullet item or one numbered 1, as Markdown starts a list amid text only so,
  or HTML at a tag of a block does, as Claude Code's Markdown, marked, reads it,
  and none is read in a code block, fenced, or indented four spaces after a blank line,
  each indent counted from where the content of the list item it is in starts.
  A dim table that fits draws as a dim grid of text too,
  as in a question answered in Claude's Qs, or read in User's Qs,
  as Claude Code draws a table bright whatever the plugin asks.
  A text that may define a link's target, as one with `]:` does, draws its tables as written,
  wide or dim, with no grid or list,
  as a link draws to its target only in the Markdown that defines it.
  A grid is laid out as Claude Code lays out a table,
  its cells in their styles and with their links, a link's target with its parentheses,
  an escaped mark drawn as itself, and underscores marking emphasis only around words;
  another surface draws a table as a reply, as its text need not keep to a grid of cells.
  The headers, the questions and the options draw as written,
  as do the answers the user sends from the pane, while the model passes them unchanged,
  and the plugin's own text of a blocked call, whose command's `*` or `#` would read as Markdown.
- A picture draws in both panes where a text names a PNG file by its absolute path
  in a paragraph of its own, out of code and of list items,
  as `![the chart](/tmp/chart.png)` does,
  or `![the chart](</tmp/my chart.png>)` for a path with a space,
  as the tool's description asks the model.
  It draws as wide as its pixels take, the pane's width at most,
  and as tall as keeps its shape, the pane's height at most, with less width past that,
  on a terminal that draws a picture from its file, as kitty and Ghostty do.
  Elsewhere, and where the plugin reads no PNG at the path, as at a missing file or another format,
  what it shows draws dim in its place, or its path where it shows nothing.
  The pane reads the file again once it changes,
  but only as it draws, which it does once its questions change or the pane does.
- A question the model passes with an answer counts as answered,
  as with Claude's answer to each question the user asked,
  and one passed with an empty answer, as one no longer to answer, shows as just answered.
- The model passes a follow-up of the user that asks something new as a new question,
  even when it builds on one in User's Qs, as the tool's description asks,
  so that the user's questions stay as asked.
  It changes a question of User's Qs by a follow-up
  only when the follow-up changes the essence of its answer,
  as one correcting it or asking it again where the answer turns out otherwise,
  passing it then under its number, reworded to cover both, with its answer to both.
  A question the user asked whose words or answer change draws as the newest,
  until a question asked after it, but for one passed with an empty answer,
  several changed in one call drawing in the order passed, below the new questions passed with them,
  and the list past its bound drops the oldest answers by where they stand, not by their numbers.
- In User's Qs, each answer is unread until the user marks it read,
  with the box in front of its question, which takes the mark back too, or with `Read all`,
  as the plugin cannot tell what the user has read, in the pane or in the chat.
  Marking one read moves nothing in a pane that draws all its questions,
  and `Read all` stays, checked, with nothing to read.
  One passed again with another answer is unread again,
  and until the user reads it, draws dim the parts the user read of the answer read last,
  as its paragraphs, list items, headings, code blocks and table rows with the table's rules,
  each part as often as it came there,
  and in full color the rest, which changed,
  as Claude Code draws a block of Markdown in one color, dim or not.
  Each part draws as it draws in the whole answer:
  a numbered list item by its place in its list, with the lines under it moved to stay in it.
  It draws whole where nothing, or everything, of it was read,
  where it or the answer read last may define a link's target,
  as a block that names it draws so only in the whole,
  or holds a tab, a fence indented or after a list item's marker,
  which the plugin may not split as Claude Code draws them,
  where it numbers a list item past nine digits,
  or where only that fits in the pane,
  and in the desktop app a table draws as one part, as the app draws a table in one element.
  The answer read last goes before any question does, past the list's bound.
  A question whose answer Claude still owes has `[●]` in front of it, in the warning color,
  as a box with nothing to mark read, whose dot spins while Claude's turn runs, in the terminal.
- A call of the main conversation that auto mode's classifier blocks
  becomes a question in Claude's Qs, headed `[Blocked]`,
  whether to allow it, as the block tells Claude not to ask the user about it,
  and the user may miss it otherwise.
  It names the call by its tool
  and, quoted, by the description Claude gave its Bash, PowerShell or Monitor command
  and its command's start, or its other fields where it has none,
  as two commands may share a description,
  else by its command or input, and by the fields beside a command,
  and under it says what the call does, in a sentence Haiku writes from the call once it comes,
  and why the classifier blocked it, and while it is open, the call whole:
  its command, after the fields beside it, each as JSON, or its input as JSON,
  so that a line of a field's value reads as no other field.
  Another tool's description field is part of its input, as it may hold what the call sends.
  A call past 10,000 characters draws cut instead, and offers no Allow,
  as the user approves only what the pane draws.
  Its ID is the highest number with a letter after it, such as `Q3a`, which Claude never takes,
  and the plugin tells Claude that ID.
  The same call blocked again, whatever the description Claude gave its command, the reason
  and the order of its fields,
  makes no second question while the first is open or its answer is still to enter,
  and the open one shows the latest reason.
  Its answer goes as the user's own act, which auto mode reads as the user allowing the call or not,
  so one sent while Claude works waits for the turn to end.
  Allow quotes the call whole and asks Claude to make it again unchanged,
  as auto mode reads a message as the user's approval only of the exact call it names,
  and the question drops the call once the answer enters or the model passes it answered.
  The model passing such a question again changes only its answer,
  so that the pane draws the call that Allow quotes,
  and passing it open again once the call is gone offers no Allow,
  as Allow sends the call it quotes.
  A question that a resume or a reload puts back from an earlier version of the plugin
  holds no quote of the call, as one by its rules may leave out a field of the call,
  so it offers no Allow until auto mode blocks the call again.
  Add a rule asks Claude to propose a rule for the user to approve,
  in `autoMode.allow` of the user settings,
  `settings.json` in `$CLAUDE_CONFIG_DIR` when that is set and not empty,
  else `~/.claude/settings.json`, which the plugin names,
  as the classifier reads `autoMode` from no project settings,
  leaving `"$defaults"` in the list or out of it as it is, and putting it in a list made anew,
  as one without it drops the built-in rules,
  and to make the call again once the rule is written, for the classifier to check it again,
  quoting the call whole where the question holds it, and saying that the quote only names the call,
  as the classifier reads a message that names the exact call as the user's approval of it.
- A pane's tab counts what waits for the user there:
  the questions to answer in Claude's Qs, and the unread answers in User's Qs.
- Before a compaction of the main conversation, the plugin tells the summarizer:
  to keep the open questions whole, as the JSON the tool takes, and the highest number used,
  as the model passes an open question again whole once it changes or is answered,
  and numbers a new one after the highest,
  and the call that each open question of a blocked call puts to the user,
  whole where the pane has it, with its question's ID, in one JSON object each, as data,
  and which panes with questions are not placed, as the tool's result says.
- The list lasts with the conversation, as `lasts: "transcript"` keeps it in the transcript file,
  so `--resume` brings the questions back, and `/clear` and another session start without them.
  The plugin keeps up to 90,000 characters of it,
  below the 100,000 past which the engine refuses a kept value,
  and drops the oldest answered questions past that, the unread ones last,
  counting them in the pane's last line, and leaving them out when the model passes them again,
  but for one passed open again, which joins the list again,
  and their numbers count for the number a new question takes.
  Where the open questions and those whose answer has yet to enter alone take more,
  it keeps the list only for this session, until it fits again,
  so that `--resume` brings back none of it, and `/questions` then has Claude fill the panes again.
  It does so too where other writes move the list across the bound
  on each of the first two tries of a write, as the third keeps it only for this session,
  whatever its size, until a later write of it finds it within the bound.
  A question whose answer the user sent stays until the answer enters,
  and one put back by a resume or a rewind before its answer entered opens again,
  where the list came back with it.
- A rewind brings back the list as it stood then, and keeps the questions that came later,
  or changed later, as they are, marked `rewound` under their time,
  as the user still knows of them though the model no longer does.
  An answer read since then stays read.
  The tool names those still to answer to the model, with their words,
  and tells it the number a new question takes, after the highest kept,
  and a new question that takes the number of a rewound one draws as the newest,
  and moves the rewound one to a number of its own, where it draws as it stood.
- A pane draws its questions newest first, as many as fit in about 90,000 characters serialized,
  below the 100,000 characters serialized that bound a tree:
  the open ones take the room first, then the unread ones, then the other answered ones,
  each that fits, the text typed in a field included,
  and a last line counts the rest, such as `+20 more answered questions`.
  An open question that does not fit whole draws what it is about cut to the room left,
  so that its field and its `Send` stay,
  where its other parts alone fit,
  but for the question of a blocked call, which draws whole or not at all,
  so that the user decides on auto mode's reason read whole.
  `Read all` marks the answers drawn, and those left out take their room, still unread.
  An answer marked read with its box may leave such a pane too, its box with it.
- A pane opens when a question new to it comes, answered or not,
  or one comes to wait for the user there, as the tab counts them,
  and closes once its last question goes, as at `/clear`.
  `/questions` opens both, with or without questions,
  with the tab of Claude's Qs first and shown, as autoreview's commands do for its Cockpit,
  by the order the plugin found the panes placed in, as tabs follow it,
  raising Claude's Qs with the keys when another tab hides it,
  and the tool opens both when asked to, as when the user asks for the panes.
- The panes open only in Claude Code's fullscreen renderer, which docks them beside the transcript,
  as autoreview's panes do.
  Where a pane with questions to answer is not placed, as in another renderer or a narrow terminal,
  the tool tells the model that it is not shown and which of its questions are still to answer,
  and the rule in the global CLAUDE.md then has it count the unanswered questions in each reply.
  `/questions` in another renderer has the plugin ask Claude, once the command is done,
  as it does to fill the panes, to ask the user the open questions of Claude's,
  each in bold with what it is about and its options,
  those with one to three options in the question dialog,
  with `Decide later` and with `All` first where the user may pick several and it fits,
  and those with more options, or answered in words, in the reply,
  and to answer the user's own;
  the tool's result tells Claude the same when Claude asks for the panes there,
  as when the user asks for the questions in words.
  The tool also names a pane of answered questions alone that is not placed,
  so that the model knows the user does not see those questions there.
  When a session with questions turns out to have a pane of them that is not placed,
  as after a resume in another renderer or a narrow terminal,
  or the panes not placed differ from those the model was last told of,
  as after the terminal narrows or a pane closes,
  the plugin tells the model so beside the user's next prompt that enters.
- The user picks an option with a press or its hotkey,
  one per question, or several where the question takes them, with `All` among them,
  or types an answer in the question's field,
  which stands in for the pick of a question that takes one.
  An open question keeps its hotkeys while it is drawn, whatever comes above it,
  and one drawn with fewer keys than its buttons takes the keys freed later.
  A question keeps its picks and typed text as the model passes it again,
  but for those of one whose words, what it is about or way of picking changed,
  and the picks of an option whose description changed, as it says what the pick means.
  A question of a blocked call keeps them when what it is about changes,
  as the plugin writes that, as when Haiku's summary joins it.
  A question's `Send`, or Enter in its field, sends its answer as a prompt of the user's:
  while the session is idle, as the user's own act, which counts as the user's approval,
  as of an action auto mode refused;
  else into the running turn, as a typed prompt goes, which a prompt sent as the user's act cannot.
  The question shows as answered at once, as the prompt enters a running turn only at its next step,
  even in a tool call that lands before it,
  while the model passes it in the same words,
  and is one to answer again, with the answer the user gave, if the prompt does not enter,
  unless the model answered it or changed its words meanwhile,
  or the conversation ended, as at `/clear`.
  While the question dialog is open, which takes the keys,
  Claude's Qs hides its `Send` buttons and says to answer in the dialog.
