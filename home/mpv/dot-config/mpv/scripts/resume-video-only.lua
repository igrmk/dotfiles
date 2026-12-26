-- Quit a video with quit-watch-later and audio with plain quit,
-- so that audio starts from the beginning
mp.add_key_binding(nil, "quit", function()
    for _, track in ipairs(mp.get_property_native("track-list")) do
        if track.type == "video" and not track.albumart then
            mp.command("quit-watch-later")
            return
        end
    end
    mp.command("quit")
end)
