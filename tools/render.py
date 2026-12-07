"""Draw reference.py's shapes the way the PS1's GPU does, and compare with real pictures.

Usage: python -I render.py <folder with NAMEa.ram, NAMEb.ram and NAME.ppm> <output folder>

Needs numpy and Pillow. The picture is 640 x 512 with 5 bits per colour:
  - colours are 8-bit; a 4 x 4 dither pattern is added to shaded shapes and to lines before
    the lowest 3 bits are dropped
  - semi-transparent shapes are mixed with the picture in 5-bit steps and clamped to 0..31
  - triangles leave out their right and bottom edges; lines include both ends
Edges are not sampled exactly as in the real chip, so single pixels along them can differ.

PCSX-Redux (build cb70ae56) draws lines differently from the hardware, and the pictures to
compare with come from it. When it has to reverse a line (one going left or straight up) it
swaps the end points but not their colours, and it does not dither lines. The comparison copies
both; the second sheet ("as on a console") does not.
"""
import glob
import importlib.util
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.dont_write_bytecode = True
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("verify", os.path.join(here, "verify.py"))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)

DITHER = np.array([[-4, 0, -3, 1], [2, -2, 3, -1], [-3, 1, -4, 0], [3, -1, 2, -2]])
W, H = 640, 512


class Screen:
    def __init__(self, like_redux=False):
        self.p = np.zeros((H, W, 3), np.int32)
        self.mix = 0
        self.like_redux = like_redux

    def put(self, ys, xs, colours, blend, dither):
        """colours: 0..255, one row per pixel."""
        c = np.asarray(colours)
        if dither:
            c = np.floor(c).astype(np.int32) + DITHER[ys & 3, xs & 3][:, None]
        c = np.clip(c, 0, 255).astype(np.int32) >> 3
        if blend:
            b = self.p[ys, xs]
            if self.mix == 0:
                c = (b + c) >> 1
            elif self.mix == 1:
                c = b + c
            elif self.mix == 2:
                c = b - c
            else:
                c = b + (c >> 2)
            c = np.clip(c, 0, 31)
        self.p[ys, xs] = c

    def line(self, a, b, blend):
        (ca, xa, ya), (cb, xb, yb) = a, b
        if abs(xb - xa) >= 1024 or abs(yb - ya) >= 512:
            return  # too long: the GPU skips it
        if self.like_redux and (xb < xa or (xb == xa and yb < ya)):
            xa, ya, xb, yb = xb, yb, xa, ya
        n = max(abs(xb - xa), abs(yb - ya))
        t = np.arange(n + 1) / max(n, 1)
        xs, ys = np.floor(xa + (xb - xa) * t + 0.5).astype(int), np.floor(ya + (yb - ya) * t + 0.5).astype(int)
        ok = (xs >= 0) & (xs < W) & (ys >= 0) & (ys < H)
        c = np.array(ca)[None] + (np.array(cb) - np.array(ca))[None] * t[:, None]
        if ok.any():
            self.put(ys[ok], xs[ok], c[ok] + 1e-6, blend, not self.like_redux)

    def triangle(self, pts, blend, shaded):
        xs, ys = [p[1] for p in pts], [p[2] for p in pts]
        if max(xs) - min(xs) >= 1024 or max(ys) - min(ys) >= 512:
            return
        x0, x1, y0, y1 = max(min(xs), 0), min(max(xs), W), max(min(ys), 0), min(max(ys), H)
        area = (xs[1] - xs[0]) * (ys[2] - ys[0]) - (xs[2] - xs[0]) * (ys[1] - ys[0])
        if area == 0 or x0 >= x1 or y0 >= y1:
            return
        if area < 0:
            pts = [pts[0], pts[2], pts[1]]
            xs, ys, area = [p[1] for p in pts], [p[2] for p in pts], -area
        gy, gx = np.mgrid[y0:y1, x0:x1]
        inside, w = True, []
        for i in range(3):
            j, k = (i + 1) % 3, (i + 2) % 3
            dx, dy = xs[k] - xs[j], ys[k] - ys[j]
            e = dx * (gy - ys[j]) - dy * (gx - xs[j])
            w.append(e / area)
            # an edge point belongs to the triangle only on its top and left edges
            inside = inside & ((e > 0) | ((e == 0) & ((dy < 0) | ((dy == 0) & (dx > 0)))))
        if not inside.any():
            return
        c = sum(w[i][inside][:, None] * np.array(pts[i][0])[None] for i in range(3))
        self.put(gy[inside], gx[inside], c + 1e-6, blend, shaded)

    def draw(self, shape):
        code, pts = shape
        if code == "mode":
            self.mix = pts
            return
        pts = [(pts[0][0] if c is None else c, x, y) for c, x, y in pts]
        blend, kind = bool(code & 2), code & 0xFC
        if kind in (0x40, 0x50):
            self.line(pts[0], pts[1], blend)
        else:
            shaded = bool(code & 0x10)
            self.triangle(pts[:3], blend, shaded)
            if len(pts) == 4:
                self.triangle(pts[1:], blend, shaded)

    def fade(self, amount):
        """The full-screen tile that starts every frame: subtract, not dithered."""
        self.p[:511] = np.maximum(self.p[:511] - (amount >> 3), 0)


def image(p):
    p = p.astype(np.uint8)
    return Image.fromarray((p << 3) | (p >> 2), "RGB")


def main():
    folder, out = sys.argv[1:3]
    os.makedirs(out, exist_ok=True)
    rows, worst = [], 1.0
    print("effect  position  same colour  close (within 2 of 31)   (pixels that are not black in either picture)")
    for path in sorted(glob.glob(os.path.join(folder, "*a.ram"))):
        name = path[:-5]
        a, b = verify.Ram(path), verify.Ram(name + "b.ram")
        s = verify.load_state(a, b)
        pos = b.w(0x800752F0)
        shapes = s.frame(pos)
        # with the normal fade the old picture is gone, so start from black
        screen, console = Screen(True), Screen()
        for shape in reversed(shapes):
            screen.draw(shape)
            console.draw(shape)
        # the display shows VRAM lines 2..509
        mine = screen.p[2:510]
        real = np.asarray(Image.open(name + ".ppm").convert("RGB")).astype(np.int32) >> 3
        lit = (mine.max(2) > 0) | (real.max(2) > 0)
        diff = np.abs(mine - real).max(2)
        same, close = (diff[lit] == 0).mean(), (diff[lit] <= 2).mean()
        worst = min(worst, close)
        print("%4d    %5d      %6.1f%%      %6.1f%%                 %d" % (s.ORDER[pos], pos, 100 * same, 100 * close, lit.sum()))
        rows.append((pos, image(real), image(mine), image(console.p[2:510])))
    # sheet: each effect as a pair, BIOS on the left
    cols, tw, th = 4, 200, 160
    sheet = Image.new("RGB", (cols * (2 * tw + 12) + 4, (len(rows) + cols - 1) // cols * (th + 22) + 4), (70, 70, 70))
    d = ImageDraw.Draw(sheet)
    for i, (pos, real, mine, _) in enumerate(rows):
        x, y = 4 + i % cols * (2 * tw + 12), 4 + i // cols * (th + 22)
        d.text((x + 2, y + 2), "%d  BIOS" % pos, fill=(255, 255, 255))
        d.text((x + tw + 4, y + 2), "model", fill=(255, 255, 255))
        sheet.paste(real.resize((tw, th), Image.BILINEAR), (x, y + 16))
        sheet.paste(mine.resize((tw, th), Image.BILINEAR), (x + tw + 2, y + 16))
    sheet.save(os.path.join(out, "bios-vs-model.png"))
    sheet = Image.new("RGB", (6 * 324, 4 * 264), (70, 70, 70))
    d = ImageDraw.Draw(sheet)
    for i, (pos, _, _, console) in enumerate(rows):
        x, y = i % 6 * 324 + 2, i // 6 * 264 + 2
        d.text((x + 2, y + 2), str(pos), fill=(255, 255, 255))
        sheet.paste(console.resize((320, 246), Image.BILINEAR), (x, y + 16))
    sheet.save(os.path.join(out, "as-on-a-console.png"))
    print("sheet: %s   lowest 'close' score: %.1f%%" % (os.path.join(out, "bios-vs-model.png"), 100 * worst))


if __name__ == "__main__":
    main()
