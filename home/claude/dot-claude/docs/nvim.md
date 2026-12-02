# Testing nvim

## Starting an instance

- Run each case in a fresh instance started with `--clean -n`,
  with its own copy of any file it writes.
- Give it a fixed size, as with `--cmd 'set lines=40 columns=160'`.
- Set the plugin up with `--cmd`, which runs before the windows are made, as an init file does,
  while `-c` runs after them.
- Check in each case that the plugin is on, such as by a map it makes,
  as a run without it reads as stock.
- Wait until `v:vim_did_enter` is 1 before setting a case up over RPC,
  as nvim answers while it still starts,
  and the rest of its startup can make another window current.
- Cap the instances running at once, and stop each by its PID, never by `pkill -f`.

## Running it in tmux

- Give the pane the instance's size too, as with `tmux -L <name> new-session -d -x 160 -y 40`,
  as nvim keeps the size `--cmd` sets while the pane shows only its own.
- Name the server for that test alone,
  as a tmux command with no target can act on another test's pane.
- Pass the same `-L` to every other tmux command for that pane,
  as without it tmux acts on the server of the session it runs in, if any, else on the default one.
- Read the screen with `tmux -L <name> capture-pane`, with `-e` for colors,
  only once it shows the expected text or two captures a moment apart agree,
  as the terminal shows a redraw after nvim has answered.
- Read colors there, as a headless nvim's `nvim__inspect_cell()` can misreport them.

## Building the test text

- Build test text with `setline()`,
  as an Ex range takes in the whole of any closed fold that either of its ends lies in.
- Set 'undolevels' to -1 only while building the text, and put it back with `set undolevels&`,
  so that a `u` among the steps undoes their changes but not the text.

## Sending steps

- Test nvim as the user types:
  send each step as keys through `nvim_input()`, Ex commands included, in a request of its own.
- Send the steps and read the state over a connection kept open for the case,
  as from an `nvim -l` script with `sockconnect()` and `rpcrequest()`,
  as each `--remote-send` or `--remote-expr` starts an nvim of its own.
- Have such a script write what it reads with `io.stdout:write()`, as its `print()` goes to stderr.
- `:normal`, `nvim_command()` and `feedkeys()` with the x flag skip the input loop,
  so its events, such as `CursorMoved` and `SafeState`, don't come as they do for typed keys.
- Test keys typed at once separately from keys typed one by one,
  as keys sent together run ahead of the callbacks that earlier ones schedule.

## Waiting for a step

Before the next step, wait until nvim has run everything the step set off, not a fixed time:

1. Wait while keys are left to read or a child process runs.
2. Schedule a marker with `vim.schedule()` and wait until it has run.
3. Schedule one more and wait until it has run too.

An answer from `nvim_get_mode()` can't stand in for the marker,
as it answers at once even with work queued.

A `SafeState` autocmd that notifies the test can't stand in for the marker either:

- every request fires it too, `nvim_get_mode()` included;
- it can fire before a callback that a scheduled callback schedules has run;
- none fires while an operator waits, or for the command after CTRL-O in Insert mode.

Keep a fixed wait only where there is nothing to poll:

- timers;
- a plugin's async jobs;
- clicks on one spot, which need more than 'mousetime' between them, or less for a double-click.

Check a new way of waiting against fixed waits on a sample,
and on chained `vim.schedule()` callbacks, before relying on it.

## Requests nvim leaves unanswered

nvim answers no request but fast ones, such as `nvim_get_mode()`:

- at a "Press ENTER" prompt, which comes only with a UI attached, as in tmux;
- after a key that reads the next one itself, as `"`, `g`, `m`, `q`, `r`, `z`, CTRL-W or a count,
  but not after an operator.

`nvim_get_mode()`'s `blocking` is then true,
so check it before reading, and read with a timeout too.
Run setup commands with `:silent`, so that no message brings the prompt up.
Without a UI, nvim goes on past an error that would bring that prompt up,
so empty `v:errmsg` once a case is set up, and read it with the fields you compare.

To time a read out:

- An `nvim -l` script sends the read with `rpcnotify()`,
  as a call that notifies the test back on the channel that `nvim_get_api_info()` names first,
  and awaits that with `vim.wait()`, as `rpcrequest()` takes no timeout.
  It numbers each read and awaits the reply with that number,
  as one that timed out still answers once nvim goes on, ahead of the next.
- pynvim times a read out over a second connection,
  as it sends nothing more on one while a request waits.
  Its replies carry ids of their own, so it needs no numbers.

## Comparing with stock

- Compare with stock by running the same steps with the plugin's setup doing nothing.
- Compare fields, not screens:
  the cursor with its column, the top line and filler, folds and mode,
  and 'curswant' by pressing `j` after the step.
- Run the same steps twice in unchanged instances,
  to learn which fields differ between identical runs,
  and leave those out when comparing with the changed one.
- Read another window's top line with `winsaveview()` in it.
  `line('w0')` there applies its 'scrolloff' as if it were current
  once its top line is due to be worked out again, as after a fold change or `winrestview()` there,
  though `winrestview()` itself scrolls nothing.

## Timing versions

Time versions in turn within each repetition, and compare medians.
Time them again in another order, as a difference that moves with the order isn't the code's.
