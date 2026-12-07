"""Write the emulator plans used by session.lua (see ../README.md).

Usage: python3 -I make_plans.py <work folder>       (no spaces in the path)

start.txt  boots the BIOS with the test CD, plays it, opens SoundScope, skips to the
           made-up music (track 9) and saves the state "music"
pairs.txt  for all 24 effects, normal and then quieter with another hue and long trails:
           RAM one frame apart (for verify.py). Then the sensitivity marks, at 10
           sensitivities going up and down, on PAL and NTSC.
pics.txt   for all 24 effects at lower sensitivity: RAM one frame apart, and the picture
           of the second frame (for render.py and web/test/pictures.py)
trails.txt the same with long trails, plus the picture of the first frame, which the
           second one is drawn over (for web/test/pictures.py)
"""
import os
import sys

work = os.path.abspath(sys.argv[1])
assert " " not in work, "the work folder's path must not contain spaces"
os.makedirs(work, exist_ok=True)
EFFECT, GAIN, HUE = "800752F0", "800752FC", "800752F8"
music = work + "/states/music.state"


def write(name, lines):
    with open(os.path.join(work, name), "w") as f:
        f.write("\n".join(lines) + "\n")


start = ["1000 tap CROSS", "1260 tap SELECT"]
f = 1700  # by now the opening trails are gone
for _ in range(8):  # track 1 or 2 to track 9, which is the last one
    start.append("%d tap R1" % f)
    f += 60
start += ["%d shot music" % (f + 195), "%d save music" % (f + 200), "%d quit" % (f + 205)]
write("start.txt", start)

pairs, f = [], 5
for test in (1, 2):
    for p in range(24):
        pairs += ["%d load %s" % (f, music), "%d poke %s %d" % (f + 3, EFFECT, p)]
        if test == 2:
            pairs += ["%d poke %s 60" % (f + 3, GAIN), "%d poke %s %d" % (f + 3, HUE, 0x5A00),
                      "%d hold TRIANGLE" % (f + 10), "%d release TRIANGLE" % (f + 64)]
        pairs += ["%d ram t%d_%02da" % (f + 60, test, p), "%d ram t%d_%02db" % (f + 61, test, p)]
        f += 70
for video, gains in (("p", (16, 25, 40, 70, 110, 200, 256, 330, 600, 750)), ("n", (20, 90, 256, 700))):
    for gain in gains:
        for way in ("UP", "DOWN"):
            name = "t3_%s%03d%s" % (video, gain, way)
            pairs += ["%d load %s" % (f, music), "%d poke %s 7" % (f + 3, EFFECT), "%d poke %s %d" % (f + 3, GAIN, gain)]
            if video == "n":  # the mode, the height and the middle
                pairs += ["%d poke 80075434 0" % (f + 3), "%d poke 80075498 480" % (f + 3), "%d poke 8007549C 240" % (f + 3)]
            pairs += ["%d hold CROSS" % (f + 8), "%d hold %s" % (f + 10, way),
                      "%d ram %sa" % (f + 16, name), "%d ram %sb" % (f + 17, name),
                      "%d release %s" % (f + 18, way), "%d release CROSS" % (f + 18)]
            f += 26
write("pairs.txt", pairs + ["%d quit" % f])

pics, f = [], 5
for p in range(24):
    pics += ["%d load %s" % (f, music), "%d poke %s %d" % (f + 3, EFFECT, p), "%d poke %s 110" % (f + 3, GAIN),
             "%d ram p%02da" % (f + 40, p), "%d ram p%02db" % (f + 41, p), "%d shot p%02d" % (f + 42, p)]
    f += 48
write("pics.txt", pics + ["%d quit" % f])

trails, f = [], 5
for p in range(24):
    trails += ["%d load %s" % (f, music), "%d poke %s %d" % (f + 3, EFFECT, p), "%d poke %s 110" % (f + 3, GAIN),
               "%d hold TRIANGLE" % (f + 8), "%d ram p%02da" % (f + 40, p), "%d ram p%02db" % (f + 41, p),
               "%d shot p%02d-before" % (f + 41, p), "%d shot p%02d" % (f + 42, p), "%d release TRIANGLE" % (f + 43)]
    f += 50
write("trails.txt", trails + ["%d quit" % f])
print("wrote start.txt, pairs.txt, pics.txt and trails.txt in " + work)
