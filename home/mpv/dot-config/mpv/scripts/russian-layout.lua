-- Bind each key of the Russian layout as the ABC key in its place is bound,
-- so that mpv's keys work whichever of the two layouts is active

-- Bind on macOS alone, whose layouts the pairs below come from
if mp.get_property("platform") ~= "darwin" then
    return
end

-- Pair each ABC character with the Russian character on the same key,
-- leaving out keys whose Russian character the ABC layout types elsewhere
local abc     = [[qwertyuiop[]\asdfghjkl;'zxcvbnm,.QWERTYUIOP{}|ASDFGHJKL:"ZXCVBNM<>]]
local russian = [[йцукенгшщзхъёфывапролджэячсмитьбюЙЦУКЕНГШЩЗХЪЁФЫВАПРОЛДЖЭЯЧСМИТЬБЮ]]

local twins = { SHARP = "№" }
local i = 1
for char in russian:gmatch("[\192-\255][\128-\191]*") do
    twins[abc:sub(i, i)] = char
    i = i + 1
end

-- Split a key sequence such as "g-s" into its keys, keeping the "-" of a key such as "Alt+-"
local function keys_of(sequence)
    local keys, key = {}, ""
    for byte in sequence:gmatch(".") do
        if byte == "-" and key ~= "" and key:sub(-1) ~= "+" then
            keys[#keys + 1] = key
            key = ""
        else
            key = key .. byte
        end
    end
    keys[#keys + 1] = key
    return keys
end

-- Return the sequence typed on the same keys in the Russian layout, or nil when it is the same
local function russian_sequence(sequence)
    local keys, changed = keys_of(sequence), false
    for n, key in ipairs(keys) do
        local modifiers, name = key:match("^(.*%+)(.+)$")
        if not modifiers then
            modifiers, name = "", key
        end
        if twins[name] then
            keys[n] = modifiers .. twins[name]
            changed = true
        end
    end
    return changed and table.concat(keys, "-") or nil
end

-- Mark each binding of this script with this comment, to tell it from a binding on purpose
local mark = "russian-layout twin"

local function bind_twins()
    -- Take each key's active binding from input.conf or mpv's own, the one mpv would run
    local active = {}
    for _, binding in ipairs(mp.get_property_native("input-bindings")) do
        local other = active[binding.key]
        if binding.section == "default" and binding.priority >= 0
            and (not other or binding.priority > other.priority) then
            active[binding.key] = binding
        end
    end

    local bound = {}
    for sequence, binding in pairs(active) do
        local twin = russian_sequence(sequence)
        -- Leave a Russian key bound on purpose as it is
        if twin and (not active[twin] or active[twin].comment == mark) then
            mp.commandv("keybind", twin, binding.cmd, mark)
            bound[twin] = true
        end
    end
    -- Disable the twins whose ABC key has lost its binding
    for sequence, binding in pairs(active) do
        if binding.comment == mark and not bound[sequence] then
            mp.commandv("keybind", sequence, "ignore", mark)
        end
    end
end

bind_twins()
-- Rebind after a reload of input.conf, which mpv tells no observer of input-bindings about
mp.register_script_message("rebind", bind_twins)
