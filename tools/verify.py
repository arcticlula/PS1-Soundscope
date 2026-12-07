"""Check reference.py against what the BIOS really drew.

Usage: python3 -I verify.py <folder with pairs NAMEa.ram / NAMEb.ram>

Each pair is the console's RAM one SoundScope frame apart. The model starts from the state
in "a", gets the sound and settings from "b", and has to produce every shape in b's display
list: same order, commands, corners and colours. It also has to end in b's state.
"""
import glob
import importlib.util
import os
import struct
import sys

sys.dont_write_bytecode = True
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("reference", os.path.join(here, "reference.py"))
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)

CORNERS = {0x40: 2, 0x42: 2, 0x50: 2, 0x52: 2, 0x28: 4, 0x2A: 4, 0x30: 3, 0x32: 3, 0x38: 4, 0x3A: 4}


class Ram:
    def __init__(self, path):
        self.d = open(path, "rb").read()

    def w(self, a, n=None):
        v = struct.unpack_from("<%di" % (n or 1), self.d, a & 0x1FFFFF)
        return v[0] if n is None else list(v)

    def h(self, a, n):
        return list(struct.unpack_from("<%dh" % n, self.d, a & 0x1FFFFF))


def tables(m):
    return {"edges": m.h(0x80075260, 65), "weights": m.w(0x800754F0, 64),
            "curve": list(m.d[0x74E60:0x74E60 + 1024])}


def split(word):
    x, y = word & 0xFFFF, word >> 16 & 0xFFFF
    return x - 0x10000 if x & 0x8000 else x, y - 0x10000 if y & 0x8000 else y


def display_list(m):
    """Shapes in drawing order, from the list entry SoundScope draws into."""
    start = (m.w(0x80068A9C) + 0x106C) & 0x1FFFFF
    out, node, seen = [], m.w(start) & 0xFFFFFF, 0
    while node != 0xFFFFFF and not (start - 0x1000 <= node < start) and seen < 20000:
        tag = m.w(node) & 0xFFFFFFFF
        words = [v & 0xFFFFFFFF for v in m.w(node + 4, tag >> 24)] if tag >> 24 else []
        while words:
            code = words[0] >> 24
            if code == 0xE1:
                out.append(("mode", words[0] >> 5 & 3))
                words = words[1:]
            elif code in (0x60, 0x62):
                out.append(("tile", words[0] & 0xFFFFFF, split(words[1]), split(words[2])))
                words = words[3:]
            elif code in CORNERS:
                n, flat = CORNERS[code], code in (0x40, 0x42, 0x28, 0x2A)
                shape, k = [], 0
                for c in range(n):
                    colour = None
                    if c == 0 or not flat:
                        v = words[k]
                        colour, k = (v & 255, v >> 8 & 255, v >> 16 & 255), k + 1
                    shape.append((colour, *split(words[k])))
                    k += 1
                out.append((code, shape))
                words = words[k:]
            elif code in (0x00, 0xE2):
                words = words[1:]
            else:
                out.append(("unknown", hex(words[0])))
                words = []
        node, seen = tag & 0xFFFFFF, seen + 1
    return out


def load_state(a, b):
    s = ref.Scope(tables(b), "pal" if b.w(0x80075434) == 1 else "ntsc")
    assert (s.height, s.mid) == (b.w(0x80075498), b.w(0x8007549C))
    # settings: as used for frame b
    s.gain, s.level, s.hue, s.fade = b.w(0x800752FC), b.w(0x80075490), b.w(0x800752F8), b.w(0x800B60A4)
    s.speed = b.w(0x800752F4)
    # lasting state: as frame a left it
    s.frame_no = a.w(0x8007548C)
    s.peaks = a.w(0x800B5DA0, 64)
    s.ring_turn, s.ring_now = a.w(0x800754A0), a.w(0x800754BC)
    s.ring_wave = [a.w(0x800B60A8 + 0x800 * k, 512) for k in range(3)]
    p = a.w(0x800B7920, 32)
    s.pen = {"x": a.w(0x800754E4), "y": a.w(0x800754E8), "path": [(p[2 * k], p[2 * k + 1]) for k in range(16)]}
    s.tunnel_hold = a.w(0x800754EC)
    s.cone_angle, s.cone_turn = a.w(0x800756DC, 6), a.w(0x800756F4)
    s.sweep, s.sweep_hold = a.w(0x800754CC), a.w(0x800754D0)
    # the marks were drawn if their timer (frames left, counted down after drawing) hadn't run out
    s.marks_for = int(b.w(0x80075320) and (a.w(0x80075318) > 0 or b.w(0x80075318) > 0))
    s.marks_out = b.w(0x80075314)
    s.load_sound(b.h(0x8014FAD0, 512), b.h(0x8014FED0, 512))
    return s


def end_state(s, e, b):
    """(name, model, BIOS) for what this effect changes."""
    if e in (7, 9, 16, 17, 21):
        yield "bands", s.peaks, b.w(0x800B5DA0, 64)
    if e == 18:
        yield "rings", (s.ring_turn, s.ring_now, s.ring_wave), (
            b.w(0x800754A0), b.w(0x800754BC), [b.w(0x800B60A8 + 0x800 * k, 512) for k in range(3)])
    if e == 19:
        yield "crossings", s.pen_crossings, b.w(0x800754E0)
    if e == 20:
        yield "tunnel", s.tunnel_hold, b.w(0x800754EC)
    if e == 21:
        yield "cones", (s.cone_angle, s.cone_turn), (b.w(0x800756DC, 6), b.w(0x800756F4))
    if e == 22:
        yield "radar", (s.sweep, s.sweep_hold), (b.w(0x800754CC), b.w(0x800754D0))


def short(shape):
    if isinstance(shape[0], str):
        return str(shape)
    return "%02X %s" % (shape[0], " ".join("%s(%d,%d)" % ("" if c is None else "%02x%02x%02x" % c, x, y)
                                            for c, x, y in shape[1]))


def main():
    folder = sys.argv[1]
    good = bad = shapes = 0
    print("pair      effect  shapes  result")
    for path in sorted(glob.glob(os.path.join(folder, "*a.ram"))):
        name = os.path.basename(path)[:-5]
        a, b = Ram(path), Ram(path[:-5] + "b.ram")
        pos = b.w(0x800752F0)
        s = load_state(a, b)
        e = s.ORDER[pos]
        notes = []
        fft = e in (7, 9, 16, 17, 21)
        for mine, at in ((s.L, 0x8014E2D0), (s.R, 0x8014EAD0)):
            skip = 256 if fft and at == 0x8014E2D0 else 0  # the FFT mixes into this half
            if mine[skip:] != b.w(at, 512)[skip:]:
                notes.append("scaled sound differs")
        marks = s.marks_for
        want = list(reversed(s.frame(pos)))
        if marks:
            # the line across the middle is set up once at start-up (in PAL, on this console)
            want[-1] = (0x40, [((0, 128, 255), 0, 256), (None, 640, 256)])
        real = display_list(b)
        # the fade comes first: subtract mode, then a full-screen tile
        f = s.fade >> 8
        # the tile's size is also set once at start-up, so read it (the NTSC tests change the mode later)
        head = [("mode", 2), ("tile", f | f << 8 | f << 16, (0, 0), tuple(b.h(0x800B7918, 2)))]
        if real[:2] != head:
            notes.append("fade differs: %s" % (real[:2],))
        real = real[2:]
        n = len(want)
        if real[:n] != want:
            i = next((k for k in range(min(n, len(real))) if real[k] != want[k]), min(n, len(real)))
            diff = sum(x != y for x, y in zip(real, want)) + abs(n - min(n, len(real)))
            notes.append("%d of %d shapes differ, first at %d:\n      BIOS  %s\n      model %s" % (
                diff, n, i, short(real[i]) if i < len(real) else "-", short(want[i]) if i < n else "-"))
        extra = real[n:]
        if extra:
            notes.append("%d extra shapes, first %s" % (len(extra), short(extra[0])))
        for what, mine, theirs in end_state(s, e, b):
            if mine != theirs:
                notes.append("end state of %s differs: model %s, BIOS %s" % (what, str(mine)[:70], str(theirs)[:70]))
        ok = not notes
        good, bad, shapes = good + ok, bad + (not ok), shapes + n
        over = "  (FFT overflows: %d)" % s.overflows if s.overflows else ""
        print("%-9s %3d  %7d  %s%s" % (name, e, n, "all match" if ok else "; ".join(notes), over))
    print("\n%d of %d frames match completely (%d shapes predicted)" % (good, good + bad, shapes))


if __name__ == "__main__":
    main()
