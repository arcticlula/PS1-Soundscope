"""Make a short audio CD image (BIN/CUE) that shows what a music visualizer reacts to.

Usage: python3 -I make_test_disc.py <output folder>

16-bit stereo, 44.1 kHz, no music from anyone else. Every track has a fixed layout,
written to tracks.json, so a capture at a given time is a capture of a known sound.
"""
import array, json, math, os, random, sys

RATE, SECTOR = 44100, 588  # 588 stereo samples in a CD sector
out = sys.argv[1]
os.makedirs(out, exist_ok=True)


def tone(f, amp=0.5, ph=0.0):
    return lambda t: amp * math.sin(2 * math.pi * f * t + ph)


def track(name, seconds, left, right=None, note=""):
    n = int(seconds * RATE / SECTOR) * SECTOR
    buf = array.array("h", bytes(4 * n))
    for i in range(n):
        t = i / RATE
        l = left(t)
        r = l if right is None else right(t)
        buf[2 * i] = max(-32768, min(32767, round(32767 * l)))
        buf[2 * i + 1] = max(-32768, min(32767, round(32767 * r)))
    return name, n, buf, note


def steps(parts, each):
    """A different function every <each> seconds."""
    return lambda t: parts[min(int(t / each), len(parts) - 1)](t)


def sweep(t, f0=30.0, f1=15000.0, dur=12.0, amp=0.5):
    k = math.log(f1 / f0)
    return amp * math.sin(2 * math.pi * f0 * dur / k * (math.exp(t / dur * k) - 1))


rng = random.Random(7502)
noise = [rng.uniform(-1, 1) for _ in range(RATE)]
silence = lambda t: 0.0
FREQS = [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800]
AMPS = [0.01, 0.03, 0.1, 0.25, 0.5, 1.0]


def beat(t):
    """Made-up music: a 120 BPM kick, an off-beat hat, a bass line and a chord."""
    b = t % 0.5
    kick = 0.8 * math.sin(2 * math.pi * (45 * b + 3.2 * (1 - math.exp(-b * 25)))) * math.exp(-b * 9)
    h = (t + 0.25) % 0.5
    hat = 0.25 * noise[int(t * RATE) % RATE] * math.exp(-h * 45)
    bar = int(t / 2) % 4
    root = [55.0, 65.41, 49.0, 73.42][bar]
    bass = 0.25 * math.sin(2 * math.pi * root * t) * (0.6 + 0.4 * math.cos(2 * math.pi * t))
    chord = sum(0.06 * math.sin(2 * math.pi * root * m * t) for m in (4, 5, 6, 8))
    return kick, hat, bass, chord


def mix(side):
    def f(t):
        k, h, b, c = beat(t)
        pan = 0.5 + 0.5 * math.sin(2 * math.pi * t / 8) * side
        return k + b + h * pan + c * (1.2 - pan)
    return f


tracks = [
    track("silence", 12, silence, note="digital silence"),
    track("amplitude steps", 12, steps([tone(440, a) for a in AMPS], 2.0),
          note=f"440 Hz, 2 s each at amplitude {AMPS}"),
    track("frequency steps", 18, steps([tone(f) for f in FREQS], 2.0),
          note=f"amplitude 0.5, 2 s each at {FREQS} Hz"),
    track("sweep", 12, sweep, note="30 Hz to 15 kHz, exponential, amplitude 0.5"),
    track("left then right", 12, steps([tone(440), silence, tone(440)], 4.0),
          steps([silence, tone(440), tone(440, 0.5, math.pi)], 4.0),
          "440 Hz: 4 s left only, 4 s right only, 4 s both with the right side inverted"),
    track("clicks", 12, lambda t: 0.95 if (t % 1.0) < 8 / RATE else 0.0,
          note="one 8-sample click a second, silence between"),
    track("constant level", 12, steps([lambda t: 0.5, lambda t: -0.5, silence], 4.0),
          note="DC: 4 s at +0.5, 4 s at -0.5, 4 s at 0 (not a sound, a check of the sample path)"),
    track("white noise", 12, lambda t: 0.4 * noise[int(t * RATE) % RATE], note="amplitude 0.4"),
    track("made-up music", 32, mix(1), mix(-1), "120 BPM kick, hat, bass and chord, panned"),
]

cue, info, pos = ['FILE "soundscope-test.bin" BINARY'], [], 0
msf = lambda s: f"{s // 4500:02d}:{s // 75 % 60:02d}:{s % 75:02d}"
with open(os.path.join(out, "soundscope-test.bin"), "wb") as f:
    for k, (name, n, buf, note) in enumerate(tracks, 1):
        if sys.byteorder == "big":
            buf.byteswap()
        f.write(buf.tobytes())
        cue += [f"  TRACK {k:02d} AUDIO", f"    INDEX 01 {msf(pos)}"]
        info.append({"track": k, "name": name, "seconds": n / RATE, "start_sector": pos, "note": note})
        pos += n // SECTOR
open(os.path.join(out, "soundscope-test.cue"), "w").write("\n".join(cue) + "\n")
json.dump(info, open(os.path.join(out, "tracks.json"), "w"), indent=1)
for t in info:
    print(f"track {t['track']}: {t['seconds']:5.1f} s  {t['name']:16s} {t['note']}")
print(f"total {pos} sectors, {pos / 75:.1f} s, {pos * 2352 / 1e6:.1f} MB")
