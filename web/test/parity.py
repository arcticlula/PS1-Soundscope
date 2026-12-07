"""Make the test cases for parity.mjs: the same sounds and settings through reference.py.

Usage: python3 -I parity.py <output.json>
Uses the exact tables in ../../tables.json.
"""
import hashlib
import importlib.util
import json
import math
import os
import random
import struct
import sys

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.join(here, "..", "..")
spec = importlib.util.spec_from_file_location("reference", os.path.join(root, "tools", "reference.py"))
ref = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(ref)
exact = os.path.join(root, "tables.json")
if not os.path.exists(exact):
    sys.exit("tables.json is missing")
TABLES = json.load(open(exact))

rng = random.Random(24)


def clip(v):
    return max(-32768, min(32767, int(v)))


def sound(kind, start):
    """512 samples a side."""
    t = [(start + i) / 44100 for i in range(512)]
    s = lambda f, a, ph=0.0: [clip(32767 * a * math.sin(2 * math.pi * f * x + ph)) for x in t]
    noise = lambda a: [clip(rng.uniform(-a, a) * 32767) for _ in t]
    if kind == "silence":
        return [0] * 512, [0] * 512
    if kind == "loud":
        return s(440, 1.0), s(440, 1.0)
    if kind == "low":
        return s(50, 0.9), s(50, 0.9, 1.0)
    if kind == "high":
        return s(6400, 0.6), s(6400, 0.6, 0.5)
    if kind == "opposite":
        return s(300, 0.7), s(300, 0.7, math.pi)
    if kind == "left":
        return s(700, 0.8), [0] * 512
    if kind == "noise":
        return noise(1.0), noise(1.0)
    if kind == "level":
        return [32767] * 512, [-32768] * 512
    a, b = s(110, 0.4), s(523, 0.3, start / 9000)
    n = noise(0.1)
    return [clip(x + y + z) for x, y, z in zip(a, b, n)], [clip(x - y + z) for x, y, z in zip(a, b, n)]


SOUNDS = ["silence", "loud", "low", "high", "opposite", "left", "noise", "level", "mix"]
SETTINGS = [  # video, gain, hue, fade, speed
    ("pal", 256, 0, 0xFF00, 0), ("pal", 768, 0x5A00, 0x0800, 1), ("ntsc", 256, 0xC300, 0xFF00, 0),
    ("ntsc", 40, 0x8000, 0x3000, 4), ("pal", 110, 0xFFFF, 0x1FFF, 8),
]


def flat(shapes):
    out = []
    for code, rest in shapes:
        if code == "mode":
            out += [0, rest]
            continue
        out.append(code)
        colour = None
        for c, x, y in rest:
            colour = colour if c is None else c[0] | c[1] << 8 | c[2] << 16
            out += [colour, x, y]
    return out


cases, shapes = [], 0
for video, gain, hue, fade, speed in SETTINGS:
    for kind in SOUNDS:
        for position in range(24):
            s = ref.Scope(TABLES, video)
            s.gain, s.hue, s.fade, s.speed = gain, hue, fade, speed
            s.marks_for, s.marks_out = rng.choice([(0, 1), (2, 1), (2, -1)])
            path = [(d, rng.randint(125, 274)) for d in [rng.choice([(0, 3, 1, 2, 0, 2, 1, 3), (2, 1, 3, 0, 2, 0, 3, 1)])][0]]
            s.pen = {"x": rng.randint(-30, 660), "y": rng.randint(-30, 520), "path": path + [(-1, 0)]}
            case = {"video": video, "gain": gain, "hue": hue, "fade": fade, "speed": speed, "sound": kind,
                    "position": position, "pen": s.pen, "marks": [s.marks_for, s.marks_out], "frames": []}
            for f in range(4):  # enough frames for the effects that remember things
                raw = sound(kind, 882 * f)
                s.load_sound(*raw)
                words = flat(s.frame(position))
                shapes += 1
                case["frames"].append({
                    "raw": struct.pack("<1024h", *(raw[0] + raw[1])).hex(),
                    "hash": hashlib.sha1(struct.pack("<%di" % len(words), *words)).hexdigest(),
                    "first": words[:13],
                })
            case["overflows"] = s.overflows
            cases.append(case)
json.dump({"tables": TABLES, "cases": cases}, open(sys.argv[1], "w"))
print("%d cases, %d frames, %d with FFT overflow" % (len(cases), shapes, sum(c["overflows"] > 0 for c in cases)))
