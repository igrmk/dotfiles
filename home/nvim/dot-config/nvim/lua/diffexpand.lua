-- Fold each run of unchanged lines in a diff into three lines, as GitHub and GitLab show it:
-- one opening downward, the run's count, and one opening upward.
-- A run of fewer than min_fold lines doesn't fold,
-- and a run that a step would leave shorter folds into one line, which opens all of it.
-- Diff folds open only whole, so the runs become manual folds, made from the diff folds.
-- Manual folds don't follow the other panes the way diff folds do,
-- so the fold commands get wrappers that act on every pane,
-- and a fold that a click opens or closes in one pane changes in every pane once Neovim has run it.
-- When the diff changes, the runs fold again from the fresh diff folds.

local M = {}

local config = {
    -- Lines that the lines opening downward and upward show, times the count.
    lines = 20,
    -- The fewest lines a run needs to fold, as folding a shorter run saves too little.
    min_fold = 15,
    -- Make zj and zk show a step below and above the cursor,
    -- instead of moving to the next or previous fold.
    step_keys = true,
}

-- What diff folds answer to the keys that make, delete or erase a fold by hand.
local refusals = {
    zf = "E350: Cannot create fold with current 'foldmethod'",
    zF = "E350: Cannot create fold with current 'foldmethod'",
    zd = "E351: Cannot delete fold with current 'foldmethod'",
    zD = "E351: Cannot delete fold with current 'foldmethod'",
    zE = "E352: Cannot erase folds with current 'foldmethod'",
}

local fold_keys = { 'za', 'zA', 'zo', 'zO', 'zc', 'zC', 'zv', 'zx', 'zX', 'zr', 'zR', 'zm', 'zM', 'zi', 'zn', 'zN' }
vim.list_extend(fold_keys, vim.tbl_keys(refusals))

-- Each folded pane's buffer, changedtick, line count and diff key as of its last folding,
-- the anchor mark lines of its tab page's last diff before that,
-- its diff runs, and how it folds each run.
-- With an external diff, the changedtick is that of its tab page's last diff.
local state = {}
-- The same record for a diff window left on diff folds, as its panes' runs don't pair up.
local plain = {}
-- Each folded window's own 'foldtext', to give back when it leaves the diff.
local own = {}
-- Each folded buffer's own 'foldtext', to give a window that takes diffexpand's over from it.
local own_buf = {}
-- Each window's view as of the last check, to tell a motion along the line from a jump,
-- and to keep its top line when a fold opens on the line of that check,
-- and whether a closed fold held its cursor line then,
-- as only then can a motion since have opened that fold.
local last_view, was_closed = {}, {}
-- Each tab page's anchor mark lines as of its last diff,
-- as a diff with marks that moved, such as on :diffupdate, changes the runs with no edit.
local diffed_anchors = {}
-- Each tab page's diff buffers' changedticks as of its last diff,
-- as Neovim diffs an edit that keeps the line count only before the next redraw.
local diffed_tick = setmetatable({}, { __index = function() return {} end })
-- The maps set on each buffer, to delete when no pane shows it.
local mapped = {}
-- The buffers hidden while 'diffopt' had hiddenoff, which Neovim took out of its diff then.
local hidden_off = {}
-- The namespace of the key callback and of the extmark that follows a pressed line.
local ns = vim.api.nvim_create_namespace('diffexpand')

local refold, on_diff_updated

-- Whether diffexpand is setting an option,
-- as the other panes take a 'foldlevel' that the user sets, but not one that diffexpand sets.
local setting = false
local function setl(win, name, value)
    setting = true
    vim.api.nvim_set_option_value(name, value, { scope = 'local', win = win })
    setting = false
end

local function diff_wins(tab)
    return vim.tbl_filter(function(win) return vim.wo[win].diff end, vim.api.nvim_tabpage_list_wins(tab or 0))
end

local function folded(win) return state[win or vim.api.nvim_get_current_win()] and vim.wo[win or 0].diff end

-- The diff panes that diffexpand folds.
local function panes() return vim.tbl_filter(folded, vim.api.nvim_tabpage_list_wins(0)) end

local function has_diffopt(item) return vim.list_contains(vim.split(vim.o.diffopt, ','), item) end

-- A buffer's 'diffanchors': its own value, else the global one,
-- but none unless 'diffopt' has anchor, as Neovim uses 'diffanchors' only then.
local function diffanchors(buf) return has_diffopt('anchor') and vim.fn.getbufvar(buf, '&diffanchors') or '' end

-- Whether a pane's window shows a file outside the diff while the pane's buffer stays loaded,
-- which Neovim keeps in its diff unless 'diffopt' had hiddenoff when the buffer was hidden,
-- and the pane keeps its runs for the buffer's return.
local function away(win)
    local s = state[win]
    return s and s.buf ~= vim.api.nvim_win_get_buf(win) and not vim.wo[win].diff
        and vim.api.nvim_buf_is_loaded(s.buf) and not hidden_off[s.buf]
end

-- The tab's diff buffers, in order, with those of the panes away.
local function diff_bufs(tab)
    local bufs = vim.tbl_map(vim.api.nvim_win_get_buf, diff_wins(tab))
    for _, win in ipairs(vim.api.nvim_tabpage_list_wins(tab or 0)) do
        if away(win) then table.insert(bufs, state[win].buf) end
    end
    return vim.fn.uniq(vim.fn.sort(bufs, 'n'))
end

-- Each of the tab's diff buffers with what fn gives for it, one per line.
local function per_buf(tab, fn)
    return table.concat(vim.tbl_map(function(buf) return buf .. ':' .. fn(buf) end, diff_bufs(tab)), '\n')
end

-- Note the current tab page's diff: each diff buffer's changedtick,
-- and its anchors with each mark replaced by its line, as a mark moves without an edit;
-- on DiffUpdated, and after this module's own :diffupdate, which fires none inside an autocmd.
local function note_diff()
    local tab = vim.api.nvim_get_current_tabpage()
    diffed_anchors[tab] = per_buf(0, function(buf)
        return (diffanchors(buf):gsub("'(.)", function(mark)
            local ok, pos = pcall(vim.api.nvim_buf_get_mark, buf, mark)
            return ok and pos[1] or 0
        end))
    end)
    diffed_tick[tab] = {}
    for _, buf in ipairs(diff_bufs()) do diffed_tick[tab][buf] = vim.b[buf].changedtick end
end

-- Whether Neovim diffs an edit by itself, where an external diff does only on :diffupdate.
local function internal() return has_diffopt('internal') and vim.o.diffexpr == '' end

-- The items of 'diffopt' that change the diff,
-- leaving out those that set only how the panes open, close and show.
local function diff_items()
    local shows = { 'closeoff', 'filler', 'foldcolumn', 'followwrap', 'hiddenoff', 'horizontal', 'inline', 'vertical' }
    return table.concat(vim.tbl_filter(function(item) return not vim.list_contains(shows, item:match('^[^:]*')) end,
        vim.split(vim.o.diffopt, ',')), ',')
end

local function record(win)
    local buf, tab = vim.api.nvim_win_get_buf(win), vim.api.nvim_win_get_tabpage(win)
    -- An external diff takes an edit in only on :diffupdate, but a change of line count at once.
    return { buf = buf, tick = internal() and vim.b[buf].changedtick or diffed_tick[tab][buf],
        lines = vim.api.nvim_buf_line_count(buf), anchors = diffed_anchors[tab],
        -- What the runs depend on besides the text and the lines of the marks that anchor the diff:
        -- the items of 'diffopt' that change the diff,
        -- the tab's diff buffers and their 'diffanchors'.
        -- Neovim diffs again itself when any of them changes.
        key = diff_items() .. '\n' .. per_buf(tab, diffanchors) }
end

-- Whether a window has a record that still fits its buffer, text and diff,
-- and for a folded pane, whether its folds are still manual,
-- as :diffthis and Diffview put a pane back on diff folds.
local function still(win)
    local r = state[win] or plain[win]
    if not r or r == state[win] and vim.wo[win].foldmethod ~= 'manual' then return false end
    return vim.iter(record(win)):all(function(name, value) return r[name] == value end)
end

-- Whether every pane's runs fit its diff, which may be due yet after a change.
local function fresh() return vim.iter(panes()):all(still) end

-- The line that shows lnum: the first line of its closed fold, or itself.
local function shown_line(lnum) return vim.fn.foldclosed(lnum) == -1 and lnum or vim.fn.foldclosed(lnum) end

-- The last line that the line showing lnum shows: the last line of its closed fold, or itself.
local function shown_last(lnum) return math.max(vim.fn.foldclosedend(lnum), lnum) end

-- The current window's runs of folded lines in line order, each as { first, last }.
local function runs()
    local result, lnum, line_count = {}, 1, vim.fn.line('$')
    while lnum <= line_count do
        local first = lnum
        -- Skip a closed fold in one step; walk an open one line by line.
        while vim.fn.foldlevel(lnum) > 0 do lnum = shown_last(lnum) + 1 end
        if lnum > first then table.insert(result, { first = first, last = lnum - 1 }) end
        lnum = lnum + 1
    end
    return result
end

-- The fewest lines a fold needs to close in every window of the tab page's diff:
-- more than the largest 'foldminlines' among them.
-- Read it before entering a pane,
-- as reading another window's option while in a pane of another tab page
-- leaves that pane the tab page's current window.
local function closable_size(tab)
    return vim.fn.max(vim.tbl_map(function(win) return vim.wo[win].foldminlines end, diff_wins(tab))) + 1
end

-- Fold lines first to last of the current window into a run's three lines,
-- leaving out a line that would open toward an end of the file.
-- So that every pane folds alike,
-- the folds take the sizes of a run of size lines, the shortest of the paired runs' folded parts,
-- and hold at least closable lines, to close in every window of the diff.
-- Return the first line of each fold.
local function fold_run(first, last, size, closable)
    local shortest = math.max(config.min_fold, closable)
    if size < shortest then return {} end
    local down, up, starts = first > 1 and 1 or 0, last < vim.fn.line('$') and 1 or 0, {}
    -- The lines opening downward and upward show a step whatever they hold,
    -- so in a run too short for that they hold less, and leave the middle line a fold that closes.
    local side = math.min(config.lines, math.floor((size - closable) / math.max(down + up, 1)))
    -- They show only when a step leaves the shortest fold.
    if size < config.lines + shortest or side < closable then side = 0 end
    down, up = down * side, up * side
    for _, fold in ipairs({ { first, first + down - 1 }, { first + down, last - up }, { last - up + 1, last } }) do
        if fold[1] <= fold[2] then
            vim.cmd(('%d,%dfold'):format(fold[1], fold[2]))
            table.insert(starts, fold[1])
        end
    end
    return starts
end

-- Fold the current window afresh as the layout of its state says, noting where each fold starts,
-- with every fold closed.
-- A layout is a run's folded part, folded as a run of size lines,
-- or one fold laid out open, which relayout_runs() opens,
-- as za on the middle line leaves a run, so that za folds it back.
local function fold_as_laid_out(closable)
    vim.cmd('normal! zE')
    for _, l in pairs(state[vim.api.nvim_get_current_win()].layout) do
        if l.open then vim.cmd(('%d,%dfold'):format(l.first, l.last)) end
        l.starts = l.open and { l.first } or fold_run(l.first, l.last, l.size, closable)
    end
end

-- Call fn in a window with folding on, as foldlevel() and foldclosed() see no fold without it.
local function with_folds(win, fn)
    local on = vim.wo[win].foldenable
    if not on then setl(win, 'foldenable', true) end
    local ok, result = pcall(vim.api.nvim_win_call, win, fn)
    if not on then setl(win, 'foldenable', false) end
    if not ok then error(result, 0) end
    return result
end

-- Which line of its run the closed fold holding lnum in the current window is:
-- the one opening 'down' or 'up', the 'middle' one, or the 'only' one of a short run.
-- Outside a closed fold, nil.
local function kind(lnum)
    local first, last = vim.fn.foldclosed(lnum), vim.fn.foldclosedend(lnum)
    if first == -1 then return end
    local after_fold, before_fold = vim.fn.foldlevel(first - 1) > 0, vim.fn.foldlevel(last + 1) > 0
    if not (after_fold or before_fold) then
        -- A run laid out open that :foldclose closed counts as a middle line, which opens it whole.
        local s = state[vim.api.nvim_get_current_win()]
        return s and vim.iter(s.layout):any(function(l) return l.open and l.first == first end) and 'middle' or 'only'
    end
    if (after_fold or first == 1) and (before_fold or last == vim.fn.line('$')) then return 'middle' end
    return before_fold and 'down' or 'up'
end

-- A line as wide as the current window's text with the label in the middle, padded with fill.
local function centered(label, fill)
    local info = vim.fn.getwininfo(vim.api.nvim_get_current_win())[1]
    local side = info.width - info.textoff - vim.fn.strdisplaywidth(label)
    return fill:rep(math.floor(side / 2)) .. label .. fill:rep(math.ceil(side / 2))
end

function M.foldtext()
    local first, last = vim.v.foldstart, vim.v.foldend
    if not folded() then return vim.fn.foldtext() end
    local arrow = ({ down = '↓', up = '↑', only = '↕' })[kind(first)]
    -- A step, whatever the line holds, or the lines of a short run's line.
    local count = arrow == '↕' and last - first + 1 or config.lines
    if arrow then return centered((' %s %d lines '):format(arrow, count), '─') end
    -- The middle line counts the whole run, with the lines opening downward and upward.
    local above, below = vim.fn.foldclosed(first - 1), vim.fn.foldclosedend(last + 1)
    local run_first, run_last = above ~= -1 and above or first, below ~= -1 and below or last
    return centered((' %d unchanged lines '):format(run_last - run_first + 1), '·')
end

-- Hand a key that diffexpand doesn't handle to the builtin,
-- through the input loop, where its error or beep stops a running macro.
local function builtin(keys) vim.api.nvim_feedkeys(keys, 'in', false) end

-- Report a failure as Neovim does, which also stops a running macro.
local function fail(message) vim.api.nvim_echo({ { message } }, true, { err = true }) end

-- Whether Visual or Select mode is on.
local function selecting() return vim.fn.mode():match('^[vVsS\22\19]') end

-- The keys that hand key, with the count typed before it, to the builtin.
-- After CTRL-O in Insert or Select mode, the builtin runs once that mode is back,
-- so it takes another CTRL-O.
local function typed(key)
    local count, mode = vim.v.count > 0 and vim.v.count or '', vim.fn.mode(1)
    return ((mode:match('^ni') or mode:match('^[vV\22]s')) and vim.keycode('<C-o>') or '') .. count .. key
end

-- In Select mode, and in Visual mode for the one command after CTRL-O in Select mode,
-- :normal! would type over the selection, or end that command and type the next one,
-- so switch to Visual mode, and return a function that switches back.
local function visual_meanwhile()
    local mode, ctrl_g = vim.fn.mode(1), vim.keycode('<C-g>')
    local keys = mode:match('^[sS\19]') and ctrl_g or mode:match('^[vV\22]s') and ctrl_g .. ctrl_g
    if not keys then return function() end end
    vim.cmd('normal! ' .. keys)
    return function() vim.cmd('normal! ' .. ctrl_g .. (#keys > 1 and vim.keycode('<C-o>') or '')) end
end

-- Fail as a builtin move does, with Neovim's own beep, which also stops a running macro,
-- through CTRL-\ and a key that it takes no command for,
-- and after an operator, which only an error ends, with an error that has no text,
-- leaving v:errmsg as it was.
local function beep()
    if not vim.fn.mode(1):match('^no') then return builtin(typed(vim.keycode('<C-\\>x'))) end
    local errmsg = vim.v.errmsg
    vim.api.nvim_echo({ { '' } }, false, { err = true })
    vim.v.errmsg = errmsg
end

-- A line's row in the current window, counting the folds, diff filler and virtual lines above it.
-- screenpos() can't tell: it sees no row once the window is scrolled sideways.
local function row_of(lnum)
    local view = vim.fn.winsaveview()
    -- Measure from the top line's text to the line's, and add the filler shown above the top line.
    local range = { start_row = view.topline - 1, start_vcol = 0, end_row = lnum - 1, end_vcol = 0 }
    return vim.api.nvim_win_text_height(0, range).all + view.topfill + 1
end

-- Changing folds moves the cursor, and scrollbind drags the other panes along,
-- so every change to folds saves the panes' views first and restores them after.
local function save_views(wins)
    local views = {}
    vim.iter(wins):each(function(win) views[win] = vim.api.nvim_win_call(win, vim.fn.winsaveview) end)
    return views
end

local function restore_views(views)
    for win, view in pairs(views) do vim.api.nvim_win_call(win, function() vim.fn.winrestview(view) end) end
end

-- Sync the windows bound to the current one by 'scrollbind' and 'cursorbind',
-- and scroll it as its cursor asks, as the end of a command does,
-- with the cursor kept where it is, also past the end of its line in Insert mode.
local function sync_bound()
    local view = vim.fn.winsaveview()
    vim.cmd('normal! ' .. vim.keycode('<Ignore>'))
    vim.fn.winrestview({ lnum = view.lnum, col = view.col, coladd = view.coladd, curswant = view.curswant })
end

-- 'scrollbind' lined the other panes up with this one while their folds differed,
-- so have Neovim take another bound window for the one it last synced, by setting its 'scrollbind',
-- which, with jump in 'scrollopt' meanwhile, makes its next sync line every bound window up
-- from this one in one step.
local function line_up()
    local current, jump = vim.api.nvim_get_current_win(), vim.o.scrollopt:find('jump')
    vim.iter(vim.api.nvim_tabpage_list_wins(0))
        :filter(function(win) return win ~= current and vim.wo[win].scrollbind end)
        :take(1):each(function(win) setl(win, 'scrollbind', true) end)
    if not jump then vim.cmd('noautocmd set scrollopt+=jump') end
    sync_bound()
    if not jump then vim.cmd('noautocmd set scrollopt-=jump') end
end

-- With fn, change the folds of the panes in views, with 'scrollbind' off,
-- as it would make each :normal! scroll the other panes, which restore_views undoes.
-- Put the panes' views back before turning 'scrollbind' on again,
-- as Neovim notes where each pane is then, and syncs bound windows from there.
-- The current pane comes last, as Neovim syncs the columns only from the pane it was last set in.
-- When a closed fold now holds the current pane's old top line below the fold's first line,
-- and a window outside the panes is bound,
-- 'scrollbind' goes back on in the pane at that line, with folding off,
-- as the noted line would move to the fold's first line, and the bound window with it.
local function unbound(views, fn)
    local current, wins, bound = vim.api.nvim_get_current_win(), vim.tbl_keys(views), {}
    local outside = vim.iter(vim.api.nvim_tabpage_list_wins(0)):any(function(win)
        return vim.wo[win].scrollbind and not views[win]
    end)
    -- Sync a window bound outside wins first,
    -- from a scroll the pane made earlier in the same command,
    -- which it would miss once Neovim notes the pane's top line again.
    if vim.wo[current].scrollbind and views[current] and outside then
        sync_bound()
        -- That also scrolled the pane as its cursor asks,
        -- and the other panes and the bound windows with it, and moved the other cursors,
        -- so keep their new views.
        vim.iter(pairs(save_views(wins))):each(function(win, now) views[win] = now end)
    end
    for _, win in ipairs(wins) do bound[win] = vim.wo[win].scrollbind end
    vim.iter(wins):each(function(win) setl(win, 'scrollbind', false) end)
    local ok, err = pcall(fn)
    if ok then ok, err = pcall(restore_views, views) end
    for win, on in pairs(bound) do if win ~= current then setl(win, 'scrollbind', on) end end
    local view = views[current]
    if bound[current] and shown_line(view.topline) < view.topline and outside then
        setl(current, 'foldenable', false)
        vim.fn.winrestview({ topline = view.topline })
        setl(current, 'scrollbind', true)
        setl(current, 'foldenable', true)
        vim.fn.winrestview(view)
    elseif bound[current] ~= nil then
        setl(current, 'scrollbind', bound[current])
    end
    -- A bound pane with folding off keeps its top line while a fold closes around this one's,
    -- which Neovim lines up only once this one scrolls.
    local off = vim.iter(wins):any(function(win) return bound[win] and not vim.wo[win].foldenable end)
    if bound[current] and vim.wo.foldenable and off then line_up() end
    if not ok then error(err, 0) end
end

-- The index of the current pane's run that holds lnum, if any.
local function run_index(lnum)
    for i, run in ipairs(state[vim.api.nvim_get_current_win()].runs) do
        if run.first <= lnum and lnum <= run.last then return i end
    end
end

-- The lines that the layout of the run at index folds in the current pane, or in pane win:
-- the ones no step has shown, as steps show a run from its ends.
-- With every line shown, first is past last; with no run, nil.
local function folded_part(index, win)
    local l = state[win or vim.api.nvim_get_current_win()].layout[index]
    return l and { first = l.first, last = #l.starts > 0 and l.last or l.first - 1 }
end

-- The folded part of the run at index in each pane, and the length of the shortest.
local function folded_parts(index)
    local parts = {}
    for _, win in ipairs(panes()) do parts[win] = folded_part(index, win) end
    return parts, vim.fn.min(vim.tbl_map(function(p) return p.last - p.first + 1 end, vim.tbl_values(parts)))
end

-- Lay out anew in every pane the runs that changes gives, keyed by index, then by pane,
-- and fold each pane afresh, which keeps a selection, where zd would act on it.
-- The folds of the other runs become in every pane as open or closed as they are in this one,
-- as Neovim's :foldclose closes a fold in every bound diff window.
-- Return the panes' views from before.
local function relayout_runs(changes)
    local current, closable, views, opened = vim.api.nvim_get_current_win(), closable_size(), save_views(panes()), {}
    -- Every fold made is closed, so note which of the other runs' folds are open here,
    -- to open again, taking one of no more screen lines than 'foldminlines' for closed,
    -- as it shows open either way.
    -- A run laid out open counts as open, as Neovim keeps an opened fold open.
    with_folds(current, function()
        for index, l in pairs(state[current].layout) do
            for i, lnum in ipairs(not changes[index] and l.starts or {}) do
                local range = { start_row = lnum - 1, start_vcol = 0, end_row = (l.starts[i + 1] or l.last + 1) - 2 }
                range.end_row = math.min(range.end_row, range.start_row + vim.wo.foldminlines)
                local height = vim.fn.foldclosed(lnum) == -1 and vim.api.nvim_win_text_height(0, range)
                if height and (l.open or height.all - height.fill > vim.wo.foldminlines) then
                    table.insert(opened, { index, i })
                end
            end
        end
    end)
    -- A changed run opens only when laid out open, as its one fold.
    for index, layouts in pairs(changes) do if layouts[current].open then table.insert(opened, { index, 1 }) end end
    local back = visual_meanwhile()
    unbound(views, function()
        for win in pairs(views) do
            for index, layouts in pairs(changes) do state[win].layout[index] = layouts[win] end
            with_folds(win, function()
                fold_as_laid_out(closable)
                -- A run folds into fewer lines once the largest 'foldminlines' grew.
                vim.iter(opened):map(function(o) return state[win].layout[o[1]].starts[o[2]] end)
                    :each(function(lnum) vim.cmd(lnum .. 'foldopen') end)
            end)
        end
    end)
    back()
    return views
end

-- Open a folded line as za does: the one holding the line at, else the cursor's,
-- or with kind, show a step of its run that way.
-- Count steps show, and the cursor lands on the line cursor, else where za puts it.
-- With keep_row, or a cursor that stays above the folded part of a run growing upward,
-- the cursor keeps its row, else the line below that part does.
-- With cursor_may_move, the cursor moves down rather than scroll the window back to it.
-- With top, the window keeps that top line and filler for a cursor above the run's folded part.
local function open(opts)
    local at = opts.at or vim.fn.line('.')
    local k, cursor, fold_first, index = opts.kind or kind(at), opts.cursor, vim.fn.foldclosed(at), run_index(at)
    if not (k and index) then return end
    local parts, size = folded_parts(index)
    local part, n = parts[vim.api.nvim_get_current_win()], opts.count * config.lines
    local keep_row = opts.keep_row or k == 'up' and cursor and not opts.cursor_may_move and cursor < part.first
    local anchor = keep_row and shown_line(cursor) or (k == 'up' and part.last + 1)
    local keep = anchor and vim.fn.line('w0') <= anchor and anchor <= vim.fn.line('w$') and row_of(anchor)
    local function layout_of(p)
        if k == 'down' then return { first = p.first + n, last = p.last, size = size - n } end
        if k == 'up' then return { first = p.first, last = p.last - n, size = size - n } end
        -- Keep the run one open fold; a short run's line leaves none.
        return { first = p.first, last = p.last, open = k == 'middle' and p.first <= p.last, size = 0 }
    end
    local view = relayout_runs({ [index] = vim.tbl_map(layout_of, parts) })[vim.api.nvim_get_current_win()]
    local old_top = cursor and cursor < part.first and opts.top
    if old_top or not keep then
        -- A middle line keeps its row:
        -- the line below the run's first takes it when the line opening downward shows above it.
        local below_down = fold_first > part.first and part.first >= view.topline
        local middle = (k == 'middle' or k == 'only') and (below_down and part.first + 1 or fold_first) or view.lnum
        return vim.fn.winrestview(vim.tbl_extend('force', view, old_top or {}, { lnum = cursor or middle }))
    end
    -- The cursor's line may now show in another fold.
    if keep_row then anchor = shown_line(cursor) end
    -- Scroll the line back to its row a filler, virtual or shown line at a time, as CTRL-Y does,
    -- but by screen rows, as a wrapped line takes several, and with no :normal!,
    -- whose syncs would let 'scrolloff' move the other panes' cursors.
    -- The cursor visits the line only to place it, so only the final cursor must respect scrolloff.
    local so, top, fill = vim.wo[0][0].scrolloff, anchor, 0
    -- The filler and virtual lines above line l, of which diff_filler() counts only the filler.
    local function above(l)
        return vim.api.nvim_win_text_height(0, { start_row = l - 1, end_row = l - 1, end_vcol = 0 }).all
    end
    setl(0, 'scrolloff', 0)
    vim.fn.winrestview({ topline = top, topfill = fill, lnum = anchor })
    while row_of(anchor) < keep and (fill < above(top) or top > 1) do
        if fill < above(top) then fill = fill + 1 else top, fill = shown_line(top - 1), 0 end
        vim.fn.winrestview({ topline = top, topfill = fill, lnum = anchor })
    end
    -- Have Neovim take the top line before 'scrolloff' is back.
    vim.fn.line('w0')
    setl(0, 'scrolloff', so)
    -- The cursor lands on the line cursor, else on the last line shown, which takes its row.
    -- With no cursor, or with cursor_may_move,
    -- a line that ends above the window or in 'scrolloff'
    -- gives way to the first line below it clear of 'scrolloff'.
    local lnum = cursor or part.last
    if not cursor or opts.cursor_may_move then
        lnum = math.max(lnum, vim.fn.line('w0'))
        local rows = vim.fn.line('w0') > 1
            and math.min(vim.wo.scrolloff, math.floor((vim.api.nvim_win_get_height(0) - 1) / 2)) or 0
        while lnum < vim.fn.line('$') and row_of(lnum) <= rows do lnum = shown_last(lnum) + 1 end
    end
    vim.fn.winrestview({ lnum = lnum, col = view.col, coladd = view.coladd, curswant = view.curswant })
end

-- Fold back into three lines, in every pane,
-- the part of the run holding lnum that no step has shown.
-- Unless keep, a cursor in the fold opening downward or upward lands on the middle line,
-- so that the next za opens the whole run again,
-- and one in the middle fold stays, as Neovim's zc keeps it, as does one outside the folded part.
local function fold_back(lnum, keep)
    local index = run_index(lnum)
    if not index then return end
    local parts, size = folded_parts(index)
    local part, cursor = parts[vim.api.nvim_get_current_win()], vim.fn.line('.')
    relayout_runs({ [index] = vim.tbl_map(function(p) return vim.tbl_extend('force', p, { size = size }) end, parts) })
    if keep or cursor < part.first or cursor > part.last then return end
    local middle = kind(part.first) == 'down' and vim.fn.foldclosedend(part.first) + 1 or part.first
    if vim.fn.foldclosed(cursor) ~= middle then vim.api.nvim_win_set_cursor(0, { middle, vim.fn.col('.') - 1 }) end
end

-- Show count steps of the nearest folded line below the cursor, or above it, toward the cursor,
-- which keeps its line and row.
local function step_toward(down, count)
    local lnum = vim.fn.line('.')
    local k = kind(lnum)
    -- On the line that opens toward the side the key steps to, on a short run's line,
    -- or on a run closed whole, the key opens it as za does,
    -- which keeps a cursor below the fold's first line on its line.
    local whole = k == 'middle' and vim.fn.foldlevel(shown_line(lnum) - 1) + vim.fn.foldlevel(shown_last(lnum) + 1) == 0
    if k == (down and 'down' or 'up') or k == 'only' or whole then
        return open({ count = count, cursor = lnum ~= vim.fn.foldclosed(lnum) and lnum })
    end
    local step, line_count = down and 1 or -1, vim.fn.line('$')
    local at = (down and shown_last(lnum) or shown_line(lnum)) + step
    -- On a middle line, the lines below it show upward and the ones above it downward.
    local step_kind = ((k == 'middle' and vim.fn.foldclosed(at) ~= -1) == down) and 'up' or 'down'
    -- Find the nearest closed fold past the one under the cursor.
    while vim.fn.foldclosed(at) == -1 and at >= 1 and at <= line_count do at = at + step end
    if vim.fn.foldclosed(at) == -1 then return beep() end
    open({ kind = step_kind, at = at, cursor = lnum, keep_row = true, cursor_may_move = true, count = count })
end

-- The line that count moves of key reach from the cursor, or nil,
-- as on diff folds, where a run's folded part is one fold rather than three:
-- zj and zk reach the start of the count-th next one or the end of the count-th one before,
-- or of the farthest one when fewer lie there,
-- and ]z and [z the end or start of the open one holding the cursor.
local function move_target(key, count)
    local lnum = vim.fn.line('.')
    if key:match('^z[jk]$') then
        local layouts, forward = vim.iter(state[vim.api.nvim_get_current_win()].layout), key == 'zj'
        local lines = (forward and layouts or layouts:rev()):map(function(l)
            local line = forward and l.first or l.last
            return #l.starts > 0 and (line - lnum) * (forward and 1 or -1) > 0 and line or nil
        end):take(count):totable()
        return lines[#lines]
    end
    -- As on diff folds, ]z and [z don't move from a closed fold, also with folding off.
    if with_folds(0, function() return vim.fn.foldclosed(lnum) ~= -1 end) then return end
    local part = folded_part(run_index(lnum))
    local edge = part and (key == ']z' and part.last or part.first)
    if edge and part.first <= lnum and lnum <= part.last and edge ~= lnum then return edge end
end

-- Move as key does on diff folds, in every mode, as the <Cmd> that move maps give in a folded pane.
-- After an operator, . repeats the <Cmd> as text,
-- which stays valid when the maps are set again, unlike a Lua callback.
function M._move(key)
    -- Read the count and the mode first,
    -- as folding the runs again runs :normal!, which resets them.
    local count, mode = vim.v.count1, vim.fn.mode(1)
    on_diff_updated()
    local target = folded() and move_target(key, count)
    -- Folding the runs again may have left the pane on diff folds,
    -- where the builtin key finds the line,
    -- and where its failure, which :normal! hides, must still cancel an operator.
    if not folded() then
        local from, back, crb, scb = vim.fn.winsaveview(), visual_meanwhile(), vim.wo.cursorbind, vim.wo.scrollbind
        -- Keep the other panes still, as :normal! would sync them to the line it finds.
        setl(0, 'cursorbind', false)
        setl(0, 'scrollbind', false)
        vim.cmd('keepjumps silent! normal! ' .. count .. key)
        target = vim.fn.line('.') ~= from.lnum and vim.fn.line('.')
        -- Turn them on again only with the view back, as Neovim then notes where this pane is.
        vim.fn.winrestview(from)
        setl(0, 'scrollbind', scb)
        setl(0, 'cursorbind', crb)
        back()
    end
    if not target then return beep() end
    -- A closed fold counts whole in Visual mode,
    -- and to an operator forced linewise, or forced characterwise going down,
    -- so a move onto one goes on to the end of the run's folded part away from where it started,
    -- unless that part holds where the selection started, as the run is one fold on diff folds.
    -- search() below sets the column that j and k keep to, so read it first.
    local start, force, want = vim.fn.line('v'), mode:match('^no(.)'), vim.fn.winsaveview().curswant
    local whole = mode:match('^[vV\22]') or force == 'V' or (force == 'v' and target > start)
    local part = whole and folded() and vim.fn.foldclosed(target) ~= -1 and folded_part(run_index(target))
    if part then target = start < part.first and part.last or start > part.last and part.first or target end
    -- As Neovim's, a move is a jump.
    -- Set the context mark through search(), as the builtin move sets it,
    -- not with m' or :mark ', which keep the new mark even where the cursor stays,
    -- so that Neovim still gives the old mark back
    -- when an operator leaves the cursor on the new one.
    vim.fn.search([[\%#]], 'cs')
    -- On the first column, keeping the one that j and k keep to.
    vim.fn.winrestview({ lnum = target, col = 0, coladd = 0, curswant = want })
end

-- End the selection and act on its lines as diff folds do:
-- open every run it touches whole, or fold each back.
local function on_lines(key)
    -- Read the column that j and k keep to before <Esc> puts the cursor back on its line.
    local curswant = vim.fn.winsaveview().curswant
    vim.cmd('normal! ' .. vim.keycode('<Esc>'))
    local current, opens, last = vim.api.nvim_get_current_win(), key:match('^z[oO]$'), vim.fn.line("'>")
    -- The cursor lands at the selection's left edge on its first line, as with the builtin,
    -- but keeps its column on the first of several lines selected linewise,
    -- with the offset of 'virtualedit' either way.
    local mode, pos, _, first, col, off, want = vim.fn.visualmode(), vim.fn.getpos('.'), unpack(vim.fn.getpos("'<"))
    if mode == 'V' and pos[2] == first and first < last then col, off = pos[3], pos[4] end
    if mode == '\22' then
        -- A block drawn leftward starts right of its left edge,
        -- and with 'virtualedit', a corner can lie past the end of its line,
        -- where the cursor lands.
        local function vcol(p) return vim.fn.virtcol({ p[2], p[3] }, true)[1] + p[4] end
        local left = math.min(vcol({ 0, first, col, off }), vcol(vim.fn.getpos("'>")))
        local eol = vim.fn.virtcol({ first, '$' })
        col = left >= eol and vim.fn.col({ first, '$' }) or vim.fn.virtcol2col(0, first, left)
        off = left - vim.fn.virtcol({ first, col }, true)[1]
        -- Neovim's zo leaves the cursor at that edge also past the end of the line,
        -- where no call puts a Normal-mode cursor without 'virtualedit' all,
        -- so there j and k keep to the line's end, as Neovim's do,
        -- or to the edge where the cursor stood at that corner, as Neovim keeps the column it had;
        -- inside the line, the cursor sets them, as on a tab or a wide character.
        local edge = pos[2] == first and curswant + 1 == left and left or eol
        want = opens and not vim.o.virtualedit:find('all') and left >= eol and edge or nil
    end
    local changes, touched = {}, false
    vim.iter(ipairs(state[current].runs)):each(function(index)
        local part = folded_part(index)
        -- The lines that steps showed hold no fold.
        if part.first > part.last or part.last < first or last < part.first then return end
        touched = true
        local function opened() return vim.fn.foldclosed(part.first) == -1 and vim.fn.foldclosed(part.last) == -1 end
        if opens and with_folds(current, opened) then return end
        local parts, size = folded_parts(index)
        for _, p in pairs(parts) do p.open, p.size = opens, size end
        changes[index] = parts
    end)
    -- Put the cursor there before the folding too,
    -- as the line-up after it with a bound pane's folding off scrolls to the cursor,
    -- and again after it, as putting the views back keeps the column that j and k keep to.
    vim.fn.cursor({ first, col, off, want })
    if next(changes) then relayout_runs(changes) end
    vim.fn.cursor({ first, col, off, want })
    -- As on diff folds, a selection with no fold fails, which also stops a running macro.
    if not touched then fail('E490: No fold found') end
end

-- Give the other panes and the diff windows on diff folds 'foldlevel' level,
-- and with enable, folding,
-- as Neovim gives a level set in a bound diff window to the other bound diff windows,
-- and as every other fold key acts in every pane, as the runs fold alike in every pane.
local function share_level(level, enable)
    for _, win in ipairs(diff_wins()) do
        if win ~= vim.api.nvim_get_current_win() and (state[win] or vim.wo[win].foldmethod == 'diff') then
            setl(win, 'foldlevel', level)
            if enable then setl(win, 'foldenable', true) end
        end
    end
end

-- Call fn in the current pane; with folding off there, turn it on while fn runs,
-- with every pane's view kept, as Neovim's keys change the folds for when folding is back on.
local function for_folds(fn)
    if vim.wo.foldenable then return fn() end
    unbound(save_views(panes()), function() with_folds(0, fn) end)
end

local function fold_cmd(key)
    return function()
        local count1, keys, visual = vim.v.count1, typed(key), selecting()
        if folded() then on_diff_updated() end
        if not folded() then return builtin(keys) end
        if refusals[key] then return fail(refusals[key]) end
        -- With folding off, Neovim's za, zA, zc and zC turn it on, in every pane of a diff,
        -- and, but for Visual zc and zC, only close the fold under the cursor.
        local only_close = key:match('^z[aAcC]$') and not vim.wo.foldenable
        if only_close then vim.iter(panes()):each(function(win) setl(win, 'foldenable', true) end) end
        -- As Neovim's, these act on the selection's lines, and end it.
        if visual and key:match('^z[oOcC]$') then return on_lines(key) end
        local back = visual_meanwhile()
        -- The other keys keep the selection as it was, which cursor saves, with the column of a $.
        local current, lnum, kept = vim.api.nvim_get_current_win(), vim.fn.line('.'), visual and vim.fn.winsaveview()
        local cursor = kept and { lnum = kept.lnum, col = kept.col, coladd = kept.coladd, curswant = kept.curswant }
        -- With folding off, zo and zO still open the fold, in every pane.
        local first, done = with_folds(current, function() return vim.fn.foldclosed(lnum) end), true
        if key:match('^z[inN]$') then
            local on = key == 'zN' or (key == 'zi' and not vim.wo.foldenable)
            if vim.wo.foldenable ~= on then vim.iter(panes()):each(function(win) setl(win, 'foldenable', on) end) end
        elseif key:match('^z[xXM]$') or (key == 'zm' and vim.wo.foldlevel <= count1) then
            -- zx and zX compute the folds again, as Neovim's do,
            -- and zM and zm fold the runs that on_diff_updated() has just made current.
            -- As Neovim's, they turn folding on, and in the other panes only when it was off here,
            -- and zx and zX give every pane this one's 'foldlevel', which zM and zm set to 0.
            local view, level = vim.fn.winsaveview(), key:match('^z[xX]$') and vim.wo.foldlevel
            refold(panes(), { stored = key:match('^z[mM]$'), enable = not vim.wo.foldenable, level = level })
            -- zx is zX and then zv, which keeps the top line.
            if key == 'zx' and folded() then
                open({ cursor = lnum, count = 1 })
                vim.fn.winrestview({ topline = view.topline, topfill = view.topfill })
            end
        elseif key == 'zv' then
            open({ cursor = lnum, count = 1 })
        elseif key:match('^z[rRm]$') then
            -- The other panes take the 'foldlevel' the key gives this one, bound or not,
            -- which drops the folds that keys opened or closed there,
            -- unless zr leaves it as it was, and take 'foldenable' when zm turns it on here.
            -- They take it first, so that the key, run next, lines them up with this pane.
            -- This pane's folds nest one level deep, if it holds any.
            local level = vim.wo.foldlevel
            local deepest = vim.iter(state[current].layout):any(function(l) return #l.starts > 0 end) and 1 or 0
            local new = key == 'zR' and deepest or key == 'zr' and math.min(level + count1, deepest)
                or math.max(level - count1, 0)
            if key ~= 'zr' or new ~= level then share_level(new, key == 'zm' and not vim.wo.foldenable) end
            done = false
        elseif key:match('^z[jk]$') then
            for_folds(function() step_toward(key == 'zj', count1) end)
        elseif first ~= -1 and key:match('^z[aAoO]$') and not only_close and run_index(lnum) then
            -- As on diff folds, a cursor below the fold's first line keeps its line.
            for_folds(function() open({ cursor = lnum ~= first and lnum, count = count1 }) end)
        elseif first == -1 and vim.fn.foldlevel(lnum) > 0 and key:match('^z[aAcC]$') and run_index(lnum) then
            fold_back(lnum)
        else
            -- With only_close, a closed fold under the cursor leaves nothing to do.
            done = first ~= -1 and only_close
        end
        if cursor then vim.fn.winrestview(cursor) end
        back()
        if not done then builtin(keys) end
    end
end

-- Whether a line of the current pane's open fold, in the run at index,
-- is still folded in another pane.
local function closed_elsewhere(index, lnum)
    local offset = lnum - state[vim.api.nvim_get_current_win()].runs[index].first
    return vim.iter(panes()):any(function(win)
        return with_folds(win, function() return vim.fn.foldclosed(state[win].runs[index].first + offset) ~= -1 end)
    end)
end

-- 'cursorbind' placed the other panes' cursors while this pane's folds differed from theirs,
-- and Neovim syncs it again only once this cursor moves,
-- so put each on the line facing this pane's, with its column, as 'cursorbind' does from this pane,
-- but not the column that j and k keep to, which Neovim leaves after a $ in Visual mode.
local function face_cursors()
    local current, view = vim.api.nvim_get_current_win(), vim.fn.winsaveview()
    local index = vim.wo.cursorbind and run_index(view.lnum)
    for _, win in ipairs(index and panes() or {}) do
        if win ~= current and vim.wo[win].cursorbind then
            local lnum = state[win].runs[index].first + view.lnum - state[current].runs[index].first
            restore_views({ [win] = { lnum = lnum, col = view.col, coladd = view.coladd } })
        end
    end
end

-- Moving onto a folded line opens it, per 'foldopen', but in this pane only and all at once,
-- and some moves open it with the cursor still, so look after every command too,
-- also in Visual and Select mode, where a motion may open the fold it lands in,
-- and in Insert and Replace mode, as starting either on a closed fold opens it.
local function open_moved_into()
    -- Not while an operator waits.
    if not (folded() and vim.fn.mode(1):match('^[nvVsS\22\19iR]v?$')) then return end
    local win, lnum = vim.api.nvim_get_current_win(), vim.fn.line('.')
    local last = last_view[win] or {}
    local from, left, top = last.lnum, was_closed[win] and last.lnum, { topline = last.topline, topfill = last.topfill }
    local function note() last_view[win], was_closed[win] = vim.fn.winsaveview(), vim.fn.foldclosed('.') ~= -1 end
    note()
    local function opened(l) return l and vim.fn.foldlevel(l) > 0 and vim.fn.foldclosed(l) == -1 end
    if not (opened(lnum) or opened(left)) then return end
    local back = visual_meanwhile()
    if vim.wo.foldmethod == 'diff' then
        -- A pane back on diff folds, as after :diffthis, folds its runs again, then opens the line,
        -- unless that released the pane, as when its buffer is the only one left in the diff.
        local here = opened(lnum)
        on_diff_updated()
        if here and folded() then open({ cursor = lnum, count = 1 }) end
    elseif fresh() then
        -- Fold again what a motion opened in this pane alone, unlike a run opened whole,
        -- by za on its middle line or by zR, which is open in the other panes too,
        -- and open it as za without a count does, as a count on a motion means something else,
        -- also on the line of the last check, which keys typed at once may have left.
        -- The cursor keeps its line after a jump into the fold, or below the fold's first line.
        -- Above the folded part on the last check's line, the window keeps that check's top line.
        for _, l in ipairs({ lnum, left }) do
            local index = opened(l) and run_index(l)
            if index and closed_elsewhere(index, l) then
                vim.cmd(l .. 'foldclose')
                local cursor = (from ~= lnum or lnum ~= vim.fn.foldclosed(l)) and lnum
                open({ at = l, cursor = cursor, count = 1, top = l ~= lnum and top })
                line_up()
                face_cursors()
            end
        end
        note()
    end
    back()
end

-- The last press on a pane, with its pane, the kind of the closed fold at its line, if any,
-- whether the press came from that pane, whether an operator waited on runs that fit,
-- and the panes' views before Neovim's click scrolled them.
-- An extmark of id 1 marks the line and follows it through an operator's edit.
-- on_key() notes the press, and once Neovim has run the click, after_press() acts on it,
-- so that whatever else the click does stays Neovim's,
-- after an operator, in Insert mode or with a map.
local press

-- Put back the fold that a press opened or closed in its pane alone,
-- and open it in every pane as za does, or fold its run back.
-- The cursor stays where Neovim left it, as in the pane the press came from,
-- or keeps to the column the click put it in, after a press that entered the pane,
-- but in Normal mode moves down clear of 'scrolloff', or onto the middle line as zc puts it.
local function after_press()
    local p = press
    press = nil
    if not p or p.win ~= vim.api.nvim_get_current_win() or not folded() then return end
    -- An operator's edit since the press may have moved its line, or deleted it.
    local mark = vim.api.nvim_buf_get_extmark_by_id(0, ns, 1, { details = true })
    if not mark[1] or mark[3].invalid or mark[2] ~= 0 then return end
    p.line = mark[1] + 1
    if (vim.fn.foldclosed(p.line) ~= -1) == (p.kind ~= nil) then return end
    -- In Insert and Replace mode, the sync at the end leaves the other panes' cursors,
    -- so sync here, while the fold is as the click left it.
    if not p.same and vim.fn.mode():match('^[iR]') then sync_bound() end
    -- Put the panes back where they were before the click, with the cursors where it left them.
    local back, views = visual_meanwhile(), save_views(vim.tbl_filter(vim.api.nvim_win_is_valid, vim.tbl_keys(p.views)))
    for win, v in pairs(views) do
        v.topline, v.topfill, v.leftcol = p.views[win].topline, p.views[win].topfill, p.views[win].leftcol
    end
    local function put_back() vim.cmd(p.line .. (p.kind and 'foldclose' or 'foldopen')) end
    -- Neovim syncs no window on :foldclose or :foldopen,
    -- but a click that entered the pane leaves the others to line up with it,
    -- also a window outside the panes that is bound.
    if p.same then
        put_back()
        restore_views(views)
    else
        unbound(views, put_back)
    end
    local want = not p.same and vim.fn.winsaveview().curswant + 1
    on_diff_updated()
    -- In Insert mode, as after c, the runs fold again only once it ends,
    -- so act on them as they were, when they fit at the press.
    if folded() and (fresh() or p.fits) then
        -- Only in Normal mode may the cursor move:
        -- Visual and Select mode keep the selection, and Insert mode where the text goes.
        -- An edit since the press may have moved the run, so open the fold as the kind it was.
        local cursor, may_move = p.same and vim.fn.line('.'), vim.fn.mode() == 'n'
        if p.kind then
            open({ at = p.line, kind = p.kind, cursor = cursor, cursor_may_move = may_move, count = 1 })
        else
            fold_back(p.line, not may_move)
        end
    end
    if want then
        -- The fold change moved the cursor;
        -- keep it at the column the click put it in, also past the end of the line,
        -- where Insert mode puts a click right of the text, and 'virtualedit', where it applies,
        -- keeps the column, also inside a tab or a character shown as <85>,
        -- but not inside a wide character, as Neovim does.
        local lnum, ve = vim.fn.line('.'), vim.o.virtualedit
        local past = want >= vim.fn.virtcol({ lnum, '$' })
        local col = past and vim.fn.col({ lnum, '$' }) or vim.fn.virtcol2col(0, lnum, want)
        local virtual = ve:match('all') or (ve:match('insert') and vim.fn.mode():match('^[iR]'))
        local char = vim.fn.strcharpart(vim.fn.getline(lnum):sub(col), 0, 1)
        virtual = virtual and not (vim.fn.strtrans(char) == char and vim.fn.strdisplaywidth(char) > 1)
        vim.fn.cursor({ lnum, col, virtual and want - vim.fn.virtcol({ lnum, col }, true)[1] or 0, want })
    end
    back()
    -- The click's command has ended, so line up the bound panes as its end would have.
    sync_bound()
end

-- The key that 'langmap' turns into each key, such as я for z,
-- so that fold keys work in that layout too.
local function langmap_sources()
    local sources, from, to, semicolon, escaped = {}, {}, {}, false, false
    -- A part is "from;to", or pairs of a key and what it turns into.
    local function add_part()
        for i = 1, semicolon and math.min(#from, #to) or #from - 1, semicolon and 1 or 2 do
            local target = semicolon and to[i] or from[i + 1]
            sources[target] = sources[target] or from[i]
        end
        from, to, semicolon = {}, {}, false
    end
    for _, c in ipairs(vim.fn.split(vim.o.langmap, '\\zs')) do
        if escaped or not c:match('^[\\,;]$') then
            table.insert(semicolon and to or from, c)
        elseif c == ',' then
            add_part()
        elseif c == ';' then
            semicolon = true
        end
        escaped = not escaped and c == '\\'
    end
    add_part()
    return sources
end

local function map(buf, modes, keys, rhs, desc, expr)
    local sources = langmap_sources()
    mapped[buf] = mapped[buf] or {}
    for _, key in ipairs(keys) do
        -- Neovim matches maps against multibyte keys as typed,
        -- and against single-byte ones as 'langmap' turns them,
        -- so map the multibyte keys as typed too.
        local typed = key:gsub('.', function(c) return sources[c] and #sources[c] > 1 and sources[c] end)
        for _, lhs in ipairs(typed ~= key and { key, typed } or { key }) do
            vim.keymap.set(modes, lhs, rhs(key), { buffer = buf, desc = desc, expr = expr })
            -- Note each mode apart, as vim.keymap.del() stops at the first mode with no map,
            -- such as Normal mode once Diffview has deleted its fold maps there.
            vim.iter(modes):each(function(mode) mapped[buf][mode .. lhs] = { mode, lhs } end)
        end
    end
end

-- In a folded pane, a <Cmd> that moves as key does on diff folds, else key itself.
-- After an operator, a move that finds nothing on runs that fit fails as the builtin key does,
-- through CTRL-\ and a key that it takes no command for, which beeps and cancels the operator,
-- where the <Cmd> could end it only with an error.
local function fold_move(key)
    return function()
        if not folded() then return key end
        if vim.fn.mode(1):match('^no') and fresh() and not move_target(key, vim.v.count1) then return '<C-\\>x' end
        return ("<Cmd>lua require'diffexpand'._move('%s')<CR>"):format(key)
    end
end

-- After an operator, in a folded pane, za, which cancels it with a beep that ends a macro,
-- as the fold keys that don't move do, else key itself.
local function cancel(key) return function() return folded() and 'za' or key end end

local function map_buffer(buf)
    map(buf, { 'n', 'x' }, fold_keys, fold_cmd, 'Act as on diff folds in every diff pane, but show a step on ↓ and ↑')
    local moves = config.step_keys and { ']z', '[z' } or { ']z', '[z', 'zj', 'zk' }
    map(buf, { 'n', 'x', 'o' }, moves, fold_move, 'Move as on diff folds', true)
    if config.step_keys then
        map(buf, { 'n', 'x' }, { 'zj', 'zk' }, fold_cmd, 'Show a step of the fold toward the cursor')
        map(buf, { 'o' }, { 'zj', 'zk' }, cancel, "Cancel the operator, as the fold keys that don't move do", true)
    end
end

-- Delete the maps made in buf.
local function unmap(buf)
    vim.iter(mapped[buf]):each(function(_, m) pcall(vim.keymap.del, m[1], m[2], { buffer = buf }) end)
    mapped[buf] = nil
end

-- Forget a window, and delete its buffer's maps once no pane shows it.
local function forget(win)
    local buf = state[win] and state[win].buf
    state[win], plain[win], own[win], last_view[win], was_closed[win] = nil
    if not mapped[buf] or vim.iter(pairs(state)):any(function(_, s) return s.buf == buf end) then return end
    unmap(buf)
end

-- What diffexpand sets 'foldtext' to, which tells apart the windows that have its folds.
local foldtext = "v:lua.require'diffexpand'.foldtext()"

-- Give a window's buffer back its own folds and 'foldtext', as before diffexpand folded it,
-- or diff folds when it is left alone in diff mode or when 'diffopt' ignores blank lines.
-- A lone pane's diff folds show none once no other buffer is in the diff.
-- A window that has switched to another buffer keeps that buffer's folds and options,
-- unless they are diffexpand's, taken over from the buffer.
-- A pane whose 'foldtext' the user changed keeps it, and loses diffexpand's folds.
-- A pane keeps the folds that the user made after a zE, which leaves no run folded as laid out,
-- unless an edit has moved the folds since.
local function give_back(win, diff_folds)
    local buf, ours = vim.api.nvim_win_get_buf(win), vim.wo[win][0].foldtext == foldtext
    local mine = state[win] and state[win].buf == buf
    local zapped = mine and state[win].lines == vim.api.nvim_buf_line_count(buf) and with_folds(win, function()
        return not vim.iter(state[win].layout):any(function(l)
            return l.starts[1] and vim.fn.foldlevel(l.first) * vim.fn.foldlevel(l.last) > 0
                and vim.fn.foldlevel(l.first - 1) + vim.fn.foldlevel(l.last + 1) == 0
        end)
    end)
    if mine or ours then
        -- The lines shown, which stay shown on diff folds, as Neovim's keep a fold that za opened,
        -- but for a run too short to fold, which shows only as diffexpand leaves it whole.
        local whole = {}
        for i, l in ipairs(mine and state[win].layout or {}) do
            local r = state[win].runs[i]
            if not l.open and not l.starts[1] and l.size > 0 and r and l.first == r.first and l.last == r.last then
                for line = l.first, l.last do whole[line] = true end
            end
        end
        local shown = diff_folds and vim.wo[win].foldmethod == 'manual' and with_folds(win, function()
            local lines, l = {}, 1
            while l <= vim.fn.line('$') do
                if vim.fn.foldclosed(l) == -1 and not whole[l] then table.insert(lines, l) end
                l = math.max(vim.fn.foldclosedend(l), l) + 1
            end
            return lines
        end)
        if vim.wo[win].foldmethod == 'manual' and not zapped then
            -- zE would pull a cursor past the end of its line, as in Insert mode, back onto it.
            local views, back = save_views({ win }), visual_meanwhile()
            vim.api.nvim_win_call(win, function() vim.cmd('normal! zE') end)
            back()
            restore_views(views)
        end
        -- Setting 'foldmethod' computes the folds again, which closes what a motion opened,
        -- so open again each fold over a line that showed, keeping the view.
        if diff_folds and vim.wo[win].foldmethod ~= 'diff' then
            local views = save_views({ win })
            setl(win, 'foldmethod', 'diff')
            with_folds(win, function()
                for _, l in ipairs(shown or {}) do
                    if vim.fn.foldclosed(l) ~= -1 then vim.cmd(l .. 'foldopen') end
                end
            end)
            restore_views(views)
        end
        -- A window that took diffexpand's 'foldtext' over from its buffer
        -- takes the one the buffer had when its pane folded, else the global one.
        if ours then setl(win, 'foldtext', mine and own[win] or own_buf[buf] or vim.go.foldtext) end
    end
end

-- Leave a window as it was before diffexpand folded it, and forget it.
local function release(win, diff_folds)
    give_back(win, diff_folds)
    forget(win)
end

-- Fold the panes' runs afresh from their diff folds, or with stored, from the runs they hold.
-- With enable, folding turns on in every pane.
-- Every pane takes 'foldlevel' level, else 0, as every run folds again.
function refold(wins, opts)
    unbound(save_views(wins), function()
        -- Runs pair up across the panes by index,
        -- which holds only while each pane's lines face the other panes' lines one for one.
        -- When 'diffopt' ignores blank lines, they don't:
        -- a stretch of blank lines can fold in one pane only, even with the counts alike,
        -- so leave the panes on diff folds.
        local blank, diff_runs, sizes = has_diffopt('iblank'), {}, {}
        for _, win in ipairs(blank and {} or wins) do
            -- A 'foldtext' the user set since the last folding is the pane's own now,
            -- and a window that took diffexpand's over from its buffer takes the buffer's own.
            local text, buf = vim.wo[win][0].foldtext, vim.api.nvim_win_get_buf(win)
            own[win] = text ~= foldtext and text or own[win] or own_buf[buf] or vim.go.foldtext
            own_buf[buf] = own[win]
            -- Read the diff folds closed, so that runs() skips each in one step.
            setl(win, 'foldlevel', 0)
            -- Setting 'foldmethod' makes Neovim compute every diff fold again,
            -- so set it only when the pane is on other folds.
            if not opts.stored and vim.wo[win].foldmethod ~= 'diff' then setl(win, 'foldmethod', 'diff') end
            diff_runs[win] = opts.stored and state[win].runs or with_folds(win, runs)
            for i, r in ipairs(diff_runs[win]) do sizes[i] = math.min(sizes[i] or math.huge, r.last - r.first + 1) end
        end
        if blank or vim.iter(wins):any(function(win) return #diff_runs[win] ~= #diff_runs[wins[1]] end) then
            for _, win in ipairs(wins) do
                release(win, blank)
                plain[win] = record(win)
            end
            return
        end
        local closable = closable_size(vim.api.nvim_win_get_tabpage(wins[1]))
        for _, win in ipairs(wins) do
            setl(win, 'foldmethod', 'manual')
            local layout = {}
            for i, r in ipairs(diff_runs[win]) do layout[i] = { first = r.first, last = r.last, size = sizes[i] } end
            state[win], plain[win] = vim.tbl_extend('force', record(win), { runs = diff_runs[win], layout = layout })
            vim.api.nvim_win_call(win, function() fold_as_laid_out(closable) end)
            if opts.enable then setl(win, 'foldenable', true) end
            if opts.level then setl(win, 'foldlevel', opts.level) end
            setl(win, 'foldtext', foldtext)
            map_buffer(state[win].buf)
        end
    end)
end

-- Fold the runs of a diff that is new or whose text, options or buffers changed,
-- take in a window split from a pane, release the panes that left the diff or are left alone in it,
-- but for a pane showing a file outside the diff, which keeps its runs,
-- and leave alone the panes another plugin folds by hand.
function on_diff_updated()
    for win in pairs(vim.tbl_extend('force', state, plain)) do
        if not vim.api.nvim_win_is_valid(win) then forget(win) end
    end
    for _, tab in ipairs(vim.api.nvim_list_tabpages()) do
        local by_buf, wins, aways = {}, {}, {}
        for _, win in ipairs(vim.api.nvim_tabpage_list_wins(tab)) do
            local s = state[win]
            if away(win) then
                -- A pane away keeps its runs for its buffer's return, as Neovim keeps its folds,
                -- but the file it shows takes back what it took over from diffexpand,
                -- as from a pane that showed it last.
                if vim.wo[win][0].foldtext == foldtext then give_back(win) end
                table.insert(aways, win)
            -- A pane that left the diff, or that the user set to other folds, as Neovim keeps them.
            elseif s and (not vim.wo[win].diff or not ({ manual = true, diff = true })[vim.wo[win].foldmethod]) then
                release(win)
            elseif s and s.buf ~= vim.api.nvim_win_get_buf(win) then
                -- Another buffer in the window, as Diffview puts there, starts over.
                forget(win)
            elseif s then
                by_buf[s.buf] = win
            end
        end
        -- In Insert mode, Neovim computes the folds only once it ends, so fold only then.
        for _, win in ipairs(vim.fn.mode():match('^[iR]') and {} or diff_wins(tab)) do
            local diff_folds = vim.wo[win].foldmethod == 'diff'
            -- A window split from a pane has its folds but not its state.
            local from = not state[win] and vim.wo[win].foldmethod == 'manual' and by_buf[vim.api.nvim_win_get_buf(win)]
            if from then state[win], own[win] = state[from], own[from] end
            -- A window that took diffexpand's folds and options over another way,
            -- such as from its buffer on :b, folds afresh with the panes.
            if state[win] or diff_folds or vim.wo[win][0].foldtext == foldtext then table.insert(wins, win) end
        end
        if #diff_bufs(tab) < 2 then
            for _, win in ipairs(wins) do release(win, true) end
        elseif not vim.iter(wins):all(still) then
            -- Bring the diff up to date first,
            -- with :diffupdate after an edit that the internal diff takes in at the next redraw,
            -- in the tab page's current window,
            -- as the DiffUpdated callback reads other windows' options,
            -- which makes the window it runs in the tab page's current one.
            -- Report every failure, as Neovim reports each, after leaving the window,
            -- as nvim_win_call() raises a report made inside it as an error.
            local edited = internal()
                and vim.iter(diff_bufs(tab)):any(function(b) return diffed_tick[tab][b] ~= vim.b[b].changedtick end)
            local out = vim.api.nvim_win_call(vim.api.nvim_tabpage_get_win(tab), function()
                local out = vim.fn.execute(edited and 'silent! diffupdate' or 'silent! call diff_filler(1)')
                if edited then note_diff() end
                return out
            end)
            for e in out:gmatch('E%d+:[^\n]*') do fail(e) end
            -- A selection, or an operator waiting for its motion,
            -- takes in a closed fold over an end whole,
            -- so open, as a motion does, what folds over an end that a run held open.
            local function held_open(l) return vim.fn.foldclosed(l) == -1 and folded() and run_index(l) end
            local ends = vim.tbl_filter(held_open, selecting() and { vim.fn.line('v'), vim.fn.line('.') }
                or vim.fn.mode(1):match('^no') and { vim.fn.line('.') } or {})
            -- Neovim worked out the filler above a pane's top line while an old fold held it,
            -- so give such a pane the filler its top line has, as Neovim's diff update does,
            -- reading the top line shown, where line('w0') would apply 'scrolloff' as if current.
            local function top_held() return vim.fn.foldclosed(vim.fn.winsaveview().topline) ~= -1 end
            local held = vim.tbl_filter(function(win) return vim.api.nvim_win_call(win, top_held) end, wins)
            -- Line the panes up from this one after an edit, as Neovim does,
            -- and where the refold moves rows: above a top line that an old fold held,
            -- or in a pane folding afresh from diff folds,
            -- and where this one scrolled since the last check,
            -- which Neovim syncs only at the next command.
            local function changed(win) return state[win] and state[win].tick ~= vim.b[state[win].buf].changedtick end
            local edit = vim.iter(wins):any(changed)
            local last, now = last_view[vim.api.nvim_get_current_win()], vim.fn.winsaveview()
            local moved = last and (last.topline ~= now.topline or last.topfill ~= now.topfill)
            local realign = tab == vim.api.nvim_get_current_tabpage() and (edit or moved or #held > 0
                or vim.iter(wins):any(function(win) return not state[win] or vim.wo[win].foldmethod == 'diff' end))
            -- Neovim syncs the cursors once after an edit, and again only once this one moves,
            -- but the refold's :normal! in each pane would sync the others from it again,
            -- with the new diff, so 'cursorbind' is off meanwhile.
            local views, back, bound = save_views(wins), visual_meanwhile(), {}
            for _, win in ipairs(edit and wins or {}) do bound[win] = vim.wo[win].cursorbind end
            vim.iter(pairs(bound)):each(function(win) setl(win, 'cursorbind', false) end)
            -- The runs folded afresh no longer fit a pane away, so its buffer's return folds again.
            for _, win in ipairs(aways) do state[win].tick = -1 end
            refold(wins, {})
            vim.iter(pairs(bound)):each(function(win, on) setl(win, 'cursorbind', on) end)
            for _, win in ipairs(held) do
                vim.api.nvim_win_call(win, function()
                    local fill = vim.fn.diff_filler(vim.fn.winsaveview().topline)
                    if fill > vim.fn.winsaveview().topfill then vim.fn.winrestview({ topfill = fill }) end
                end)
            end
            if realign and folded() and vim.wo.scrollbind then
                -- Neovim's update adds no filler above another pane's top line that stays.
                local current, tops = vim.api.nvim_get_current_win(), save_views(wins)
                line_up()
                for win, v in pairs(tops) do
                    local now = win ~= current and vim.api.nvim_win_call(win, vim.fn.winsaveview)
                    if now and now.topline == v.topline and now.topfill > v.topfill then
                        restore_views({ [win] = { topfill = v.topfill } })
                    end
                end
            end
            -- The views stay, as in Neovim, whose update opens no fold.
            for _, l in ipairs(vim.tbl_filter(function(l) return vim.fn.foldclosed(l) ~= -1 end, ends)) do
                if folded() then
                    open({ at = l, cursor = vim.fn.line('.'), count = 1 })
                else
                    -- In a pane the update left on diff folds, open the diff fold from its line,
                    -- as Neovim opens the other panes' fold facing the cursor's line.
                    vim.fn.cursor(l, 1)
                    vim.cmd('foldopen')
                end
                restore_views(views)
            end
            back()
        end
    end
end

local left_press = vim.keycode('<LeftMouse>')
-- The keys that end or go on with a press, the later presses of a double-click among them.
local continues =
    vim.tbl_map(vim.keycode, { '<LeftRelease>', '<LeftDrag>', '<2-LeftMouse>', '<3-LeftMouse>', '<4-LeftMouse>' })

local function on_key(key)
    -- Keys queued behind a click, as from a macro or a map, act once the click has.
    if not vim.list_contains(continues, key) then pcall(after_press) end
    local pos = key == left_press and vim.fn.getmousepos()
    -- A press on no line, as on a status line or a separator, opens or closes no fold.
    if not (pos and folded(pos.winid) and pos.line > 0) then return end
    local mark = { id = 1, invalidate = true, right_gravity = false }
    vim.api.nvim_buf_set_extmark(vim.api.nvim_win_get_buf(pos.winid), ns, pos.line - 1, 0, mark)
    press = { win = pos.winid, kind = vim.api.nvim_win_call(pos.winid, function() return kind(pos.line) end),
        same = pos.winid == vim.api.nvim_get_current_win(), fits = vim.fn.mode(1):match('^no') and fresh(),
        views = save_views(panes()) }
end

function M.setup(opts)
    config = vim.tbl_deep_extend('force', config, opts or {})
    local group = vim.api.nvim_create_augroup('diffexpand', { clear = true })
    local function au(events, callback, pattern)
        vim.api.nvim_create_autocmd(events, { group = group, callback = callback, pattern = pattern })
    end
    vim.on_key(on_key, ns)
    -- Update once for all the events of a command,
    -- and once Diffview, which sets up a pane after the diff updates, has had its event.
    -- The update's own option sets fire some of them, for one more update that finds nothing due.
    local due = false
    local function later()
        if due then return end
        due = true
        vim.schedule(function()
            due = false
            on_diff_updated()
        end)
    end
    au('DiffUpdated', note_diff)
    au({ 'DiffUpdated', 'InsertLeave', 'WinNew', 'WinClosed' }, later)
    -- :diffthis in a pane already in the diff fires none of the events above,
    -- only OptionSet for 'diff', and :setlocal foldmethod=diff only OptionSet for 'foldmethod'.
    -- A 'foldlevel' of 0 that the user sets in a pane folds every run again, as zM does,
    -- and a new 'foldminlines' lays the runs out anew, as the next fold change would.
    au('OptionSet', function(args)
        if args.match == 'foldminlines' and folded() and fresh() then relayout_runs({}) end
        if args.match ~= 'foldlevel' then return later() end
        if setting or not folded() then return end
        if vim.wo.foldlevel ~= 0 or not fresh() then return share_level(vim.wo.foldlevel) end
        local back = visual_meanwhile()
        refold(panes(), { stored = true })
        back()
    end, { 'diffopt', 'diffanchors', 'diff', 'foldmethod', 'foldlevel', 'foldminlines' })
    -- Neovim gives a window the folds and window options its buffer last had,
    -- which may be a pane's, as on :b back to a pane's buffer, or after Diffview,
    -- so fold such a window with the panes, or outside a diff, give it its own options back.
    au('BufWinEnter', function()
        local s = state[vim.api.nvim_get_current_win()]
        if vim.wo[0][0].foldtext ~= foldtext then return end
        -- A pane waits for the update, as Diffview shows a file before it turns 'diff' on,
        -- and a pane's buffer shown again folds afresh only if its diff changed meanwhile.
        if s or vim.wo.diff then return later() end
        release(vim.api.nvim_get_current_win())
    end)
    -- Note whether Neovim takes a buffer out of its diff as it is hidden.
    au('BufHidden', function(args) hidden_off[args.buf] = has_diffopt('hiddenoff') or nil end)
    -- A new 'langmap' changes the keys typed for the fold keys, so map the panes' buffers again.
    au('OptionSet', function()
        for _, buf in ipairs(vim.tbl_keys(mapped)) do
            unmap(buf)
            if vim.api.nvim_buf_is_valid(buf) then map_buffer(buf) end
        end
    end, 'langmap')
    -- Diffview deletes its fold maps on leaving a view,
    -- and ours with them on a buffer diffed elsewhere too, so map them again.
    au('User', vim.schedule_wrap(function()
        for win, s in pairs(state) do
            if vim.api.nvim_win_is_valid(win) and vim.api.nvim_buf_is_valid(s.buf) then map_buffer(s.buf) end
        end
    end), { 'DiffviewViewLeave', 'DiffviewViewClosed' })
    -- On entering a file history's tab page again,
    -- Diffview puts its panes back on diff folds inside its own TabEnter callback,
    -- where no OptionSet fires, and diffs nothing, so update then.
    au('User', function()
        local view = require('diffview.lib').get_current_view()
        if view and view.class.__name == 'FileHistoryView' then later() end
    end, 'DiffviewViewEnter')
    -- A write adds one to b:changedtick but changes no text,
    -- so carry the records and the noted ticks over it, unless a formatter changed the text too.
    au('BufWritePost', function(args)
        local tick = vim.b[args.buf].changedtick
        for _, r in pairs(vim.tbl_extend('force', state, plain)) do
            if r.buf == args.buf and r.tick == tick - 1 then r.tick = tick end
        end
        for _, ticks in pairs(diffed_tick) do if ticks[args.buf] == tick - 1 then ticks[args.buf] = tick end end
    end)
    au({ 'CursorMoved', 'SafeState' }, function()
        after_press()
        open_moved_into()
    end)
    -- Keys typed at once may leave a pane before the check after a motion that opened a fold there,
    -- and a split typed with them comes before its window takes the pane's state.
    au('WinLeave', function()
        local cur = vim.api.nvim_get_current_win()
        for _, win in ipairs(state[cur] and diff_wins() or {}) do
            local buf = vim.wo[win].foldmethod == 'manual' and not state[win] and vim.api.nvim_win_get_buf(win)
            if buf == state[cur].buf then state[win], own[win] = state[cur], own[cur] end
        end
        open_moved_into()
    end)
end

return M
