-- Color the status and a critical or major severity of each finding in review files,
-- the *.review files of code review findings,
-- in the `- Status:` field right under each finding's heading and in its `- Severity:` field.
-- The marks are drawn at each redraw for the rows on screen,
-- so they follow edits and reloads of the file as they come.

local M = {}

local ns = vim.api.nvim_create_namespace('review_status')

-- Red for what is still open, yellow for what waits on the user's decision,
-- green for what needs nothing more from the user, as fixed, accepted or posted,
-- blue for what is declined
local groups = {
    open     = 'ReviewStatusOpen',
    question = 'ReviewStatusQuestion',
    disputed = 'ReviewStatusOpen',
    fixed    = 'ReviewStatusDone',
    accepted = 'ReviewStatusDone',
    posted   = 'ReviewStatusDone',
    declined = 'ReviewStatusDeclined',
}

-- A critical severity and a major one in colors of their own,
-- and a minor one in the text's own color
local severities = {
    critical = 'ReviewSeverityCritical',
    major    = 'ReviewSeverityMajor',
}

-- Under any other colorscheme than hull, its diff and warning colors,
-- with a critical severity as a bold badge of the red of Removed
local links = {
    ReviewStatusOpen     = 'Removed',
    ReviewStatusQuestion = 'DiagnosticWarn',
    ReviewStatusDone     = 'Added',
    ReviewStatusDeclined = 'Changed',
    ReviewSeverityMajor  = 'Removed',
}

-- Under hull, a near-white red for a critical severity and a near-white yellow for a major one,
-- hardcoded as hull has no group of either
local critical_color = { gui = '#ffd9d9', cterm = 224 }
local major_color    = { gui = '#fff09f', cterm = 229 }

-- Define the status and severity colors for the current colorscheme.
-- Under hull, a status is a badge:
-- its removed and added diff lines, its black text on the yellow of MatchParen for a question
-- and on the blue of Changed for a declined one,
-- and a critical severity is a near-white red in bold and a major one a near-white yellow.
local function set_colors()
    if vim.g.colors_name ~= 'hull' then
        for group, link in pairs(links) do
            vim.api.nvim_set_hl(0, group, { link = link, default = true })
        end
        local removed = vim.api.nvim_get_hl(0, { name = 'Removed', link = false })
        vim.api.nvim_set_hl(0, 'ReviewSeverityCritical', {
            fg = removed.fg, ctermfg = removed.ctermfg,
            reverse = true, bold = true,
            default = true,
        })
        return
    end
    local add = vim.api.nvim_get_hl(0, { name = 'DiffAdd', link = false })
    local changed = vim.api.nvim_get_hl(0, { name = 'Changed', link = false })
    local paren = vim.api.nvim_get_hl(0, { name = 'MatchParen', link = false })
    vim.api.nvim_set_hl(0, 'ReviewStatusOpen', { link = 'DiffDelete', default = true })
    vim.api.nvim_set_hl(0, 'ReviewStatusQuestion', {
        fg = add.fg,   ctermfg = add.ctermfg,
        bg = paren.fg, ctermbg = paren.ctermfg,
        default = true,
    })
    vim.api.nvim_set_hl(0, 'ReviewStatusDone', { link = 'DiffAdd', default = true })
    vim.api.nvim_set_hl(0, 'ReviewStatusDeclined', {
        fg = add.fg,     ctermfg = add.ctermfg,
        bg = changed.fg, ctermbg = changed.ctermfg,
        default = true,
    })
    vim.api.nvim_set_hl(0, 'ReviewSeverityCritical', {
        fg = critical_color.gui, ctermfg = critical_color.cterm,
        bold = true,
        default = true,
    })
    vim.api.nvim_set_hl(0, 'ReviewSeverityMajor', {
        fg = major_color.gui, ctermfg = major_color.cterm,
        default = true,
    })
end

-- Color the statuses and severities on the rows on screen of a window showing a review file.
local function on_win(_, _, buf, toprow, botrow)
    if not vim.api.nvim_buf_get_name(buf):match('%.review$') then return false end
    local lines = vim.api.nvim_buf_get_lines(buf, toprow, botrow + 1, false)
    for i, line in ipairs(lines) do
        local col, status = line:match('^%- Status:%s*()(%a+)%s*$')
        -- A status is lowercase, or capitalized in an older review file
        local group = status and groups[status:lower()]
        -- In an older review file, a severity may have a mark after it,
        -- as `minor, judgment call` or `major, plausible`
        if not group then
            local rest
            col, status, rest = line:match('^%- Severity:%s*()(%a+)%s*(.*)$')
            group = (rest == '' or rest and rest:sub(1, 1) == ',') and severities[status]
        end
        if group then
            vim.api.nvim_buf_set_extmark(buf, ns, toprow + i - 1, col - 1, {
                end_col = col - 1 + #status,
                hl_group = group,
                ephemeral = true,
            })
        end
    end
    return false
end

function M.setup()
    set_colors()
    -- A colorscheme clears every highlight group when it loads.
    vim.api.nvim_create_autocmd('ColorScheme', {
        group = vim.api.nvim_create_augroup('review_status', { clear = true }),
        callback = set_colors,
    })
    vim.api.nvim_set_decoration_provider(ns, { on_win = on_win })
end

return M
