"""SoundScope reference model: what each of the 24 effects draws for one frame.

Written from the analysis in ../EFFECTS.md and checked shape by shape against the BIOS
(verify.py). It is meant to be read and ported, not to be fast.

frame() returns the shapes in the order they are ADDED. The BIOS puts each new shape at the
front of the GPU's list, so they are DRAWN in the opposite order: last added, first drawn.

A shape is (code, [(colour, x, y), ...]). colour is (r, g, b), or None where a flat shape
repeats the first one. code is the GP0 command:
  0x40/42 flat line   0x50/52 shaded line   0x28/2A flat quad
  0x30/32 shaded triangle   0x38/3A shaded quad      (second value = semi-transparent)
("mode", n) sets how semi-transparent shapes mix with the picture behind them:
  0 = half + half   1 = add   2 = subtract   3 = add a quarter
Quads are two triangles: corners 1-2-3 and 2-3-4.

All the arithmetic is 32-bit integer, as on the console, and it can overflow (see i32).
Angles: 4096 = full circle. Sine and cosine: 4096 = 1.0.
"""
import math


def i32(x):
    """Wrap to a signed 32-bit integer."""
    x &= 0xFFFFFFFF
    return x - 0x100000000 if x & 0x80000000 else x


def cdiv(a, b):
    """Integer division that rounds toward zero, like the console's."""
    q = abs(a) // abs(b)
    return q if (a >= 0) == (b >= 0) else -q


def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


# --- maths -------------------------------------------------------------------------------
QUARTER = [math.floor(4096 * math.sin(math.pi / 2 * i / 1024) + 0.5) for i in range(1024)]


def rsin(a):
    if a < 0:
        return -rsin(-a)
    a &= 0xFFF
    if a < 0x400:
        return QUARTER[a]
    if a < 0x800:
        return QUARTER[0x7FF - a]
    if a < 0xC00:
        return -QUARTER[a - 0x800]
    return -QUARTER[0xFFF - a]


def rcos(a):
    a = abs(a) & 0xFFF
    if a < 0x400:
        return QUARTER[0x3FF - a]
    if a < 0x800:
        return -QUARTER[a - 0x400]
    if a < 0xC00:
        return -QUARTER[0xBFF - a]
    return QUARTER[a - 0xC00]


def _sqrt_core(a):
    """Hyperbolic CORDIC, steps 1..6 with step 4 done twice."""
    x, y = i32(a + 0x5D50AD), i32(a - 0x5D50AD)
    for i in (1, 2, 3, 4, 4, 5, 6):
        if y >= 0:
            x, y = i32(x - (y >> i)), i32(y - (x >> i))
        else:
            x, y = i32(x + (y >> i)), i32(y + (x >> i))
    return x


def sqrt12(a):
    """About 64 * sqrt(a): the square root of a number with 12 fraction bits."""
    a = i32(a)
    if a == 0:
        return 0
    u = a if a >= 0 else ~a
    lead = 32 - u.bit_length()  # leading zeros (leading ones if negative)
    v = 8 - lead
    if v >= 0:
        s = v >> 1
        a >>= 2 * s
    else:
        s = (v >> 1) + 1
        a = i32(a << (-2 * s)) if s < 0 else a >> (2 * s)
    s -= 6
    r = _sqrt_core(a)
    return i32(r << s) if s >= 0 else r >> -s


def rough_sin(a):
    """The six-step CORDIC sine effect 10 uses, for 0 <= a < 1024. It is poor near zero:
    rough_sin(0) is -56, not 0."""
    x, y = 0x9B7, 0
    for i, turn in enumerate((511, 302, 159, 81, 41, 20)):
        if a >= 0:
            x, y, a = x - (y >> i), y + (x >> i), a - turn
        else:
            x, y, a = x + (y >> i), y - (x >> i), a + turn
    return y + ((a * x) >> 12)


def half_turn(x, y):
    """What is left of the BIOS's angle of (x, y) after it is shifted right by 12:
    -1 for a negative angle, otherwise 0."""
    return -1 if y < 0 and not (x > 0 and -y * 4096 // x < 4) else 0


# --- colour ------------------------------------------------------------------------------
class Hsv:
    """Hue 0..255, saturation and value 0..255."""

    def __init__(self, rgb=(0, 0, 0)):
        r, g, b = rgb
        hi, lo = max(r, g, b), min(r, g, b)
        self.v = hi
        self.s = min(255, cdiv((hi - lo) * 256, hi)) if hi else 0
        self.h = 0
        if self.s:
            def part(c):
                return cdiv(cdiv((hi - c) * 256, 6), hi - lo)
            if r == hi:
                self.h = part(b) - part(g)
            elif g == hi:
                self.h = part(r) - part(b) + 85
            else:
                self.h = part(g) - part(r) + 170
            if self.h < 0:
                self.h += 256

    def rgb(self):
        """Convert, and wrap the stored hue to 0..255 as the BIOS does."""
        v, s = self.v, self.s
        if s == 0:
            return (v, v, v)
        self.h = h = self.h & 0xFF
        top = (v << 16) // 6
        rise = cdiv(0x10000 - s * 256, 6)
        low = v * rise
        k = h // 6 * 6
        if k < 43:
            r, g, b = top, v * (rise + s * h), low
        elif k < 86:
            r, g, b = v * (0x2AAA - s * (h - 42)), top, low
        elif k < 129:
            r, g, b = low, top, v * (rise + s * (h - 85))
        elif k < 171:
            r, g, b = low, v * (0x2AAA - s * (h - 128)), top
        elif k < 214:
            r, g, b = v * (rise + s * (h - 170)), low, top
        else:
            r, g, b = top, low, v * (0x2AAA - s * (h - 213))
        return tuple(clamp(cdiv(c * 6, 65536), 0, 255) for c in (r, g, b))


RED, YELLOW, ORANGE = (255, 0, 0), (255, 255, 0), (255, 128, 0)
GOLD, DARK_RED, DARKER_RED, AMBER = (255, 192, 0), (160, 0, 0), (128, 0, 0), (255, 224, 0)
BLACK, WHITE = (0, 0, 0), (255, 255, 255)
BLUE = (0, 32, 255)


def rotate(rgb, turn):
    c = Hsv(rgb)
    c.h += turn
    return c.rgb()


def plus20(rgb):
    return tuple(min(255, x + 20) for x in rgb)


# --- the model ---------------------------------------------------------------------------
class Scope:
    """Everything that lasts from one frame to the next.

    tables: edges (65 numbers), weights (64) and curve (1024), see EFFECTS.md.
    """
    ORDER = [0, 1, 4, 9, 2, 5, 3, 6, 7, 8, 15, 11, 10, 16, 23, 13, 12, 17, 18, 19, 20, 14, 21, 22]
    SPEED = {"pal": [1, 2, 3, 4, 5, 10, 15, 25, 50], "ntsc": [1, 2, 4, 6, 12, 15, 20, 30, 60]}
    SPLITS, GROUP_WEIGHTS = [1, 3, 7, 15, 31, 63], [32, 16, 8, 4, 2, 1]

    def __init__(self, tables, video="pal"):
        self.t = tables
        self.video = video
        self.height = 512 if video == "pal" else 480
        self.mid = self.height >> 1
        self.gain, self.level = 256, 100      # X + Up/Down (16..768); fade-in 0..100
        self.hue, self.fade = 0, 0xFF00       # Square adds 0x400; Triangle sets 0x800
        self.speed, self.frame_no = 0, 0
        self.col = [BLACK] * 7
        self.peaks = [0] * 64
        self.ring_turn, self.ring_now, self.ring_wave = 0, 0, [[0] * 512 for _ in range(3)]
        self.pen = None                       # effect 19: dict(x, y, path=[(dir, length), ...])
        self.pen_crossings = 0                # zero crossings seen in the last frame
        self.tunnel_hold = 0                  # effect 20
        self.cone_angle, self.cone_turn = [0] * 6, 0
        self.sweep, self.sweep_hold = 0, 0
        self.overflows = 0                    # FFT products that did not fit in 32 bits
        self.marks_for, self.marks_out = 0, 1 # frames left to show the marks; 1 = turned up, -1 = down

    # --- sound
    def load_sound(self, raw_l, raw_r):
        """512 samples a side, signed 16-bit, straight from the CD."""
        self.raw_l, self.raw_r = raw_l, raw_r
        k = cdiv(self.gain * self.level, 100)
        self.L = [(s * k) >> 8 for s in raw_l]
        self.R = [(s * k) >> 8 for s in raw_r]
        self.S = [a + b for a, b in zip(self.L, self.R)]

    def fft(self):
        """256-point FFT of the first 256 samples, left and right mixed; results >> 7."""
        n = 256
        re, im = [x >> 1 for x in self.S[:n]], [0] * n
        co, si = [rcos(-16 * i) for i in range(n)], [rsin(-16 * i) for i in range(n)]

        def mul(a, b):
            p = a * b
            if p != i32(p):
                self.overflows += 1
            return i32(p)

        half, step = n, 1
        for _ in range(8):
            half >>= 1
            for group in range(step):
                base = group * 2 * half
                for k in range(half):
                    a, b = base + k, base + k + half
                    dr, di = i32(re[a] - re[b]), i32(im[a] - im[b])
                    re[a], im[a] = i32(re[a] + re[b]), i32(im[a] + im[b])
                    c, s = co[k * step], si[k * step]
                    re[b] = i32(mul(dr, c) - mul(di, s)) >> 12
                    im[b] = i32(mul(dr, s) + mul(di, c)) >> 12
            step *= 2
        rev = [int(format(i, "08b")[::-1], 2) for i in range(n)]
        return [re[i] >> 7 for i in rev], [im[i] >> 7 for i in rev]

    def store_band(self, b, magnitude):
        v = min(1023, ((magnitude >> 11) * self.t["weights"][b] & 0xFFFFFFFF) >> 7)
        self.peaks[b] = max(cdiv(self.peaks[b] * 85, 100), self.t["curve"][v])

    def spectrum_linear(self):
        """64 bands = the first 64 FFT bins."""
        re, im = self.fft()
        for b in range(64):
            self.store_band(b, sqrt12(re[b] * re[b] + im[b] * im[b]))

    def spectrum_log(self):
        """64 bands, narrow at the bottom and wide at the top: each is the average
        magnitude between two edges, with straight lines between the FFT bins."""
        re, im = self.fft()

        def mag(n):
            return sqrt12(re[n] * re[n] + im[n] * im[n])

        edges = self.t["edges"]
        prev_edge, bin_no, bin_pos, here, nxt, nxt_pos = edges[0], 0, 0, mag(0), 1, 100
        for b in range(64):
            edge = edges[b + 1]

            def between():
                m = mag(bin_no)
                return m + cdiv(i32((mag(nxt) - m) * (edge - bin_pos)), 100)

            if edge < nxt_pos:
                now = between()
                area = cdiv(i32((here + now) * (edge - prev_edge)), 2)
                here = now
            else:
                area = cdiv(i32((here + mag(nxt)) * (nxt_pos - prev_edge)), 2)
                bin_no, bin_pos = nxt, nxt_pos
                nxt, nxt_pos = nxt + 1, nxt_pos + 100
                while edge >= nxt_pos:
                    here = mag(nxt)
                    area = i32(area + (here + mag(bin_no)) * 50)
                    bin_no, bin_pos = nxt, nxt_pos
                    nxt, nxt_pos = nxt + 1, nxt_pos + 100
                if bin_pos < edge:
                    now = between()
                    area = i32(area + cdiv(i32((now + mag(bin_no)) * (edge - bin_pos)), 2))
                    here = now
            self.store_band(b, cdiv(area, edge - prev_edge))
            prev_edge = edge

    def groups(self):
        """Six frequency groups: bins 0-1, 2-3, 4-7, 8-15, 16-31, 32-63."""
        out, total, g = [], 0, 0
        for b in range(64):
            total += self.peaks[b]
            if b == self.SPLITS[g]:
                out.append(total * self.GROUP_WEIGHTS[g])
                total, g = 0, g + 1
        return out

    # --- colours
    def update_colours(self, e):
        turn, c = self.hue >> 8, self.col
        if e in (0, 10, 11, 13):
            c[0], c[1] = rotate(RED, turn), rotate(YELLOW, turn)
        elif e == 1:
            c[0], c[2] = rotate(RED, turn), rotate(ORANGE, turn)
        elif e in (2, 3, 4, 5, 9):
            c[0], c[3] = rotate(RED, turn), rotate(GOLD, turn)
        elif e in (6, 8):
            c[3] = rotate(GOLD, turn)
        elif e == 7:
            turn2 = (self.hue + 0x400) >> 8
            c[6], c[4], c[5] = rotate(AMBER, turn), rotate(DARK_RED, turn2), rotate(DARKER_RED, turn2)
        elif e in (12, 14):
            c[0], c[1] = plus20(rotate(RED, turn)), plus20(rotate(YELLOW, turn))
        elif e == 15:
            c[0], c[1] = rotate(RED, turn), plus20(rotate(YELLOW, turn))
        elif e in (16, 17, 18):
            h = Hsv(RED)
            h.h += turn
            step = 20
            if e == 18:
                h.s, step = h.s - 20, 10
            for k in range(3 if e == 18 else 6):
                c[k] = h.rgb()
                h.h += step
        elif e in (19, 22, 23):
            h = Hsv(RED)
            h.v, h.h, h.s = 255, h.h + turn, h.s - (20 if e == 23 else 30)
            c[0] = h.rgb()

    # --- one frame
    def frame(self, position):
        """The shapes for the effect at this position (0..23) in the Left/Right order."""
        e = self.ORDER[position]
        self.update_colours(e)
        self.out = []
        self.marks()
        getattr(self, "effect%d" % e)()
        self.frame_no += 1
        return self.out

    def marks(self):
        """A blue line across the middle, and marks at both edges. They are added first, so they end up on top."""
        if not self.marks_for:
            return
        self.marks_for -= 1
        self.flat_line(0, self.mid, 640, self.mid, (0, 128, 255))
        gap = self.gain >> clamp(self.gain.bit_length() - 5, 0, 5)  # about 16 to 31
        for j in range(1, 9):
            at = 2 * j * gap
            if at >= self.mid:
                break
            lit, dark = at + 4 * self.marks_out, at - 4 * self.marks_out
            for way in (1, -1):
                for x in (0, 576):
                    y0, y1 = self.mid + way * lit, self.mid + way * dark
                    self.shaded(0x38, (BLUE, x, y0), (BLUE, x + 64, y0), (BLACK, x, y1), (BLACK, x + 64, y1))

    def line(self, x0, y0, c0, x1, y1, c1, blend=False):
        self.out.append((0x52 if blend else 0x50, [(c0, x0, y0), (c1, x1, y1)]))

    def flat_line(self, x0, y0, x1, y1, c, blend=False):
        self.out.append((0x42 if blend else 0x40, [(c, x0, y0), (None, x1, y1)]))

    def box(self, x0, y0, x1, y1, c, blend=False):
        self.out.append((0x2A if blend else 0x28, [(c, x0, y0), (None, x1, y0), (None, x0, y1), (None, x1, y1)]))

    def shaded(self, code, *corners):
        self.out.append((code, list(corners)))

    def mode(self, n):
        self.out.append(("mode", n))

    def spot(self, r, angle):
        """A point r away from the centre; >> 11 doubles the radius on purpose."""
        return (i32(r * rcos(angle)) >> 11) + 320, (i32(r * rsin(angle)) >> 11) + self.mid

    def effect0(self):  # filled wave
        for i in range(512):
            self.line(64 + i, self.mid, self.col[0], 64 + i, self.mid + clamp(self.S[i] >> 7, -255, 255), self.col[1])

    def effect1(self):  # colour bar: the wave changes the green part
        h = cdiv(self.level * (47 if self.video == "pal" else 40), 100)
        for i in range(512):
            g = clamp((self.S[i] >> 7) + 128, 0, 255)
            self.line(64 + i, self.mid - h, (self.col[0][0], g, self.col[0][2]),
                      64 + i, self.mid + h, (g, self.col[2][1], self.col[2][2]))

    def effect2(self):  # rays from the centre to each left/right point
        for a, b in zip(self.L, self.R):
            self.line(320, self.mid, self.col[0], (a >> 6) + 320, self.mid + (b >> 6), self.col[3])

    def effect3(self):  # the wave wrapped around a disc
        base = cdiv(self.level, 2)
        p = [self.spot((s >> 9) + base, -1024 + 8 * i) for i, s in enumerate(self.S)]
        for i in list(range(1, 512)) + [0]:
            a, b = p[i - 1], p[i]
            self.shaded(0x30, (self.col[0], 320, self.mid), (self.col[3], *a), (self.col[3], *b))

    def effect4(self):  # ribbon between the left and right waves
        for i in range(512):
            self.line(64 + i, self.mid + (self.L[i] >> 7), self.col[0],
                      64 + i, self.mid + (self.R[i] >> 7), self.col[3])

    def effect5(self):  # short diagonal strokes
        for i in range(512):
            y = self.mid + (self.S[i] >> 7)
            self.line(60 + i, y, self.col[3], 68 + i, y + 8, self.col[0])

    def effect6(self):  # thin line
        for i in range(511):
            self.line(64 + i, (self.S[i] >> 7) + self.mid, self.col[3],
                      64 + i, (self.S[i + 1] >> 7) + self.mid, self.col[3])

    def effect7(self):  # mirrored spectrum of overlapping diamonds
        self.spectrum_log()
        for b in range(64):
            h, x = min(255, self.peaks[b] * 2), 64 + 8 * (b + 1)
            self.shaded(0x38, (self.col[5], x, self.mid + h), (self.col[6], x - 18, self.mid),
                        (self.col[6], x + 18, self.mid), (self.col[4], x, self.mid - h))

    def effect8(self):  # left/right line, its green part drops away from the centre
        r, _, b = self.col[3]
        prev = None
        for i in range(512):
            x, y = self.L[i] >> 6, -self.R[i] >> 6
            d = sqrt12((x * x + y * y) * 4096) >> 12
            g = clamp(((256 - d) * 3) >> 2 if i else cdiv((150 - d) * 192, 150), 0, 192)
            now = ((r, g, b), 320 + x, self.mid + y)
            if prev:
                self.shaded(0x50, prev, now)
            prev = now

    def effect9(self):  # filled spectrum
        self.spectrum_log()
        base, c0, c3 = self.mid + (71 if self.video == "pal" else 60), self.col[0], self.col[3]
        for b in range(63):
            h = [min(base, self.peaks[k] * 2) for k in (b, b + 1)]
            x0, x1 = 68 + 8 * b, 76 + 8 * b
            self.shaded(0x38, (c0, x0, base), (c3, x0, base - h[0]), (c0, x1, base), (c3, x1, base - h[1]))
        self.shaded(0x38, (c0, 64, base), (c0, 576, base), (c0, 64, base + 1), (c0, 576, base + 1))

    def effect10(self):  # half-transparent fan through the left/right points
        lim, p = self.mid - 30, []
        for a, b in zip(self.L[:170], self.R[:170]):
            p.append((clamp(a >> 6, -290, 290) + 320, clamp(b >> 6, -lim, lim) + self.mid))
        # Meant to limit the filled area, so the GPU keeps up. In practice it adds up
        # distance * distance * rough_sin(d), and d is not a real angle: see half_turn, and
        # each step keeps the difference d instead of the angle.
        area, far, d = 0, 0, 0
        for i, (px, py) in enumerate(p):
            x, y = px - 320, py - self.mid
            last_far, far, now = far, sqrt12(x * x + y * y) >> 6, half_turn(x, y)
            if i == 0:
                d = now
                continue
            d = abs(d - now)
            area = i32(area + abs(i32(i32(last_far * far) * rough_sin(d))))
            if area > 0x11170000:
                break
            self.shaded(0x32, (self.col[0], 320, self.mid), (self.col[1], *p[i - 1]), (self.col[1], px, py))
        self.mode(0)

    def effect11(self):  # glowing vertical wave, with a second wave in white dots
        for y in range(self.height):
            s = self.S[y]
            x = (s >> 7) + 320
            self.flat_line((s >> 9) + 320, y, (s >> 9) + 320, y, WHITE)
            self.line(x - 100, y, BLACK, x, y, self.col[1], True)
            self.line(x, y, self.col[1], x + 100, y, BLACK, True)
        self.mode(1)

    def effect12(self):  # glowing band along the left/right shape
        def pair(i):
            x, y = self.L[i] >> 6, -self.R[i] >> 6
            return ((BLACK, cdiv(x * 210, 256) + 320, self.mid + cdiv(y * 210, 256)),
                    (self.col[0], x + 320, self.mid + y))
        for i in range(1, 256):
            self.shaded(0x3A, *pair(i - 1), *pair(i))
        self.mode(1)

    def effect13(self):  # two vertical waves, pushed apart by the volume
        h, c = self.height, self.col[1]
        away = sum(abs(a) + abs(b) for a, b in zip(self.L[:h], self.R[:h])) >> 14
        for y in range(h):
            xl, xr = (self.L[y] >> 6) - away + 320, (self.R[y] >> 6) + away + 320
            for x in ((xl, xr) if y & 1 else (xr, xl)):
                self.line(x - 100, y, BLACK, x, y, c)
                self.line(x, y, c, x + 100, y, BLACK)
        self.mode(0)

    def effect14(self):  # squares along the left/right shape, bigger further out
        c0, c1 = self.col[:2]
        for a, b in zip(self.L, self.R):
            x, y = a >> 6, b >> 6
            r = (sqrt12(x * x + y * y) >> 10) or 1
            x, y = x + 320, y + self.mid
            self.shaded(0x3A, (c0, x - r, y - r), (c1, x + r, y - r), (c0, x - r, y + r), (c1, x + r, y + r))
        self.mode(1)

    def cells(self, across, rows, shift, full, pad, blend):
        """Count the samples in each cell; more samples make a brighter cell."""
        tall = cdiv(self.height + rows - 1, rows)
        half, middle = cdiv(tall, 2), rows // 2
        usable = 2 * middle  # 14 of the 15 rows, or all 30
        for col in range(512 // across):
            count = [0] * rows
            for s in self.S[col * across:(col + 1) * across]:
                k = cdiv(-s, 1 << shift) + middle
                if 0 <= k < usable:
                    count[k] += 1
            for k, n in enumerate(count):
                if n:
                    lit = min(n * 4, full)
                    c = tuple(cdiv(v * lit, full) for v in self.col[0])
                    x, y = 64 + col * across, self.mid - (k - middle) * tall
                    if pad:
                        self.box(x - 10, y - 10 - half, x + across + 10, y + half + 10, c, blend)
                    else:
                        self.box(x, y - half, x + across, y - half + tall, c, blend)

    def effect15(self):  # thick wave over a grid of cells
        for i in range(512):
            y = (self.S[i] >> 7) + self.mid
            self.box(i + 56, y - 8, i + 72, y + 8, self.col[1], True)
        self.cells(32, 15, 12, 32, False, False)
        self.mode(1)

    def effect23(self):  # finer grid of overlapping cells
        self.cells(16, 30, 11, 16, True, True)
        self.mode(3)

    def effect16(self):  # six bars sharing 512 pixels
        self.spectrum_linear()
        g, half_h = self.groups(), 0
        total = sum(g)
        if total:
            half_h = min(240, total >> 5)
        else:
            g, total = [1] * 6, 6
        x, top, bottom = 64, self.mid - half_h, self.mid + half_h
        for k in range(6):
            w, c = cdiv(g[k] * 512, total), self.col[k]
            m = x + cdiv(w, 2)
            self.shaded(0x38, (BLACK, x, top), (c, m, top), (BLACK, x, bottom), (c, m, bottom))
            self.shaded(0x38, (c, m, top), (BLACK, x + w, top), (c, m, bottom), (BLACK, x + w, bottom))
            x += w

    def effect17(self):  # rows of triangles, upright above and mirrored below
        self.spectrum_linear()
        g = self.groups()
        widths, gaps = [120, 100, 80, 60, 40, 20], [400, 300, 200, 100, 50, 32]
        for k in range(5, -1, -1):
            w, gap, c = widths[k], gaps[k], self.col[k]
            h, x = clamp(g[k] >> 3, 1, 240), (g[k] >> 4) % gap
            for _ in range((gap + 511) // gap):
                for px, py in (((x, x + w, x + w // 2), self.mid - h),
                               ((640 - x, 640 - (x + w), 640 - (x + w // 2)), self.mid + h)):
                    self.shaded(0x32, (BLACK, px[0], self.mid), (BLACK, px[1], self.mid), (c, px[2], py))
                x += gap
        self.mode(1)

    def effect18(self):  # three rings: the wave now, and two earlier ones
        self.ring_wave[self.ring_now] = [s >> 9 for s in self.S]
        for k, (size, turn, dot) in enumerate(((70, 0, 10), (45, -256, 5), (20, -512, 2))):
            wave, base = self.ring_wave[(self.ring_now + k) % 3], cdiv(self.level * size, 100)
            for i in range(512):
                x, y = self.spot(wave[i] + base, 8 * i + self.ring_turn + turn)
                self.box(x - dot, y - dot, x + dot, y + dot, self.col[k], True)
        self.mode(1)
        self.ring_turn += 8
        if self.frame_no % self.SPEED[self.video][self.speed] == 0:
            self.ring_now = (self.ring_now + 2) % 3

    def effect19(self):  # a pen that follows a random path; the wave shakes it sideways
        x, y, path = self.pen["x"], self.pen["y"], self.pen["path"]
        n = seg = gone = made = crossings = 0
        sign, d = -1, path[0][0]
        while True:
            s = 1 if self.raw_l[n] + self.raw_r[n] >= 0 else -1
            crossings += s != sign
            sign, shake = s, self.S[n] >> 10
            px, py = (x + shake, y) if d < 2 else (x, y + shake)
            if -11 <= x <= 650 and -11 <= y < self.height + 11:
                self.box(px - 11, py - 11, px + 11, py + 11, self.col[0], True)
                made += 1
            # direction 0 = down, 1 = up, 2 = right, 3 = left
            if d < 2:
                y += 4 if d == 0 else -4
                gone, tip_x, tip_y = gone + 3, x + shake, y
            else:
                x += 4 if d == 2 else -4
                gone, tip_x, tip_y = gone + 4, x, y + shake
            if made >= 0x6F0:
                break
            n = (n + 1) % 512
            if gone >= path[seg][1]:
                seg, gone = seg + 1, 0
                d = path[seg][0]
                if d == -1:
                    break
                # start the next stretch where the shaken pen is, so the corner joins up
                shake = self.S[n] >> 10
                x, y = (tip_x - shake, tip_y) if d < 2 else (tip_x, tip_y - shake)
        self.pen_crossings = crossings
        self.mode(1)

    def effect20(self):  # rainbow tunnel, left and right mirrored
        tint = Hsv(RED)
        tint.h += self.hue >> 8
        half = self.height // 2
        energy = sum(abs(a + b) for a, b in zip(self.raw_l[:half], self.raw_r[:half]))
        if energy < self.tunnel_hold:
            glow, self.tunnel_hold = self.tunnel_hold >> 14, i32(self.tunnel_hold * 250) >> 8
        else:
            glow, self.tunnel_hold = energy >> 14, energy
        glow = min(glow, 200)
        wide, nxt, k, c = abs(self.S[0] >> 8), abs(self.S[1] >> 8), 1, BLACK
        for y in range(self.height + 8):
            if y & 15 == 0:
                wide, nxt, k = nxt, abs(self.S[k] >> 8), k + 1
            edge, row = wide + cdiv((nxt - wide) * (y & 15), 16), y - 8
            self.flat_line(320 - edge, y, 320 - edge, y, WHITE)
            self.flat_line(320 + edge, y, 320 + edge, y, WHITE)
            if y & 7 == 0:
                tint.h -= 1
                c = tint.rgb()
            self.line(320 - glow - wide, row, BLACK, 320 - wide, row, c, True)
            self.line(320 + wide, row, c, 320 + wide + glow, row, BLACK, True)
            self.flat_line(321 - wide, row, 319 + wide, row, c, True)
        self.mode(1)

    def effect21(self):  # six spinning cones in a turning row
        self.spectrum_linear()
        g, blend = self.groups(), 0x32 if self.fade != 0xFF00 else 0x30
        total = sum(g)
        if not total:
            g, total = [1] * 6, 6
        span = min(total >> 3, 1280)
        x, way = cdiv(640 - span, 2), 1
        for k in range(6):
            r = cdiv(i32(span * g[k]), total) >> 1
            if r:
                tint = Hsv(RED)
                tint.h += (self.hue >> 8) + 20 * k
                before, full = tint.rgb(), tint.v
                self.cone_angle[k] += cdiv(way * 2000, r)
                a = self.cone_angle[k] + self.cone_turn
                x += r
                cx = ((x - 320) * rcos(self.cone_turn) >> 12) + 320
                cy = ((x - 320) * rsin(self.cone_turn) >> 12) + self.mid
                way = -way

                def rim(angle):
                    return cx + (r * rcos(angle) >> 12), cy + (r * rsin(angle) >> 12)

                last = rim(a)
                for j in range(1, 33):
                    tint.v = cdiv(full * abs(16 - j), 16)
                    now, p = tint.rgb(), rim(a + 128 * j)
                    self.shaded(blend, (now, cx, cy), (before, *last), (now, *p))
                    before, last = now, p
                x += r
        self.cone_turn += 8
        self.mode(1 if self.fade >= 0x2000 else 3)

    def effect22(self):  # radar: the wave around a circle, with a turning sweep
        wave = [s >> 9 for s in self.S]
        low, size = 20 - min(wave), max(wave) - min(wave) + 20
        if size < self.sweep_hold:
            size = cdiv(self.sweep_hold * 252, 256)
        self.sweep_hold = size
        reach = min(size + 4, 200)
        tint = Hsv(self.col[0])
        for i in range(512):
            x, y = self.spot(wave[i] + low, 8 * i)
            tint.v = ((200 * i >> 9) + 200 - cdiv(self.sweep % 4096 * 200, 4096)) % 200
            self.box(x - 4, y - 4, x + 4, y + 4, tint.rgb(), True)
        step = 64 if self.fade >= 0x2000 else 128
        tint = Hsv(self.col[0])
        tint.v = 0
        before, inner, outer = tint.rgb(), self.spot(16, self.sweep), self.spot(reach, self.sweep)
        for j in range(1, 33):
            a = self.sweep + 128 * j
            tint.v = cdiv(step * j, 32)
            now, inner2, outer2 = tint.rgb(), self.spot(16, a), self.spot(reach, a)
            self.shaded(0x3A, (before, *inner), (before, *outer), (now, *inner2), (now, *outer2))
            before, inner, outer = now, inner2, outer2
        self.mode(1 if self.fade >= 0x2000 else 3)
        self.sweep += 50
