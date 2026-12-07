"""Chart of every effect (rows) with every test sound (columns).

Usage: python -I reactions.py <folder with NN_sound_PP.ppm> <output.png>     (needs Pillow and numpy)
PP is the effect's position, 00 to 23. Clicks have three pictures each (_44, _45, _46);
the brightest one is used.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

SOUNDS = [("01_silence", "silence"), ("02_quiet", "440 Hz quiet (0.1)"), ("03_medium", "440 Hz (0.5)"), ("04_low", "50 Hz"),
          ("05_mid", "800 Hz"), ("06_high", "6400 Hz"), ("07_left", "left only"), ("08_right", "right only"),
          ("09_opposite", "sides opposite"), ("10_clicks", "click"), ("11_noise", "noise")]
NAMES = ["Filled wave", "Colour bar", "Stereo ribbon", "Filled spectrum", "Stereo bow", "Slanted wave", "Flower disc",
         "Thin wave", "Mirrored spectrum", "Stereo line", "Chunky", "Dancing thunder", "Stereo butterfly", "Cylinders",
         "Low res wave", "Parting waves", "Stereo squiggly", "Triangles", "Rings", "Pipes", "Rainbow tunnel",
         "Stereo squares", "Spinning cones", "Radar"]
src, out = sys.argv[1:3]
tw, th, left, top = 150, 120, 122, 20
chart = Image.new("RGB", (left + len(SOUNDS) * (tw + 3), top + len(NAMES) * (th + 3)), (60, 60, 60))
draw = ImageDraw.Draw(chart)


def load(name):
    return Image.open(os.path.join(src, name + ".ppm")).convert("RGB")


for c, (_, label) in enumerate(SOUNDS):
    draw.text((left + c * (tw + 3) + 4, 5), label, fill=(255, 255, 255))
for p, name in enumerate(NAMES):
    y = top + p * (th + 3)
    draw.text((4, y + 50), "%d  %s" % (p, name), fill=(255, 255, 255))
    for c, (key, _) in enumerate(SOUNDS):
        if key == "10_clicks":
            shots = [load("%s_%02d_%d" % (key, p, n)) for n in (44, 45, 46)]
            shot = max(shots, key=lambda s: np.asarray(s).astype(int).sum())
        else:
            shot = load("%s_%02d" % (key, p))
        chart.paste(shot.resize((tw, th), Image.BOX), (left + c * (tw + 3), y))
chart.save(out, optimize=True)
print("chart %dx%d -> %s" % (*chart.size, out))
