"""Compare gpu.js with the emulator's pictures of the same frames.

Usage: python -I pictures.py <folder from "pics.txt" or "trails.txt"> <output picture>
See ../../README.md for how to record the folder. Needs numpy, Pillow and Node.
With trails, it starts from the emulator's picture of the frame before.

Four effects (positions 0, 2, 4 and 9) are expected to differ: this emulator swaps the ends of
some shaded lines without swapping their colours. It also doesn't dither lines, and it rounds
colours down, so many pixels are 1 step off.
"""
import base64
import glob
import importlib.util
import json
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.dont_write_bytecode = True
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("verify", os.path.join(here, "..", "..", "tools", "verify.py"))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)
W, H = 640, 512


def rows(shapes):
    """The shapes as lists of numbers, like scope.js stores them."""
    out = []
    for code, rest in shapes:
        if code == "mode":
            out.append([0, rest])
            continue
        row, colour = [code], None
        for c, x, y in rest:
            colour = colour if c is None else c[0] | c[1] << 8 | c[2] << 16
            row += [colour, x, y]
        out.append(row)
    return out


def load(path):
    """An emulator picture (lines 2 to 509), with 5 bits per colour."""
    return np.asarray(Image.open(path).convert("RGB")).astype(np.int32) >> 3


def before(path):
    """That picture as a whole frame, for draw.mjs."""
    if not os.path.exists(path):
        return None
    p, whole = load(path), np.zeros((H, W), "<u2")
    whole[2:510] = p[..., 0] | p[..., 1] << 5 | p[..., 2] << 10
    return base64.b64encode(whole.tobytes()).decode()


def image(p):
    p = p.astype(np.uint8)
    return Image.fromarray((p << 3) | (p >> 2), "RGB")


def main():
    folder, out = sys.argv[1:3]
    names, frames = [], []
    for path in sorted(glob.glob(os.path.join(folder, "*a.ram"))):
        a, b = verify.Ram(path), verify.Ram(path[:-5] + "b.ram")
        state = verify.load_state(a, b)
        name, pos = path[:-5], b.w(0x800752F0)
        names.append((name, pos))
        frames.append({"before": before(name + "-before.ppm"), "fade": state.fade, "shapes": rows(state.frame(pos))})
    run = subprocess.run(["node", os.path.join(here, "draw.mjs")], input=json.dumps(frames).encode(), stdout=subprocess.PIPE)
    if run.returncode:
        sys.exit("draw.mjs failed")
    drawn = np.frombuffer(run.stdout, "<u2").reshape(len(frames), H, W).astype(np.int32)
    drawn = np.stack([drawn & 31, drawn >> 5 & 31, drawn >> 10 & 31], -1)[:, 2:510]  # the lines the console shows

    tw, th = 200, 160
    sheet = Image.new("RGB", (4 * (2 * tw + 12) + 4, 6 * (th + 22) + 4), (70, 70, 70))
    d = ImageDraw.Draw(sheet)
    print("position   within 1 step   within 2   biggest difference   shape on/off differs   pixels that aren't black")
    for i, ((name, pos), mine) in enumerate(zip(names, drawn)):
        real = load(name + ".ppm")
        lit = (mine.max(2) > 0) | (real.max(2) > 0)
        diff = np.abs(mine - real).max(2)
        edge = ((mine.max(2) > 2) & (real.max(2) == 0)) | ((real.max(2) > 2) & (mine.max(2) == 0))
        print("%5d %14.2f%% %10.2f%% %14d %20.3f%% %18d" % (
            pos, 100 * (diff[lit] <= 1).mean(), 100 * (diff[lit] <= 2).mean(), diff.max(), 100 * edge[lit].mean(), lit.sum()))
        x, y = 4 + i % 4 * (2 * tw + 12), 4 + i // 4 * (th + 22)
        d.text((x + 2, y + 2), "%d  emulator" % pos, fill="white")
        d.text((x + tw + 4, y + 2), "gpu.js", fill="white")
        sheet.paste(image(real).resize((tw, th), Image.BILINEAR), (x, y + 16))
        sheet.paste(image(mine).resize((tw, th), Image.BILINEAR), (x + tw + 2, y + 16))
    sheet.save(out)
    print("sheet:", out)


if __name__ == "__main__":
    main()
