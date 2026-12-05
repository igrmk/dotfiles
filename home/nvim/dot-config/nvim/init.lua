vim.g.mapleader = ' '

require('vim._core.ui2').enable()

-- Bootstrap lazy.nvim (plugin manager).
local lazypath = vim.fn.stdpath('data') .. '/lazy/lazy.nvim'
if not vim.uv.fs_stat(lazypath) then
    vim.fn.system({ 'git', 'clone', '--filter=blob:none', '--branch=stable',
        'https://github.com/folke/lazy.nvim.git', lazypath })
end
vim.opt.rtp:prepend(lazypath)

-- Scope pickers to the repo above the cwd,
-- so a subdirectory launch still searches the whole project.
-- Anchoring on the current file would root them at Homebrew after a jump into the Go stdlib.
local function project_picker(name)
    return function()
        local root = vim.fs.root(vim.uv.cwd(), '.git') or vim.uv.cwd()
        require('telescope.builtin')[name]({ cwd = root })
    end
end

local function picker(name)
    return function() require('telescope.builtin')[name]() end
end

local function diffview_action(name)
    return function() require('diffview.actions')[name]() end
end

-- Walk the file panel with a preview: open the diff for the entry, but stay in the panel.
-- Each load runs a git job, and a keypress arriving mid-load tears the half-built buffer down,
-- which Diffview reports as a failed diff buffer.
-- So the load waits for the cursor to settle.
local preview_generation = 0
local function diffview_preview(move)
    return function()
        require('diffview.actions')[move]()
        preview_generation = preview_generation + 1
        local generation = preview_generation
        vim.defer_fn(function()
            if generation ~= preview_generation then return end
            local view = require('diffview.lib').get_current_view()
            -- Focus left the panel, so <cr> or <leader>e has already opened what it wanted.
            if not view or vim.api.nvim_get_current_win() ~= view.panel.winid then return end
            local item = view.panel:get_item_at_cursor()
            -- A directory in the tree, or a commit in a multi-file log, folds instead of opening,
            -- and folding on every j would make the panel unusable.
            local folds = item ~= nil
                and (type(item.collapsed) == 'boolean' or (item.files ~= nil and not view.panel.single_file))
            if item and not folds then
                require('diffview.actions').select_entry()
            end
        end, 80)
    end
end

-- Output lines of a git command, empty when it fails.
local function git(args)
    local res = vim.system(vim.list_extend({ 'git' }, args), { text = true }):wait()
    if res.code ~= 0 then return {} end
    return vim.split(vim.trim(res.stdout), '\n', { trimempty = true })
end

-- Diff from base to HEAD, or with_local to the working tree,
-- so that a fix for the branch counts before it is committed.
-- With nothing to diff, say so with the nothing message.
local function diffview_from(base, head, with_local, nothing)
    if base ~= head or with_local and vim.system({ 'git', 'diff', '--quiet', 'HEAD' }):wait().code ~= 0 then
        -- A single rev diffs the working tree, a range only commits.
        vim.cmd('DiffviewOpen ' .. base .. (with_local and '' or '..HEAD'))
    else
        vim.notify(nothing, vim.log.levels.INFO)
    end
end

-- Review the current branch on its own: everything it has added since it forked,
-- and with_local the uncommitted work too.
-- The fork point is discovered rather than named, because the parent is not always the trunk,
-- and the trunk is not always called main.
local function diffview_branch(with_local)
    local head = git({ 'rev-parse', 'HEAD' })[1]
    if not head then
        vim.notify('Not in a git repository', vim.log.levels.WARN)
        return
    end

    -- Empty on a detached HEAD, where nothing needs excluding by name.
    local branch = git({ 'symbolic-ref', '--short', '-q', 'HEAD' })[1] or ''

    -- A ref containing HEAD is this branch or is stacked on it, so it marks no fork point.
    local candidates = {}
    for _, ref in ipairs(git({ 'for-each-ref', '--no-contains', 'HEAD',
        '--format=%(refname)', 'refs/heads', 'refs/remotes' })) do
        -- This branch pushed to a remote trails HEAD without being what it forked from.
        if ref ~= 'refs/heads/' .. branch and ref:match('^refs/remotes/[^/]+/(.*)$') ~= branch then
            table.insert(candidates, ref)
        end
    end

    -- An old merged branch left behind looks exactly like a parent branch,
    -- so on the trunk skip the search: it forked from nothing.
    local on_trunk = false
    for _, head_ref in ipairs(git({ 'for-each-ref', '--format=%(symref:short)', 'refs/remotes/*/HEAD' })) do
        on_trunk = on_trunk or head_ref:match('^[^/]+/(.*)$') == branch
    end

    local base
    if not on_trunk and #candidates > 0 then
        local forks = {}
        for _, line in ipairs(git(vim.list_extend({ 'rev-list', '--boundary', 'HEAD', '--not' }, candidates))) do
            local sha = line:match('^%-(%x+)$')
            if sha then table.insert(forks, sha) end
        end
        -- Merging the parent back in leaves several fork points; the one nearest HEAD is the branch.
        for _, a in ipairs(forks) do
            local nearest = true
            for _, b in ipairs(forks) do
                if a ~= b and vim.system({ 'git', 'merge-base', '--is-ancestor', a, b }):wait().code == 0 then
                    nearest = false
                    break
                end
            end
            if nearest then
                base = a
                break
            end
        end
    end
    -- On the trunk nothing was forked from, so fall back to what the upstream has not seen.
    base = base or git({ 'merge-base', 'HEAD', '@{upstream}' })[1]

    if not base then
        vim.notify('No fork point found', vim.log.levels.WARN)
    else
        diffview_from(base, head, with_local,
            on_trunk and 'Nothing unpushed on ' .. branch or 'This branch adds no commits')
    end
end

-- Review everything the branch adds over the trunk, stacked parents included,
-- which is what a merge request ends up showing, and with_local the uncommitted work too.
local function diffview_default(with_local)
    local head = git({ 'rev-parse', 'HEAD' })[1]
    if not head then
        vim.notify('Not in a git repository', vim.log.levels.WARN)
        return
    end

    -- The remote's HEAD names the trunk; with no remote to ask, guessing the name would only mislead.
    local trunk = git({ 'for-each-ref', '--format=%(symref:short)', 'refs/remotes/*/HEAD' })[1]

    local base = trunk and git({ 'merge-base', 'HEAD', trunk })[1]
    if not base then
        vim.notify('No default branch found', vim.log.levels.WARN)
    else
        diffview_from(base, head, with_local, 'Nothing since ' .. trunk)
    end
end

require('lazy').setup({
    {
        'igrmk/kull-vim',
        lazy = false,
        priority = 1000,
        config = function()
            pcall(vim.cmd.colorscheme, vim.env.BRIGHT == 'high' and 'hull' or 'kull')
        end,
    },
    {
        'nvim-treesitter/nvim-treesitter',
        branch = 'main',
        build = ':TSUpdate',
        lazy = false,
        config = function()
            -- Parsers for c, lua, markdown ship with Neovim; install the rest.
            require('nvim-treesitter').install({ 'cpp', 'c_sharp', 'go', 'python', 'bash', 'json', 'yaml', 'toml' })
            vim.api.nvim_create_autocmd('FileType', {
                pattern = { 'c', 'cpp', 'cs', 'go', 'python', 'lua', 'sh', 'bash', 'json', 'yaml', 'toml', 'markdown' },
                callback = function(args)
                    -- pcall: the parser may still be compiling on first launch.
                    pcall(vim.treesitter.start, args.buf)
                end,
            })
        end,
    },
    {
        'folke/flash.nvim',
        -- Leave f/t/F/T and / search untouched; s jump only.
        opts = { modes = { char = { enabled = false }, search = { enabled = false } } },
        keys = {
            { 's', mode = { 'n', 'x', 'o' }, function() require('flash').jump() end, desc = 'Flash jump' },
        },
    },
    {
        'stevearc/oil.nvim',
        -- Not lazy loaded: oil replaces netrw, so it has to be up before the first directory buffer.
        lazy = false,
        opts = {
            keymaps = {
                q = { 'actions.close', mode = 'n' },
            },
        },
        keys = {
            { '-', '<cmd>Oil<cr>', desc = 'Open parent directory' },
        },
    },
    {
        'nvim-telescope/telescope.nvim',
        dependencies = {
            'nvim-lua/plenary.nvim',
            -- Native fzf sorter, a C extension, so it builds on install.
            { 'nvim-telescope/telescope-fzf-native.nvim', build = 'make' },
        },
        cmd = 'Telescope',
        keys = {
            { '<leader>o', project_picker('find_files'), desc = 'Find files' },
            { '<leader>p', project_picker('oldfiles'), desc = 'Recent files' },
            { '<leader>b', picker('buffers'), desc = 'Buffers' },
            { '<leader>/', project_picker('live_grep'), desc = 'Live grep' },
            { '<leader><tab>', picker('keymaps'), desc = 'Keymaps' },
        },
        opts = {
            defaults = {
                mappings = {
                    -- fzf's selection keys. In the prompt, j/k type text.
                    i = {
                        ['<C-j>'] = 'move_selection_next',
                        ['<C-k>'] = 'move_selection_previous',
                    },
                },
            },
        },
        config = function(_, opts)
            require('telescope').setup(opts)
            require('telescope').load_extension('fzf')
        end,
    },
    {
        'sindrets/diffview.nvim',
        dependencies = { 'nvim-lua/plenary.nvim' },
        cmd = { 'DiffviewOpen', 'DiffviewFileHistory' },
        keys = {
            -- Each <leader>gs key adds uncommitted changes to the diff of its <leader>g sibling.
            -- HEAD^! is the commit alone, unlike HEAD~1..HEAD it also works on a merge.
            { '<leader>gh', '<cmd>DiffviewOpen HEAD^!<cr>', desc = 'Diff latest commit' },
            -- With --imply-local, the working tree takes HEAD's place.
            { '<leader>gsh', '<cmd>DiffviewOpen HEAD^! --imply-local<cr>',
                desc = 'Diff latest commit and uncommitted changes' },
            { '<leader>gss', '<cmd>DiffviewOpen<cr>', desc = 'Diff uncommitted changes' },
            { '<leader>gb', function() diffview_branch(false) end, desc = 'Diff current branch since it forked' },
            { '<leader>gsb', function() diffview_branch(true) end,
                desc = 'Diff current branch since it forked and uncommitted changes' },
            { '<leader>gd', function() diffview_default(false) end,
                desc = 'Diff current branch since the default branch' },
            { '<leader>gsd', function() diffview_default(true) end,
                desc = 'Diff current branch since the default branch and uncommitted changes' },
            { '<leader>gl', '<cmd>DiffviewFileHistory<cr>', desc = 'Browse commit history' },
            { '<leader>gf', '<cmd>DiffviewFileHistory %<cr>', desc = 'Browse history of current file' },
        },
        -- The commit log float, opened with L, is the only panel with no close mapping of its own.
        init = function()
            vim.api.nvim_create_autocmd('BufWinEnter', {
                pattern = 'diffview://*/commit_log',
                callback = function(ev)
                    local o = { buffer = ev.buf, desc = 'Close the commit log' }
                    vim.keymap.set('n', 'q', '<cmd>close<cr>', o)
                end,
            })
        end,
        opts = {
            use_icons = false,
            -- Without this the left pane paints removals green.
            enhanced_diff_hl = true,
            file_panel = { win_config = { position = 'bottom', height = 16 } },
            -- Merged over the defaults by lhs, so the rest of the panel keymaps stay.
            keymaps = {
                file_panel = {
                    { 'n', 'j', diffview_preview('next_entry'), { desc = 'Preview the next file entry' } },
                    { 'n', 'k', diffview_preview('prev_entry'), { desc = 'Preview the previous file entry' } },
                    { 'n', '<cr>', diffview_action('focus_entry'), { desc = 'Focus the diff for the entry' } },
                },
                file_history_panel = {
                    { 'n', 'j', diffview_preview('next_entry'), { desc = 'Preview the next entry' } },
                    { 'n', 'k', diffview_preview('prev_entry'), { desc = 'Preview the previous entry' } },
                    { 'n', '<cr>', diffview_action('focus_entry'), { desc = 'Focus the diff for the entry' } },
                },
            },
            hooks = {
                -- Vim uses one inline-diff colour for both panes; make it red left, green right.
                diff_buf_win_enter = function(_, winid, ctx)
                    local from, to = 'DiffText', 'DiffTextAdd'
                    if ctx.symbol == 'a' then from, to = 'DiffTextAdd', 'DiffText' end
                    local winhl = vim.tbl_filter(
                        function(pair) return not vim.startswith(pair, from .. ':') end,
                        vim.split(vim.wo[winid].winhighlight, ',', { trimempty = true })
                    )
                    table.insert(winhl, from .. ':' .. to)
                    vim.wo[winid].winhighlight = table.concat(winhl, ',')
                end,
            },
        },
        config = function(_, opts)
            require('diffview').setup(opts)
            require('diffview_history_table').setup()
        end,
    },
    {
        -- Servers on lspconfig defaults, apart from basedpyright. clangd stays hand-rolled below:
        -- its query-driver and compile-commands flags aren't the default.
        'neovim/nvim-lspconfig',
        ft = { 'cs', 'go', 'python' },
        config = function()
            vim.lsp.config('gopls', {
                settings = { gopls = { symbolScope = 'workspace' } },
            })
            -- Type checking off by default; projects opt in via [tool.basedpyright],
            -- which makes basedpyright drop every setting below.
            vim.lsp.config('basedpyright', {
                -- Drop the default .git fallback.
                -- Go-to-definition opens stubs under Homebrew's Cellar,
                -- whose nearest .git is /opt/homebrew: that would root the whole tree.
                -- Python projects have a real marker; stubs get single-file mode.
                root_markers = {
                    'pyrightconfig.json',
                    'pyproject.toml',
                    'setup.py',
                    'setup.cfg',
                    'requirements.txt',
                    'Pipfile',
                },
                settings = {
                    basedpyright = {
                        analysis = {
                            typeCheckingMode = 'off',
                            -- Setting exclude replaces pyright's defaults, so repeat them.
                            -- Indexing ignores openFilesOnly, so build/ would double symbol hits.
                            exclude = {
                                '**/node_modules',
                                '**/__pycache__',
                                '**/.*',
                                '**/build',
                                '**/dist',
                            },
                        },
                    },
                },
            })
            vim.lsp.enable({ 'roslyn_ls', 'gopls', 'ruff', 'basedpyright' })
        end,
    },
})

local opt = vim.opt
opt.path:append('**')
opt.fileencodings = { 'utf-8', 'cp1251', 'koi8-r', 'cp866', 'ucs-bom' }
opt.scrolloff = 6
opt.wildmode = 'list:longest'
opt.autoindent = true
opt.shiftwidth = 4
opt.tabstop = 4
opt.expandtab = true
opt.wrap = false
opt.mouse = 'a'
opt.list = true
opt.listchars = { tab = '» ', trail = '·', nbsp = '⎵' }
-- Fold column markers; +/- read as arithmetic. Only diff mode folds, so these show up there.
opt.fillchars:append({ foldopen = '▼', foldclose = '▶', foldsep = '│' })
opt.clipboard = 'unnamed,unnamedplus'
-- Over SSH, nvim falls back to OSC 52 only when 'clipboard' is empty, so pick it explicitly.
if vim.env.SSH_TTY and not vim.env.DISPLAY and not vim.env.WAYLAND_DISPLAY then
    vim.g.clipboard = 'osc52'
end
opt.swapfile = false
-- Drives the CursorHold diagnostic float; the 4s default feels broken.
opt.updatetime = 200
opt.fixendofline = false
opt.foldenable = false
opt.langmap = 'ФИСВУАПРШОЛДЬТЩЗЙКЫЕГМЦЧНЯ;ABCDEFGHIJKLMNOPQRSTUVWXYZ,фисвуапршолдьтщзйкыегмцчня;abcdefghijklmnopqrstuvwxyz'

-- Shorten a path like _short_pwd in zsh, only until it fits width
local function shorten_path(path, width)
    local slash = #path > 1 and vim.endswith(path, '/') and '/' or ''
    local dirs = vim.split(path:sub(1, #path - #slash), '/', { plain = true })
    local head = (dirs[1] == '' or dirs[1] == '~') and table.remove(dirs, 1) or nil
    local last = table.remove(dirs)
    local dropped = false
    local function join(from)
        local parts = { head }
        if dropped then
            table.insert(parts, '…')
        end
        vim.list_extend(parts, dirs, from)
        table.insert(parts, last)
        return table.concat(parts, '/') .. slash
    end
    local result = join(1)
    for i = 1, #dirs do
        if vim.fn.strdisplaywidth(result) <= width then
            break
        end
        local short = vim.fn.matchstr(dirs[i], [[^\.\=.]])
        if vim.fn.strdisplaywidth(dirs[i]) > vim.fn.strdisplaywidth(short) + 1 then
            dirs[i] = short .. '…'
            result = join(i)
            if vim.fn.strdisplaywidth(result) <= width then
                break
            end
        end
        dropped = true
        result = join(i + 1)
    end
    return result
end

function _G.title_with_shortened_path()
    local name = vim.api.nvim_buf_get_name(0)
    if name == '' then
        return 'vi'
    end
    local diff = name:match('^diffview://(.*)')
    local oil = name:match('^oil://(.*)')
    local path = vim.fn.fnamemodify(diff or oil or name, ':~:.')
    if path == '' and oil then
        path = vim.fn.fnamemodify(oil, ':~')
    end
    local prefix = diff and 'vi ∆' or 'vi '
    -- Fit the 40 cells tmux and kitty show of a title
    return path == '' and 'vi' or prefix .. shorten_path(path, 40 - vim.fn.strdisplaywidth(prefix))
end
opt.title = true
opt.titlestring = '%{v:lua.title_with_shortened_path()}'

vim.api.nvim_create_user_command('Sudow', 'w !sudo tee % >/dev/null', {})
vim.api.nvim_create_user_command('Clean', [[%s/\s\+$//e]], {})

-- Read review files of code review findings as Markdown
vim.filetype.add({ extension = { review = 'markdown' } })

require('wink').setup()
require('md_tags').setup()
require('review_status').setup()

-- Dismissing is a keypress, which re-arms CursorHold, so the float would pop back.
local diag_float_muted = false
local diag_float_line = 0
local diag_float_win = nil

-- Close only the float we opened.
-- Sweeping every float would take Telescope's picker windows with it.
local function close_diag_float()
    if diag_float_win and vim.api.nvim_win_is_valid(diag_float_win) then
        -- pcall: force=false throws on a modified float.
        pcall(vim.api.nvim_win_close, diag_float_win, false)
    end
    diag_float_win = nil
end

local map = vim.keymap.set

-- The package.loaded guard keeps this from pulling in the lazy-loaded plugin.
local function in_diffview()
    return package.loaded['diffview'] and require('diffview.lib').get_current_view() ~= nil
end

-- Location list windows report a quickfix buftype too, so this covers both.
local function list_win_open()
    for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
        if vim.bo[vim.api.nvim_win_get_buf(win)].buftype == 'quickfix' then return true end
    end
    return false
end

map('', ',,', '<cmd>nohlsearch<cr>', { desc = 'Clear search highlight' })
map('n', '<leader>r', [[:%s/\<<C-r><C-w>\>//g<Left><Left>]], { desc = 'Substitute word under cursor' })
map('n', 'q', function()
    if in_diffview() then
        vim.cmd('DiffviewClose')
        return
    end
    local float_open = diag_float_win and vim.api.nvim_win_is_valid(diag_float_win)
    if not float_open and not list_win_open() then
        vim.cmd('confirm quit')
        return
    end
    diag_float_muted = true
    close_diag_float()
    vim.cmd('lclose | cclose')
end, { desc = 'Close diffview, diagnostic float, quickfix and location lists, or the window asking to save changes' })
map('n', '<leader>q', 'q', { desc = 'Record or stop a macro' })
map('x', 'x', '"_d', { desc = 'Delete without yanking' })
map('x', 'p', 'P', { desc = 'Paste without yanking the replaced text' })
map('n', 'ZE', '<cmd>cquit<cr>', { desc = 'Quit with a non-zero exit code' })
map('n', 'L', '<cmd>restart<cr>', { desc = 'Restart to reload the config' })
map('i', 'j', function() return vim.fn.pumvisible() == 1 and '<C-n>' or 'j' end, { expr = true, desc = 'Next completion item while the popup is open' })
map('i', 'k', function() return vim.fn.pumvisible() == 1 and '<C-p>' or 'k' end, { expr = true, desc = 'Previous completion item while the popup is open' })
map({ 'n', 'x' }, 'gf', 'gF', { desc = 'Go to file, at the line number after it if any' })
map('n', 'gw', [["_yiw:s/\(\%#\w\+\)\(\_W\+\)\(\w\+\)/\3\2\1/<cr><C-o>:noh<cr>]], { silent = true, desc = 'Swap word under cursor with the next one' })
map('n', '<C-h>', '<C-w>h', { desc = 'Go to the window on the left' })
map('n', '<C-j>', '<C-w>j', { desc = 'Go to the window below' })
map('n', '<C-k>', '<C-w>k', { desc = 'Go to the window above' })
map('n', '<C-l>', '<C-w>l', { desc = 'Go to the window on the right' })

require('diffexpand').setup()

-- One pair for anything list-like: diffview entries, else this window's location list, else quickfix.
local function list_jump(step, wrap, diffview_action)
    return function()
        if in_diffview() then
            require('diffview.actions')[diffview_action]()
            return
        end
        local prefix = vim.fn.getloclist(0, { size = 0 }).size > 0 and 'l' or 'c'
        -- Stepping past either end errors, so wrap around instead.
        if not pcall(vim.cmd, prefix .. step) then pcall(vim.cmd, prefix .. wrap) end
    end
end

map('n', ']l', list_jump('next', 'first', 'select_next_entry'), { desc = 'Next diffview, location, or quickfix entry' })
map('n', '[l', list_jump('previous', 'last', 'select_prev_entry'), { desc = 'Previous diffview, location, or quickfix entry' })

-- Quickfix and location lists are picked from, so mark the row the cursor is on.
vim.api.nvim_create_autocmd('FileType', {
    pattern = 'qf',
    callback = function() vim.wo.cursorline = true end,
})

-- Restore cursor to last position when reopening a file.
vim.api.nvim_create_autocmd('BufReadPost', {
    callback = function()
        local line = vim.fn.line
        if line([['"]]) > 1 and line([['"]]) <= line('$') then
            vim.cmd([[normal! g'"]])
        end
    end,
})

-- Poll for changes on disk to reload files without waiting for focus.
vim.uv.new_timer():start(500, 500, vim.schedule_wrap(function()
    if vim.fn.getcmdwintype() == '' then vim.cmd('silent! checktime') end
end))

-- Distro clangd packages are versioned and the unversioned symlink lags behind; prefer the newest.
-- Homebrew ships the unversioned name only, hence the fallback.
local function clangd_bin()
    for v = 25, 19, -1 do
        local bin = 'clangd-' .. v
        if vim.fn.executable(bin) == 1 then return bin end
    end
    return 'clangd'
end

-- Markers that only ever sit at a project root, unlike CMakeLists.txt.
local function cpp_root(path)
    local marker = vim.fs.find(
        { 'compile_commands.json', '.clangd', 'conanfile.py', 'conanfile.txt', '.git' },
        { upward = true, path = path }
    )[1]
    if marker then return vim.fs.dirname(marker) end
    -- Plain CMake project: subdirectories have CMakeLists.txt too, so climb to the topmost one.
    local found = vim.fs.find('CMakeLists.txt', { upward = true, path = path })[1]
    if not found then return nil end
    local dir = vim.fs.dirname(found)
    while true do
        local parent = vim.fs.dirname(dir)
        if parent == dir or not vim.uv.fs_stat(parent .. '/CMakeLists.txt') then return dir end
        dir = parent
    end
end

-- The compiler the project builds with; the first entry settles it, nothing mixes drivers.
local function compilation_database_driver(compilation_database_dir)
    local f = io.open(compilation_database_dir .. '/compile_commands.json')
    if not f then return nil end
    local ok, db = pcall(vim.json.decode, f:read('*a'))
    f:close()
    local entry = ok and db[1]
    if not entry then return nil end
    -- `command` is a shell string, `arguments` an argv array; either spelling is valid.
    if entry.arguments then return entry.arguments[1] end
    return entry.command and vim.split(entry.command, ' ')[1]
end

-- clangd's --query-driver drops the driver's own builtin include dir for clang's resource dir,
-- losing GCC-only headers like quadmath.h; a missing include is fatal and kills the whole TU.
local gcc_config_homes = {}

local function gcc_config_home(compilation_database_dir)
    local cached = gcc_config_homes[compilation_database_dir]
    if cached ~= nil then return cached or nil end
    gcc_config_homes[compilation_database_dir] = false

    local driver = compilation_database_driver(compilation_database_dir)
    if not driver or not (driver:match('gcc') or driver:match('g%+%+')) then return nil end

    local probe = vim.system({ driver, '-print-file-name=include' }, { text = true }):wait()
    local include = vim.trim(probe.stdout or '')
    if probe.code ~= 0 or not vim.uv.fs_stat(include) then return nil end

    -- Conan and cross builds give unrelated toolchains the same driver name,
    -- so key on the resolved dir; it alone decides the content, making sharing safe.
    local key = vim.fn.fnamemodify(driver, ':t') .. '-' .. vim.fn.sha256(include):sub(1, 8)
    local home = vim.fn.stdpath('cache') .. '/clangd/' .. key
    local dir = home .. '/clangd'
    -- A racing nvim makes mkdir throw even with "p"; only the dir existing afterwards matters.
    pcall(vim.fn.mkdir, dir, 'p')
    if not vim.uv.fs_stat(dir) then return nil end

    -- -idirafter searches the dir last, so clang's own intrinsics still win.
    local tmp = dir .. '/config.yaml.' .. vim.fn.getpid()
    vim.fn.writefile({
        '# Generated by init.lua; edits are overwritten.',
        'CompileFlags:',
        '  Add:',
        '    - -idirafter' .. include,
    }, tmp)
    -- Rename is atomic, so a concurrent nvim never reads a half-written config.
    vim.uv.fs_rename(tmp, dir .. '/config.yaml')
    gcc_config_homes[compilation_database_dir] = home
    return home
end

-- C/C++ LSP via built-in client (no plugins). clangd + GCC query-driver.
vim.api.nvim_create_autocmd('FileType', {
    pattern = { 'c', 'cpp' },
    callback = function(args)
        local root = cpp_root(vim.api.nvim_buf_get_name(args.buf))
        local cmd = { clangd_bin(), '--query-driver=/usr/bin/g++*,/usr/bin/gcc*' }
        local config_home
        -- clangd's own search skips nested build dirs; point it at compile_commands.json.
        if root then
            for _, sub in ipairs({ 'build/Debug', 'build/Release', 'build' }) do
                local compilation_database_dir = root .. '/' .. sub
                if vim.uv.fs_stat(compilation_database_dir .. '/compile_commands.json') then
                    table.insert(cmd, '--compile-commands-dir=' .. compilation_database_dir)
                    config_home = gcc_config_home(compilation_database_dir)
                    break
                end
            end
        end
        vim.lsp.start({
            name = 'clangd',
            cmd = cmd,
            -- clangd reads its user config from $XDG_CONFIG_HOME/clangd/config.yaml.
            cmd_env = { XDG_CONFIG_HOME = config_home },
            root_dir = root,
            -- Standard for files not in the compilation database (concepts, operator<=>).
            init_options = { fallbackFlags = { '-std=c++23' } },
        })
    end,
})

-- gopls, ruff, basedpyright, and roslyn_ls (C#) are enabled via nvim-lspconfig in the plugin spec above.

-- Neovim 0.11+ shows no message text by default, only underline and signs.
-- The float adds the server name and rule code.
vim.diagnostic.config({
    underline = true,
    severity_sort = true,
    float = {
        source = true,
        border = 'rounded',
        suffix = function(d) return d.code and ('  [' .. d.code .. ']') or '' end,
    },
})

-- Float the diagnostic once the cursor settles.
-- DiagnosticChanged also covers opening straight onto a bad line.
vim.api.nvim_create_autocmd({ 'CursorHold', 'DiagnosticChanged' }, {
    callback = function(args)
        if diag_float_muted then return end
        if args.buf ~= vim.api.nvim_get_current_buf() then return end
        if vim.api.nvim_get_mode().mode ~= 'n' then return end
        -- Don't stack over a focusable popup like K hover; our own float is not focusable.
        for _, win in ipairs(vim.api.nvim_list_wins()) do
            local cfg = vim.api.nvim_win_get_config(win)
            if cfg.relative ~= '' and cfg.focusable then return end
        end
        -- Fixing the diagnostic makes open_float a no-op, so close the old float first.
        close_diag_float()
        -- The default close_events fire on horizontal motion too, which flickers.
        local _, win = vim.diagnostic.open_float({
            focusable = false,
            close_events = { 'CursorMovedI', 'InsertCharPre', 'BufLeave', 'WinLeave' },
        })
        diag_float_win = win
        diag_float_line = vim.api.nvim_win_get_cursor(0)[1]
    end,
})

-- The float is line-scoped, so only a line change should close it.
vim.api.nvim_create_autocmd('CursorMoved', {
    callback = function()
        diag_float_muted = false
        if vim.api.nvim_win_get_cursor(0)[1] ~= diag_float_line then close_diag_float() end
    end,
})

-- Buffer-local LSP mappings, set when a server attaches.
vim.api.nvim_create_autocmd('LspAttach', {
    callback = function(args)
        local function buf_with_desc(desc) return { buffer = args.buf, desc = desc } end
        map('n', 'gd', vim.lsp.buf.definition, buf_with_desc('Go to definition'))
        map('n', 'gu', vim.lsp.buf.references, buf_with_desc('List references'))
        map('n', 'gi', vim.lsp.buf.implementation, buf_with_desc('Go to implementation'))
        map('n', 'K', vim.lsp.buf.hover, buf_with_desc('Hover documentation'))
        map('n', '<leader><space>', picker('lsp_dynamic_workspace_symbols'), buf_with_desc('Workspace symbols'))
        map('n', '<leader>r', vim.lsp.buf.rename, buf_with_desc('Rename symbol'))
        map('n', '<leader>a', vim.lsp.buf.code_action, buf_with_desc('Code action'))
        map('n', '<leader>=', function() vim.lsp.buf.format() end, buf_with_desc('Format buffer'))
        map('n', '[d', function() vim.diagnostic.jump({ count = -1, float = true }) end, buf_with_desc('Previous diagnostic'))
        map('n', ']d', function() vim.diagnostic.jump({ count = 1, float = true }) end, buf_with_desc('Next diagnostic'))
    end,
})
