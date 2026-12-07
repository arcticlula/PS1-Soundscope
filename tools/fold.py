"""Turn R3000 code from a PS1 RAM dump into compact pseudo-C.

Usage: python3 -I fold.py <ram.bin> [-n names.txt] <function address> ...

Straight-line code is folded into expressions: loads stay in order with stores and calls,
registers that are still needed at the end of a block are written out, the rest disappear.
Control flow is left as labels and gotos. Notation:
  [addr]  32-bit    [addr].h / .hu  16-bit signed / unsigned    [addr].b / .bu  8-bit
  mulhi(a, b)  upper half of the 64-bit product
names.txt holds lines of "<hex address> <name>" for functions and variables.
"""
import struct
import sys

REG = ("zero at v0 v1 a0 a1 a2 a3 t0 t1 t2 t3 t4 t5 t6 t7 "
       "s0 s1 s2 s3 s4 s5 s6 s7 t8 t9 k0 k1 gp sp fp ra").split()
CALLER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 24, 25, 31]
M32 = 0xFFFFFFFF
HI, LO = 32, 33
GTE = {0x01: "RTPS", 0x06: "NCLIP", 0x0C: "OP", 0x10: "DPCS", 0x11: "INTPL", 0x12: "MVMVA", 0x13: "NCDS", 0x14: "CDP",
       0x16: "NCDT", 0x1B: "NCCS", 0x1C: "CC", 0x1E: "NCS", 0x20: "NCT", 0x28: "SQR", 0x29: "DCPL", 0x2A: "DPCT",
       0x2D: "AVSZ3", 0x2E: "AVSZ4", 0x30: "RTPT", 0x3D: "GPF", 0x3E: "GPL", 0x3F: "NCCT"}


def s16(x):
    return x - 0x10000 if x & 0x8000 else x


def s32(x):
    return x - 0x100000000 if x & 0x80000000 else x


def C(v):
    return ("c", v & M32)


def size(e):
    return 1 + sum(size(x) for x in e[1:] if isinstance(x, tuple))


def has_load(e):
    return e[0] == "ld" or any(has_load(x) for x in e[1:] if isinstance(x, tuple))


def regs_in(e, out=None):
    out = set() if out is None else out
    if e[0] == "r":
        out.add(e[1])
    for x in e[1:]:
        if isinstance(x, tuple):
            regs_in(x, out)
    return out


def op(o, a, b):
    """Build a binary expression, folding constants."""
    if a[0] == "c" and b[0] == "c":
        x, y = a[1], b[1]
        r = {"+": x + y, "-": x - y, "&": x & y, "|": x | y, "^": x ^ y, "<<": x << (y & 31), ">>": s32(x) >> (y & 31),
             ">>>": x >> (y & 31), "*": s32(x) * s32(y), "<": int(s32(x) < s32(y)), "<u": int(x < y)}.get(o)
        if r is not None:
            return C(r)
    if o in "+|^" and a[0] == "c" and b[0] != "c":
        a, b = b, a
    if b == C(0) and o in ("+", "-", "|", "^", "<<", ">>", ">>>"):
        return a
    if a == C(0) and o in ("+", "|", "^"):
        return b
    if o == "-" and b[0] == "c":
        o, b = "+", C(-b[1])
    if o == "+" and b[0] == "c" and a[0] == "+" and a[2][0] == "c":
        return op("+", a[1], C(a[2][1] + b[1]))
    if o == "+" and a[0] == "+" and a[2][0] == "c":
        return op("+", op("+", a[1], b), a[2])
    if o == "+" and b[0] == "+" and b[2][0] == "c":
        return op("+", op("+", a, b[1]), b[2])
    if o == "<<" and b[0] == "c":
        return op("*", a, C(1 << b[1])) if b[1] < 16 else ("<<", a, b)
    if o == "*" and a[0] == "c":
        a, b = b, a
    if o == "*" and b[0] == "c" and a[0] == "*" and a[2][0] == "c":
        return op("*", a[1], C(a[2][1] * b[1]))
    # x*k + x, x*k - x: the compiler's way of multiplying by a constant
    if o in "+-":
        ka = (a[1], s32(a[2][1])) if a[0] == "*" and a[2][0] == "c" else (a, 1)
        kb = (b[1], s32(b[2][1])) if b[0] == "*" and b[2][0] == "c" else (b, 1)
        if ka[0] == kb[0] and ka[0][0] != "c" and not (ka[1] == 1 and kb[1] == 1 and o == "-"):
            k = ka[1] + kb[1] if o == "+" else ka[1] - kb[1]
            return C(0) if k == 0 else ka[0] if k == 1 else ("*", ka[0], C(k))
    # (mulhi(x, M) >> s) - (x >> 31): division by a constant
    if o == "-" and b[0] == ">>" and b[2] == C(31):
        x, sh, h = b[1], 0, a
        if h[0] == ">>" and h[2][0] == "c":
            sh, h = h[2][1], h[1]
        m = None
        if h[0] == "mulhi" and h[2][0] == "c" and h[1] == x:
            m = h[2][1]
        elif h[0] == "+" and h[1][0] == "mulhi" and h[2] == x and h[1][1] == x and h[1][2][0] == "c":
            m = h[1][2][1]
        elif h[0] == "+" and h[2][0] == "mulhi" and h[1] == x and h[2][1] == x and h[2][2][0] == "c":
            m = h[2][2][1]
        if m:
            d = (1 << (32 + sh)) / m
            if abs(d - round(d)) < 1e-4 * d:
                return ("/", x, C(round(d)))
    return (o, a, b)


class Function:
    def __init__(self, ram, start, names):
        self.W = struct.unpack("<%dI" % (len(ram) // 4), ram)
        self.start, self.names = start, names
        self.n = 0
        calls = {0x80000000 | (w & 0x3FFFFFF) << 2 for w in self.W[0xC000:0x2C000] if w >> 26 == 3} | set(names)
        self.limit = min([c for c in calls if c > start], default=start + 0x3000)
        self.find_end()
        self.find_blocks()
        self.liveness()

    def w(self, a):
        return self.W[(a & 0x1FFFFF) >> 2]

    @staticmethod
    def target(a, w):
        return a + 4 + 4 * s16(w & 0xFFFF)

    def is_branch(self, w):
        return w >> 26 in (1, 4, 5, 6, 7)

    def find_end(self):
        """Last 'jr ra' that no branch jumps past; also finds switch tables."""
        self.tables = {}
        far, a = self.start, self.start
        while True:
            w = self.w(a)
            if self.is_branch(w):
                far = max(far, self.target(a, w))
            elif w >> 26 == 2:
                t = 0x80000000 | (w & 0x3FFFFFF) << 2
                if self.start <= t < self.limit:
                    far = max(far, t)
            elif w & 0xFC1FFFFF == 8 and w != 0x03E00008:  # jr reg: switch
                ts = self.find_table(a)
                if ts:
                    self.tables[a] = ts
                    far = max([far] + ts)
            if w == 0x03E00008 and (a >= far or a + 8 >= self.limit):
                break
            a += 4
            if a > self.start + 0x6000:
                raise SystemExit("no end found for %08x" % self.start)
        self.end = a + 8

    def find_table(self, a):
        base = None
        hi = {}
        for b in range(a - 48, a, 4):
            w = self.w(b)
            o, rs, rt, im = w >> 26, w >> 21 & 31, w >> 16 & 31, w & 0xFFFF
            if o == 15:
                hi[rt] = im << 16
            elif o == 9 and rs in hi:
                hi[rt] = (hi[rs] + s16(im)) & M32
            elif o == 35 and rs in hi:
                base = (hi[rs] + s16(im)) & M32
            elif o == 0 and w & 63 == 0x21:
                for r in (rs, rt):
                    if r in hi:
                        hi[w >> 11 & 31] = hi[r]
        if base is None or not 0x80000000 <= base < 0x80200000:
            return []
        ts = []
        while len(ts) < 64:
            t = self.w(base + 4 * len(ts))
            if not (t & 3 == 0 and self.start <= t < self.limit):
                break
            ts.append(t)
        return ts

    def skip_div_checks(self):
        """The compiler's divide-by-zero and overflow traps after a div."""
        skip = set()
        for a in range(self.start, self.end, 4):
            w = self.w(a)
            if w & 0xFC00FFFF in (0x1A, 0x1B):
                b = a + 4
                if self.w(b) >> 26 == 5 and self.w(b + 8) & 0xFC00003F == 0xD:
                    skip |= {b, b + 4, b + 8}
                    c = b + 12
                    if self.w(c) == 0x2401FFFF and self.w(c + 20) & 0xFC00003F == 0xD:
                        skip |= set(range(c, c + 24, 4))
        return skip

    def find_blocks(self):
        self.skip = self.skip_div_checks()
        lead = {self.start}
        a = self.start
        while a < self.end:
            w = self.w(a)
            if a not in self.skip:
                if self.is_branch(w):
                    lead |= {self.target(a, w), a + 8}
                elif w >> 26 == 2:
                    lead |= {0x80000000 | (w & 0x3FFFFFF) << 2, a + 8}
                elif w & 0xFC1FFFFF == 8:
                    lead |= {a + 8} | set(self.tables.get(a, []))
            a += 4
        self.lead = sorted(x for x in lead if self.start <= x < self.end)
        self.blocks = {}
        for i, s in enumerate(self.lead):
            e = self.lead[i + 1] if i + 1 < len(self.lead) else self.end
            self.blocks[s] = [x for x in range(s, e, 4) if x not in self.skip]

    def in_order(self, s):
        """The block's instructions in the order they take effect: a call's delay slot
        runs before the call (a branch reads its registers before its delay slot)."""
        ins, out, i = self.blocks[s], [], 0
        while i < len(ins):
            w = self.w(ins[i])
            if (w >> 26 == 3 or w & 0xFC00003F == 9) and i + 1 < len(ins):
                out += [ins[i + 1], ins[i]]
                i += 2
            else:
                out.append(ins[i])
                i += 1
        return out

    def flow(self, s):
        """(terminator address or None, successors)"""
        ins = self.blocks[s]
        nxt = self.lead[self.lead.index(s) + 1] if s != self.lead[-1] else None
        for a in ins[-2:]:
            w = self.w(a)
            if self.is_branch(w):
                t = self.target(a, w)
                always = w >> 16 == 0x1000 or (w >> 26 == 1 and w >> 16 & 31 == 1 and w >> 21 & 31 == 0)
                return a, [t] if always else [t, nxt]
            if w >> 26 == 2:
                return a, [0x80000000 | (w & 0x3FFFFFF) << 2]
            if w & 0xFC1FFFFF == 8:
                return a, self.tables.get(a, [])
        return None, [nxt]

    def usedef(self, a):
        w = self.w(a)
        o, rs, rt, rd, f = w >> 26, w >> 21 & 31, w >> 16 & 31, w >> 11 & 31, w & 63
        if o == 0:
            if f in (0, 2, 3):
                return {rt}, {rd}
            if f in (8,):
                return {rs}, set()
            if f == 9:
                return {rs, 4, 5, 6, 7}, set(CALLER) | {HI, LO}
            if f == 0x10:
                return {HI}, {rd}
            if f == 0x12:
                return {LO}, {rd}
            if f in (0x18, 0x19, 0x1A, 0x1B):
                return {rs, rt}, {HI, LO}
            if f in (0x0C, 0x0D):
                return set(), set()
            return {rs, rt}, {rd}
        if o == 1:
            return {rs}, set()
        if o == 2:
            return set(), set()
        if o == 3:
            return {4, 5, 6, 7}, set(CALLER) | {HI, LO}
        if o in (4, 5):
            return {rs, rt}, set()
        if o in (6, 7):
            return {rs}, set()
        if o in (8, 9, 10, 11, 12, 13, 14):
            return {rs}, {rt}
        if o == 15:
            return set(), {rt}
        if o == 0x12:
            return (set(), {rt}) if not rs & 0x10 and rs in (0, 2) else ({rt}, set()) if rs in (4, 6) else (set(), set())
        if o in (0x22, 0x26):
            return {rs, rt}, {rt}
        if 0x20 <= o <= 0x25:
            return {rs}, {rt}
        if o in (0x28, 0x29, 0x2A, 0x2B, 0x2E):
            return {rs, rt}, set()
        return {rs}, set()

    def liveness(self):
        use, dfn, succ = {}, {}, {}
        for s, ins in self.blocks.items():
            u, d = set(), set()
            for a in self.in_order(s):
                x, y = self.usedef(a)
                u |= x - d
                d |= y
            t, sc = self.flow(s)
            if not sc or sc == [None]:
                u |= {2} - d
            use[s], dfn[s], succ[s] = u, d, [x for x in sc if x in self.blocks]
        self.livein = {s: set() for s in self.blocks}
        self.liveout = {s: set() for s in self.blocks}
        changed = True
        while changed:
            changed = False
            for s in reversed(self.lead):
                o = set().union(*[self.livein[t] for t in succ[s]]) if succ[s] else set()
                i = use[s] | (o - dfn[s])
                if o != self.liveout[s] or i != self.livein[s]:
                    self.liveout[s], self.livein[s], changed = o, i, True

    # --- printing
    def sym(self, v):
        if v in self.names:
            return self.names[v]
        if 0x80000000 <= v < 0x80200000:
            return "0x%08X" % v
        x = s32(v)
        return str(x) if -1024 < x < 1024 else "0x%X" % v if x > 0 else "-0x%X" % -x

    def addr(self, e):
        if e[0] == "c" and e[1] in self.names:
            return self.names[e[1]]
        return "[%s]" % self.show(e)

    def test(self, o, a, b):
        """Text of a branch condition; (x < y) != 0 becomes x < y."""
        if b == C(0) and a[0] in ("<", "<u") and o in ("==", "!="):
            return "%s %s %s" % (self.show(a[1], False), a[0] if o == "!=" else a[0].replace("<", ">="), self.show(a[2], False))
        return "%s %s %s" % (self.show(a, False), o, self.show(b, False))

    def show(self, e, top=True):
        k = e[0]
        if k == "c":
            return self.sym(e[1])
        if k == "r":
            return e[1] if isinstance(e[1], str) else REG[e[1]] if e[1] < 32 else ("hi", "lo")[e[1] - 32]
        if k == "gone":
            return e[1] + "?"
        if k == "ld":
            return self.addr(e[2]) + {"w": "", "h": ".h", "hu": ".hu", "b": ".b", "bu": ".bu"}.get(e[1], "." + e[1])
        if k in ("mulhi", "mulhiu"):
            return "%s(%s, %s)" % (k, self.show(e[1]), self.show(e[2]))
        if k == "gte":
            return "gte%s" % e[1]
        if k == "~":
            return "~(%s)" % self.show(e[1])
        if k == "+" and e[2][0] == "c" and s32(e[2][1]) < 0 and e[2][1] < 0x80000000 + 0x7FFFFFFF and not 0x80000000 <= e[2][1] < 0x80200000:
            t = "%s - %s" % (self.show(e[1], False), self.sym(-s32(e[2][1]) & M32))
        else:
            t = "%s %s %s" % (self.show(e[1], False), k, self.show(e[2], False))
        return t if top else "(" + t + ")"

    def block(self, s):
        out, pos, ins, order = [], [0], self.blocks[s], self.in_order(s)
        R = {i: ("r", i) for i in range(34)}
        R[0] = C(0)
        touched = set()

        def keep(e, what="m"):
            self.n += 1
            v = "%s%d" % (what, self.n)
            out.append("%s = %s" % (v, self.show(e)))
            return ("r", v)

        def needed(r):
            for b in order[order.index(pos[0]) + 1:]:
                u, d = self.usedef(b)
                if r in u:
                    return True
                if r in d:
                    return False
            return r in self.liveout[s]

        def settle():
            """Pin pending loads before something that may change memory."""
            memo = {}
            for r in range(1, 34):
                if has_load(R[r]) and needed(r):
                    if R[r] not in memo:
                        memo[R[r]] = keep(R[r])
                    R[r] = memo[R[r]]

        def put(r, e):
            if r == 0:
                return
            if size(e) > 24:
                e = keep(e)
            R[r] = e
            touched.add(r)

        def step(a):
            pos[0] = a
            w = self.w(a)
            o, rs, rt, rd, sh, f, im = w >> 26, w >> 21 & 31, w >> 16 & 31, w >> 11 & 31, w >> 6 & 31, w & 63, w & 0xFFFF
            if w == 0:
                return
            if o == 0:
                A, B = R[rs], R[rt]
                two = {0x20: "+", 0x21: "+", 0x22: "-", 0x23: "-", 0x24: "&", 0x25: "|", 0x26: "^", 0x2A: "<", 0x2B: "<u"}
                if f in (0, 2, 3):
                    put(rd, op({0: "<<", 2: ">>>", 3: ">>"}[f], B, C(sh)))
                elif f in (4, 6, 7):
                    put(rd, op({4: "<<", 6: ">>>", 7: ">>"}[f], B, A))
                elif f in two:
                    put(rd, op(two[f], A, B))
                elif f == 0x27:
                    put(rd, ("~", op("|", A, B)))
                elif f in (0x18, 0x19):
                    if A[0] == "c":
                        A, B = B, A
                    R[LO], R[HI] = op("*", A, B), ("mulhi" if f == 0x18 else "mulhiu", A, B)
                    touched.update((HI, LO))
                elif f in (0x1A, 0x1B):
                    R[LO], R[HI] = ("/", A, B), ("%", A, B)
                    touched.update((HI, LO))
                elif f == 0x10:
                    put(rd, R[HI])
                elif f == 0x12:
                    put(rd, R[LO])
                elif f == 9:
                    call("(*%s)" % self.show(A, False))
                elif f == 0xC:
                    settle()
                    out.append("syscall(a0 = %s)" % self.show(R[4]))
                elif f == 0xD:
                    out.append("trap")
                else:
                    out.append("?? %08x" % w)
            elif o == 3:
                t = 0x80000000 | (w & 0x3FFFFFF) << 2
                call(self.names.get(t, "f_%08X" % t))
            elif o in (8, 9) and rt == rs == 29:
                return
            elif o in (8, 9):
                put(rt, op("+", R[rs], C(s16(im))))
            elif o in (10, 11):
                put(rt, op("<" if o == 10 else "<u", R[rs], C(s16(im))))
            elif o in (12, 13, 14):
                put(rt, op({12: "&", 13: "|", 14: "^"}[o], R[rs], C(im)))
            elif o == 15:
                put(rt, C(im << 16))
            elif o in (0x20, 0x21, 0x23, 0x24, 0x25):
                put(rt, ("ld", {0x20: "b", 0x21: "h", 0x23: "w", 0x24: "bu", 0x25: "hu"}[o], op("+", R[rs], C(s16(im)))))
            elif o in (0x22, 0x26):
                if o == 0x26:  # lwr holds the base address of the lwl/lwr pair
                    put(rt, ("ld", "unaligned", op("+", R[rs], C(s16(im)))))
            elif o in (0x28, 0x29, 0x2B, 0x2E, 0x2A):
                if s == self.start and rs == 29 and (16 <= rt <= 23 or rt in (30, 31)) and R[rt] == ("r", rt):
                    return  # saving a register (only in the first block: later it is a real store)
                if o == 0x2A:
                    return
                settle()
                A, V = op("+", R[rs], C(s16(im))), R[rt]
                ty = {0x28: ".b", 0x29: ".h", 0x2B: "", 0x2E: ".unaligned"}[o]
                out.append("%s%s = %s" % (self.addr(A), ty, self.show(V)))
            elif o == 0x12:
                if rs & 0x10:
                    settle()
                    out.append("GTE %s (%07x)" % (GTE.get(w & 63, "?"), w & 0x1FFFFFF))
                elif rs in (0, 2):
                    settle()
                    put(rt, keep(("gte", (".d%d" if rs == 0 else ".c%d") % rd)))
                elif rs in (4, 6):
                    out.append("gte%s = %s" % ((".d%d" if rs == 4 else ".c%d") % rd, self.show(R[rt])))
            elif o == 0x32:
                out.append("gte.d%d = %s" % (rt, self.show(("ld", "w", op("+", R[rs], C(s16(im)))))))
            elif o == 0x3A:
                settle()
                out.append("%s = gte.d%d" % (self.addr(op("+", R[rs], C(s16(im)))), rt))
            else:
                out.append("?? %08x" % w)

        def call(name):
            # delay slot has already run
            args = [self.show(R[r]) for r in (4, 5, 6, 7)]
            n = max([i + 1 for i, r in enumerate((4, 5, 6, 7)) if R[r] != ("r", r) and R[r][0] != "gone"] or [0])
            settle()
            self.n += 1
            v = "r%d" % self.n
            out.append("%s = %s(%s)" % (v, name, ", ".join(args[:n])))
            for r in CALLER:
                R[r] = ("gone", REG[r])
                touched.add(r)
            R[2] = ("r", v)

        term, succ = self.flow(s)
        i, cond = 0, None
        while i < len(ins):
            a = ins[i]
            w = self.w(a)
            if a == term:
                o, rs, rt = w >> 26, w >> 21 & 31, w >> 16 & 31
                A, B = R[rs], R[rt]
                if o == 4:
                    cond = "" if rs == rt else self.test("==", A, B)
                elif o == 5:
                    cond = self.test("!=", A, B)
                elif o == 6:
                    cond = "%s <= 0" % self.show(A, False)
                elif o == 7:
                    cond = "%s > 0" % self.show(A, False)
                elif o == 1:
                    cond = "" if rs == 0 else "%s %s 0" % (self.show(A, False), ">=" if rt & 1 else "<")
                elif o == 2:
                    cond = ""
                elif w == 0x03E00008:
                    cond = "return"
                else:
                    cond = "switch " + self.show(A)
                if i + 1 < len(ins):
                    step(ins[i + 1])
                break
            if w >> 26 == 3 or w & 0xFC00003F == 9:
                if i + 1 < len(ins):
                    step(ins[i + 1])
                step(a)
                i += 2
                continue
            step(a)
            i += 1

        # write out the registers that later blocks read
        todo = [(r, R[r]) for r in sorted(touched & self.liveout[s]) if R[r] != ("r", r) and R[r][0] != "gone" and r != 29]
        names = {r for r, _ in todo}
        tail, pending = [], list(todo)
        while pending:
            for k, (r, e) in enumerate(pending):
                if all(r not in regs_in(e2) for r2, e2 in pending if r2 != r):
                    tail.append("%s = %s" % (REG[r] if r < 32 else ("hi", "lo")[r - 32], self.show(e)))
                    pending.pop(k)
                    break
            else:
                r, e = pending[0]
                v = "old_" + REG[r]
                tail.insert(0, "%s = %s" % (v, REG[r]))

                def sub(x):
                    if x == ("r", r):
                        return ("r", v)
                    return (x[0],) + tuple(sub(y) if isinstance(y, tuple) else y for y in x[1:])
                pending = [(r2, sub(e2) if r2 != r else e2) for r2, e2 in pending]
        if cond and cond not in ("return",) and not cond.startswith("switch") and names:
            # the condition uses the values from before these writes
            used = any(n in cond.replace("(", " ").replace(")", " ").replace("[", " ").replace("]", " ").split()
                       for n in (REG[r] for r in names if r < 32))
            if used:
                out.append("c = %s" % cond)
                cond = "c"
        out += tail
        if cond is not None:
            if cond == "return":
                out.append("return %s" % (self.show(R[2]) if R[2] != ("r", 2) and R[2][0] != "gone" else "v0"))
            elif cond.startswith("switch"):
                out.append("%s: %s" % (cond, " ".join("L%04X" % (t & 0xFFFF) for t in succ)))
            elif cond == "":
                out.append("goto L%04X" % (succ[0] & 0xFFFF))
            else:
                out.append("if (%s) goto L%04X" % (cond, succ[0] & 0xFFFF))
        return out

    def dump(self):
        print("\n%s  // %08X-%08X, %d instructions" % (self.names.get(self.start, "f_%08X" % self.start),
                                                      self.start, self.end, (self.end - self.start) // 4))
        targets = set()
        for s in self.lead:
            _, sc = self.flow(s)
            i = self.lead.index(s)
            nxt = self.lead[i + 1] if i + 1 < len(self.lead) else None
            targets |= {t for t in sc if t is not None and (t != nxt or len(sc) > 1)}
        for s in self.lead:
            if s in targets:
                print("L%04X:" % (s & 0xFFFF))
            for line in self.block(s):
                print("    " + line)


def main():
    args = sys.argv[1:]
    ram = open(args.pop(0), "rb").read()
    names = {}
    if args and args[0] == "-n":
        for line in open(args[1]):
            p = line.split("#")[0].split()
            if len(p) >= 2:
                names[int(p[0], 16)] = p[1]
        args = args[2:]
    for a in args:
        Function(ram, int(a, 16), names).dump()


if __name__ == "__main__":
    main()
