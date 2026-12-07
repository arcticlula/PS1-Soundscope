-- Scripted PCSX-Redux session. Reads a schedule from $SESSION_PLAN, writes to $SESSION_OUT.
-- Plan lines: <frame> <action> [args]
--   tap BUTTON [BUTTON...]   hold for 6 frames      hold BUTTON... / release BUTTON...
--   shot NAME                display -> NAME.ppm    vram NAME   1024x512x16 -> NAME.vram
--   ram NAME                 2 MB -> NAME.ram       save NAME / load NAME   save state
--   rec SOURCE... / stop NAME   hardware events -> NAME.hwe     poke HEXADDR VALUE   32-bit write
--   prof / endprof NAME         per-instruction profile -> NAME.prof
--   watch NAME HEXADDR         print a 32-bit value when it changes    say TEXT
--   quit
local out = os.getenv('SESSION_OUT') or '.'
local pad = PCSX.SIO0.slots[1].pads[1]
local B = PCSX.CONSTS.PAD.BUTTON
local frame, plan = 0, {}

local function at(f, fn) plan[f] = plan[f] or {}; table.insert(plan[f], fn) end

local function writeFile(name, data)
    local f = assert(io.open(out .. '/' .. name, 'wb')); f:write(data); f:close()
end

local function shot(name)
    local ss = PCSX.GPU.takeScreenShot()
    local w, h = ss.width, ss.height
    if w == 0 or h == 0 or ss.data.size ~= w * h * 2 then
        print(string.format('shot %s: %dx%d, %d bytes, skipped', name, w, h, tonumber(ss.data.size)))
        return
    end
    local p, px = ffi.cast('const uint16_t*', ss.data.data), {}
    for i = 0, w * h - 1 do
        local c = p[i]
        local r, g, b = bit.band(c, 31), bit.band(bit.rshift(c, 5), 31), bit.band(bit.rshift(c, 10), 31)
        px[#px + 1] = string.char(r * 8 + bit.rshift(r, 2), g * 8 + bit.rshift(g, 2), b * 8 + bit.rshift(b, 2))
    end
    writeFile(name .. '.ppm', string.format('P6\n%d %d\n255\n', w, h) .. table.concat(px))
    print(string.format('shot %s %dx%d frame %d', name, w, h, frame))
end

local act = {}
function act.tap(f, a)
    for _, b in ipairs(a) do
        assert(B[b], 'no button ' .. b)
        at(f, function() pad.setOverride(B[b]) end)
        at(f + 6, function() pad.clearOverride(B[b]) end)
    end
end
function act.hold(f, a) for _, b in ipairs(a) do at(f, function() pad.setOverride(B[b]) end) end end
function act.release(f, a) for _, b in ipairs(a) do at(f, function() pad.clearOverride(B[b]) end) end end
function act.shot(f, a) at(f, function() shot(a[1]) end) end
function act.ram(f, a) at(f, function()
    writeFile(a[1] .. '.ram', ffi.string(PCSX.getMemPtr(), 0x200000)); print('ram ' .. a[1] .. ' frame ' .. frame)
end) end
function act.vram(f, a) at(f, function()
    local o = Support.File.open(out .. '/' .. a[1] .. '.vram', 'TRUNCATE'); o:writeMoveSlice(PCSX.GPU.getVRAM()); o:close()
end) end
function act.save(f, a) at(f, function()
    local o = Support.File.open(out .. '/' .. a[1] .. '.state', 'TRUNCATE'); o:writeMoveSlice(PCSX.createSaveState()); o:close()
    print('save ' .. a[1] .. ' frame ' .. frame)
end) end
function act.load(f, a) at(f, function()
    local i = Support.File.open(a[1]); print('load', a[1], PCSX.loadSaveState(i)); i:close()
end) end
function act.rec(f, a) at(f, function() PCSX.HWEvents.clear(); PCSX.HWEvents.arm(unpack(a)) end) end
function act.stop(f, a) at(f, function()
    PCSX.HWEvents.disarm()
    print(string.format('events %s: %d%s, saved %s', a[1], tonumber(PCSX.HWEvents.size()),
        PCSX.HWEvents.full() and ' (FULL)' or '', tostring(PCSX.HWEvents.save(out .. '/' .. a[1] .. '.hwe'))))
end) end
function act.prof(f, a) at(f, function() PCSX.Profiler.clear(); print('profiler', PCSX.Profiler.start()) end) end
function act.endprof(f, a) at(f, function()
    PCSX.Profiler.stop()
    local t = PCSX.Profiler.functions()
    table.sort(t, function(x, y) return tonumber(x.self.instructions) > tonumber(y.self.instructions) end)
    local o = assert(io.open(out .. '/' .. a[1] .. '.prof', 'w'))
    for _, e in ipairs(t) do
        o:write(string.format('%08x %d %d %d\n', tonumber(e.address), tonumber(e.self.calls), tonumber(e.self.instructions), tonumber(e.inclusive.instructions)))
    end
    o:close(); print('profile ' .. a[1] .. ': ' .. #t .. ' functions')
end) end
function act.poke(f, a) at(f, function()
    ffi.cast('uint32_t*', PCSX.getMemPtr() + tonumber(a[1], 16) % 0x200000)[0] = tonumber(a[2])
end) end
local watched = {}
function act.watch(f, a) at(f, function()  -- watch NAME HEXADDR: print a 32-bit value whenever it changes
    watched[#watched + 1] = { a[1], tonumber(a[2], 16) % 0x200000 }
end) end
function act.say(f, a) at(f, function() print('--- frame ' .. frame .. ': ' .. table.concat(a, ' ')) end) end
function act.quit(f) at(f, function() print('quit at frame ' .. frame); PCSX.quit(0) end) end

local planFile = os.getenv('SESSION_PLAN')
assert(planFile, 'SESSION_PLAN not set')
for line in io.lines(planFile) do
    line = line:gsub('#.*', '')
    local w = {}
    for x in line:gmatch('%S+') do w[#w + 1] = x end
    if #w > 0 then
        local f, name = assert(tonumber(w[1]), line), w[2]
        table.remove(w, 1); table.remove(w, 1)
        assert(act[name], 'unknown action ' .. tostring(name))(f, w)
    end
end

-- PCSX-Redux answers GetID (CD command 1Ah) as if every disc were a licensed game, so the
-- BIOS never opens its CD player. A real console answers an audio CD with the error reply
-- INT5 0A 90 00 00. This changes the BIOS's copy in emulated RAM (SCPH-7502 4.1E only, never
-- the BIOS file): its handler for GetID's success reply does what the error reply would do.
-- The BIOS code expected there is checked by a checksum of its first 6 words, so none of
-- Sony's code is in this file. Every number stays exact in Lua's doubles.
local AUDIO_AT, AUDIO_WORDS, AUDIO_SUM = 0x667e0, 6, 1970808770
local AUDIO_NEW = {
    0x3c068011, 0x8cc6311c,             -- a2 = the caller's error buffer
    0x3c018011, 0x2408000a, 0x24090090, -- at = 80110000, t0 = 0A, t1 = 90
    0xa0c80000, 0xa0c90001, 0xa0c00002, 0xa0c00003, -- buffer = 0A 90 00 00
    0xa0283120, 0xa0293121,             -- the driver's copy of the error bytes
    0x3418ffff, 0xac3830d8, 0xac3830d4, -- no command pending
    0x3c04f000, 0x34840003, 0x0c01a1d4, 0x34058000, -- DeliverEvent(F0000003h, 8000h: error)
    0x10000048, 0x8fbf0014,             -- b 8006694c (return); lw ra, 14h(sp)
}
local audioPatched = false
local function patchAudioDisc()
    local m = ffi.cast('uint32_t*', PCSX.getMemPtr() + AUDIO_AT)
    local sum = 0
    for i = 0, AUDIO_WORDS - 1 do sum = (sum * 31 + m[i]) % 2147483647 end
    if sum ~= AUDIO_SUM then return end
    for i, v in ipairs(AUDIO_NEW) do m[i - 1] = v end
    audioPatched = true
    print('audio disc reply patched into the emulated RAM at frame ' .. frame)
end

vsyncListener = PCSX.Events.createEventListener('GPU::Vsync', function()
    frame = frame + 1
    if not audioPatched then patchAudioDisc() end
    for _, w in ipairs(watched) do
        local v = ffi.cast('int32_t*', PCSX.getMemPtr() + w[2])[0]
        if v ~= w[3] then print(string.format('frame %d: %s = %d', frame, w[1], v)); w[3] = v end
    end
    local fns = plan[frame]
    if fns then
        for _, fn in ipairs(fns) do
            local ok, err = pcall(fn)
            if not ok then print('ERROR at frame ' .. frame .. ': ' .. tostring(err)) end
        end
    end
end)
print('session loaded')
