/*
 * Draws shapes into a band the way the PS1's graphics chip does: 5 bits a colour, 4 x 4 dithering
 * on shaded shapes and lines, and its ways of mixing. Edges and rounding follow Mednafen, an
 * accurate PS1 emulator. Colours are worked out with 12 bits after the point.
 */
#include <stdlib.h>
#include <string.h>
#include "vis_internal.h"

#define MAX_WIDTH  1024   /* the chip skips shapes this wide or tall */
#define MAX_HEIGHT 512
#define HALF_STEP  2048   /* half of a colour step */

#define RED(c)   ((int)((c) & 255))
#define GREEN(c) ((int)(((c) >> 8) & 255))
#define BLUE(c)  ((int)(((c) >> 16) & 255))

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define MIN(a, b) ((a) < (b) ? (a) : (b))

static const int8_t s_dither[4][4] = { { -4, 0, -3, 1 }, { 2, -2, 3, -1 }, { -3, 1, -4, 0 }, { 3, -1, 2, -2 } };

/* ---- Pixels: all three colours are worked on at once ---- */

static inline uint32_t average(uint32_t a, uint32_t b)
{
    return (a & b) + (((a ^ b) & 0xF79Eu) >> 1);
}

/* Each colour stops at 31 */
static inline uint32_t add(uint32_t a, uint32_t b)
{
    uint32_t over = average(a, b) & 0x8410u;   /* the colours that add up to 32 or more */
    return (a + b - (over << 1)) | ((over << 1) - (over >> 4));
}

/* Each colour stops at 0 */
static inline uint32_t subtract(uint32_t a, uint32_t b)
{
    uint32_t rb = ((a & (PIX_R | PIX_B)) | 0x10020u) - (b & (PIX_R | PIX_B));
    uint32_t g = ((a & PIX_G) | 0x0800u) - (b & PIX_G);
    uint32_t keep = (rb & 0x10020u) | (g & 0x0800u);   /* the colours that didn't go below 0 */
    return ((rb & (PIX_R | PIX_B)) | (g & PIX_G)) & (keep - (keep >> 5));
}

static inline uint32_t brightest(uint32_t a, uint32_t b)
{
    return b + subtract(a, b);
}

static inline uint32_t mix_pixel(uint32_t back, uint32_t c, mix_t mix)
{
    switch (mix) {
    case HALF:
        return average(back, c);
    case ADD:
        return add(back, c);
    case ADD_QUARTER:
        return add(back, (c >> 2) & 0x39C7u);
    default:
        return c;
    }
}

static inline uint32_t channel(int32_t v)
{
    v >>= 15;
    return v < 0 ? 0 : v > 31 ? 31 : (uint32_t)v;
}

/* ---- Runs of pixels ---- */

typedef struct {
    int32_t r, g, b;
} shade_t;

static inline shade_t shade_of(rgb_t c)
{
    return (shade_t){ RED(c) * 4096 + HALF_STEP, GREEN(c) * 4096 + HALF_STEP, BLUE(c) * 4096 + HALF_STEP };
}

/* From c0 to c1 in n steps */
static inline shade_t shade_step(rgb_t c0, rgb_t c1, int n)
{
    if (n == 0) {
        return (shade_t){ 0, 0, 0 };
    }
    return (shade_t){ (RED(c1) - RED(c0)) * 4096 / n, (GREEN(c1) - GREEN(c0)) * 4096 / n, (BLUE(c1) - BLUE(c0)) * 4096 / n };
}

static void VIS_HOT shade_run(uint16_t *p, int x, int y, int n, shade_t c, const shade_t *step, mix_t mix)
{
    int32_t dither[4];
    for (int i = 0; i < 4; i++) {
        dither[i] = s_dither[y & 3][i] * 4096;
    }
    for (int end = x + n; x < end; x++, p++) {
        int32_t d = dither[x & 3];
        uint32_t v = channel(c.r + d) << 11 | channel(c.g + d) << 6 | channel(c.b + d);
        *p = (uint16_t)mix_pixel(*p, v, mix);
        c.r += step->r;
        c.g += step->g;
        c.b += step->b;
    }
}

static void VIS_HOT flat_run(uint16_t *p, int n, uint32_t c, mix_t mix)
{
    for (uint16_t *end = p + n; p < end; p++) {
        *p = (uint16_t)mix_pixel(*p, c, mix);
    }
}

/* Where pixel (x, y) is */
static inline uint16_t *at(const band_t *b, int x, int y)
{
    return b->buf + (y - b->y0) * b->stride + (x - b->x0);
}

/* Part of a row, from left up to right, cut to the band and the round window */
static void shaded_row(const band_t *b, int y, int left, int right, shade_t c, const shade_t *step, mix_t mix)
{
    if (!in_field(b, y)) {
        return;
    }
    int x0 = MAX(left, MAX(b->x0, window_left(b, y)));
    int x1 = MIN(right, MIN(b->x1, window_right(b, y)));
    if (x0 < x1) {
        int skip = x0 - left;
        c.r += step->r * skip;
        c.g += step->g * skip;
        c.b += step->b * skip;
        shade_run(at(b, x0, y), x0, y, x1 - x0, c, step, mix);
    }
}

/* ---- Lines ---- */

void draw_row(const band_t *b, int row, int xa, rgb_t ca, int xb, rgb_t cb, mix_t mix)
{
    if (abs(xb - xa) >= MAX_WIDTH) {
        return;
    }
    int left = px(b, xa), right = px(b, xb);
    if (left > right) {
        int x = left;
        left = right;
        right = x;
        rgb_t c = ca;
        ca = cb;
        cb = c;
    }
    int last = right + b->scale - 1;   /* scaled up, its last pixel is a whole one of the effects' */
    shade_t step = shade_step(ca, cb, last - left);
    shaded_row(b, row, left, last + 1, shade_of(ca), &step, mix);
}

void draw_line(const band_t *b, int xa, int ya, rgb_t ca, int xb, int yb, rgb_t cb, mix_t mix)
{
    if (abs(xb - xa) >= MAX_WIDTH || abs(yb - ya) >= MAX_HEIGHT) {
        return;
    }
    if (xa > xb) {   /* always from left to right */
        int t = xa;
        xa = xb;
        xb = t;
        t = ya;
        ya = yb;
        yb = t;
        rgb_t c = ca;
        ca = cb;
        cb = c;
    }
    /* Scaled up, a line is as wide as one of the effects' pixels, and goes on to the far side of
     * its last one: each step draws `wide` pixels across it, and `wide - 1` more steps go straight
     * on from its end */
    int wide = b->scale;
    int x = px(b, xa), y = py(b, ya), dx = px(b, xb) - x, dy = py(b, yb) - y;
    if (x >= b->x1 || x + dx + wide <= b->x0 || MIN(y, y + dy) >= b->y1 || MAX(y, y + dy) + wide <= b->y0) {
        return;
    }
    /* It moves one pixel a step along its longer side: go straight to the steps in the band */
    bool steep = abs(dy) >= dx;
    if (steep && dy < 0) {
        y += wide - 1;   /* going up, from the bottom of its first pixel */
    }
    int n = steep ? abs(dy) : dx, end = n + wide - 1, first = 0, last = end;
    if (!steep) {
        first = b->x0 - x;
        last = b->x1 - 1 - x;
    } else if (dy > 0) {
        first = b->y0 - y;
        last = b->y1 - 1 - y;
    } else if (dy < 0) {
        first = y - (b->y1 - 1);
        last = y - b->y0;
    }
    first = MAX(first, 0);
    last = MIN(last, end);

    shade_t c = shade_of(ca), step = shade_step(ca, cb, end);
    c.r += step.r * first;
    c.g += step.g * first;
    c.b += step.b * first;

    /* The other side is at round(i * d / n). `rest` is what rounding leaves, in 1/(2n)ths.
     * Exact halves round down, unless the line is going down the screen. */
    int d = steep ? dx : dy, rest = 0, move = 0;
    if (n > 0) {
        rest = 2 * MIN(first, n) * d + n - (!steep && dy >= 0 ? 0 : 1);
        move = rest >= 0 ? rest / (2 * n) : -((2 * n - 1 - rest) / (2 * n));
        rest -= move * 2 * n;
    }
    int along = steep ? (dy < 0 ? -1 : 1) : 1;
    x += steep ? move : first;
    y += steep ? along * first : move;
    static const shade_t none = { 0, 0, 0 };
    for (int i = first; i <= last; i++) {
        for (int k = 0; k < wide; k++) {
            int qx = steep ? x + k : x, qy = steep ? y : y + k;
            if (qx >= b->x0 && qx < b->x1 && qy >= b->y0 && qy < b->y1 && in_field(b, qy)) {
                shade_run(at(b, qx, qy), qx, qy, 1, c, &none, mix);
            }
        }
        c.r += step.r;
        c.g += step.g;
        c.b += step.b;
        move = 0;
        if (i < n) {
            rest += 2 * d;
            if (rest >= 2 * n) {
                rest -= 2 * n;
                move = 1;
            } else if (rest < 0) {
                rest += 2 * n;
                move = -1;
            }
        }
        x += steep ? move : 1;
        y += steep ? along : move;
    }
}

/* ---- Boxes ---- */

void draw_box(const band_t *b, int xa, int ya, int xb, int yb, rgb_t c, mix_t mix)
{
    int top = MAX(py(b, ya), b->y0), bottom = MIN(py(b, yb), b->y1);
    int left = MAX(px(b, xa), b->x0), right = MIN(px(b, xb), b->x1);
    uint32_t v = (uint32_t)(RED(c) >> 3) << 11 | (uint32_t)(GREEN(c) >> 3) << 6 | (uint32_t)(BLUE(c) >> 3);
    for (int y = top; y < bottom && left < right; y++) {
        int x0 = MAX(left, window_left(b, y)), x1 = MIN(right, window_right(b, y));
        if (x0 < x1 && in_field(b, y)) {
            flat_run(at(b, x0, y), x1 - x0, v, mix);
        }
    }
}

void draw_shaded_box(const band_t *b, int xa, int ya, int xb, int yb, rgb_t c0, rgb_t c1, mix_t mix)
{
    int top = MAX(py(b, ya), b->y0), bottom = MIN(py(b, yb), b->y1), left = px(b, xa), right = px(b, xb);
    if (top >= bottom || left >= right) {
        return;
    }
    shade_t c = shade_of(c0), step = shade_step(c0, c1, right - left);
    for (int y = top; y < bottom; y++) {
        shaded_row(b, y, left, right, c, &step, mix);
    }
}

/* ---- Triangles ---- */

static inline int ceil_div(int a, int b)
{
    return a > 0 ? (a + b - 1) / b : a / b;
}

/* How a colour changes across and down, and its value at (0, 0) */
typedef struct {
    int across, down, first;
} plane_t;

static plane_t plane(int ca, int cb, int cc, int cs, const corner_t *p, const corner_t *q, const corner_t *r,
                     const corner_t *s, int area)
{
    plane_t f;
    f.across = ((cb - ca) * (r->y - q->y) - (cc - cb) * (q->y - p->y)) * 4096 / area;
    f.down = ((q->x - p->x) * (cc - cb) - (r->x - q->x) * (cb - ca)) * 4096 / area;
    f.first = cs * 4096 + HALF_STEP - f.across * s->x - f.down * s->y;
    return f;
}

void draw_triangle(const band_t *b, corner_t p, corner_t q, corner_t r, mix_t mix)
{
    if (!in_band(b, MIN(p.y, MIN(q.y, r.y)), MAX(p.y, MAX(q.y, r.y)))) {
        return;
    }
    int width = MAX(p.x, MAX(q.x, r.x)) - MIN(p.x, MIN(q.x, r.x));
    int height = MAX(p.y, MAX(q.y, r.y)) - MIN(p.y, MIN(q.y, r.y));
    if (width >= MAX_WIDTH || height >= MAX_HEIGHT) {
        return;
    }
    corner_t *corners[] = { &p, &q, &r };
    for (int i = 0; i < 3; i++) {
        corners[i]->x = px(b, corners[i]->x);
        corners[i]->y = py(b, corners[i]->y);
    }
    /* Colours are worked out from the leftmost corner */
    corner_t start = p;
    if (q.x <= p.x) {
        start = r.x <= q.x ? r : q;
    } else if (r.x < p.x) {
        start = r;
    }
    /* Top to bottom */
    corner_t t;
    if (r.y < q.y) {
        t = q, q = r, r = t;
    }
    if (q.y < p.y) {
        t = p, p = q, q = t;
    }
    if (r.y < q.y) {
        t = q, q = r, r = t;
    }
    int area = (q.x - p.x) * (r.y - q.y) - (r.x - q.x) * (q.y - p.y);
    if (area == 0) {
        return;
    }
    plane_t red = plane(RED(p.c), RED(q.c), RED(r.c), RED(start.c), &p, &q, &r, &start, area);
    plane_t green = plane(GREEN(p.c), GREEN(q.c), GREEN(r.c), GREEN(start.c), &p, &q, &r, &start, area);
    plane_t blue = plane(BLUE(p.c), BLUE(q.c), BLUE(r.c), BLUE(start.c), &p, &q, &r, &start, area);
    shade_t step = { red.across, green.across, blue.across };

    int bottom = MIN(r.y, b->y1);
    for (int y = MAX(p.y, b->y0); y < bottom; y++) {
        /* The long side goes from p to r, the other from p to q, then from q to r */
        int along = p.x + ceil_div((r.x - p.x) * (y - p.y), r.y - p.y);
        int other = y < q.y ? p.x + ceil_div((q.x - p.x) * (y - p.y), q.y - p.y)
                            : q.x + ceil_div((r.x - q.x) * (y - q.y), r.y - q.y);
        int left = MIN(along, other), right = MAX(along, other);
        shade_t c = {
            red.first + red.across * left + red.down * y,
            green.first + green.across * left + green.down * y,
            blue.first + blue.across * left + blue.down * y,
        };
        shaded_row(b, y, left, right, c, &step, mix);
    }
}

void draw_quad(const band_t *b, corner_t p, corner_t q, corner_t r, corner_t s, mix_t mix)
{
    draw_triangle(b, p, q, r, mix);
    draw_triangle(b, q, r, s, mix);
}

/* ---- Between frames ----
 * The glow may be in instruction RAM, which only takes whole, aligned words. `volatile` keeps the
 * compiler from reading just half of one. Row j starts at word rows[j], and has only the cells
 * the round window shows: rows[j + 1] - rows[j] pairs, in the middle of the row. */

#ifdef VIS_FULL_SIZE

void glow_show(const band_t *b, const uint32_t *glow, const uint16_t *rows, int fade)
{
    size_t row_bytes = (size_t)(b->x1 - b->x0) * sizeof(uint16_t);
    for (int y = b->y0; y < b->y1; y++) {   /* the whole picture is kept */
        if (!in_field(b, y)) {
            continue;
        }
        if (fade >= 31) {   /* all of its brightness steps */
            memset(at(b, b->x0, y), 0, row_bytes);
            continue;
        }
        for (int x = b->x0; x < b->x1; x++) {
            *at(b, x, y) = (uint16_t)subtract(*at(b, x, y), (uint32_t)fade * PIX_STEP);
        }
    }
}

void glow_keep(const band_t *b, uint32_t *glow, const uint16_t *rows)
{
}

#else

#define CELLS (VIS_W / VIS_GLOW_SCALE)

void glow_show(const band_t *b, const uint32_t *glow, const uint16_t *rows, int fade)
{
    const volatile uint32_t *words = glow;
    size_t row_bytes = (size_t)(b->x1 - b->x0) * sizeof(uint16_t);
    uint32_t darker = (uint32_t)fade * PIX_STEP;
    for (int y = b->y0; y < b->y1; y++) {
        uint16_t *p = at(b, b->x0, y);
        if (!words) {
            memset(p, 0, row_bytes);
            continue;
        }
        if (y > b->y0 && y % VIS_GLOW_SCALE) {
            memcpy(p, p - b->stride, row_bytes);   /* a row of the glow is several of the picture */
            continue;
        }
        int j = y / VIS_GLOW_SCALE, pairs = rows[j + 1] - rows[j], first = CELLS / 2 - pairs;
        for (int x = b->x0; x < b->x1;) {
            int cell = x / VIS_GLOW_SCALE, i = cell - first;
            uint32_t v = 0;
            if (i >= 0 && i < 2 * pairs) {
                uint32_t word = words[rows[j] + i / 2];
                v = subtract(i & 1 ? word >> 16 : word & 0xFFFF, darker);
            }
            for (int end = MIN((cell + 1) * VIS_GLOW_SCALE, b->x1); x < end; x++) {
                *p++ = (uint16_t)v;
            }
        }
    }
}

/* The brightest of each cell's pixels, so thin lines keep their trails */
static uint32_t cell_of(const band_t *b, int cell, int y)
{
    uint32_t v = 0;
    for (int row = y; row < y + VIS_GLOW_SCALE; row++) {
        const uint16_t *p = at(b, cell * VIS_GLOW_SCALE, row);
        for (int i = 0; i < VIS_GLOW_SCALE; i++) {
            v = p[i] ? brightest(p[i], v) : v;
        }
    }
    return v;
}

void glow_keep(const band_t *b, uint32_t *glow, const uint16_t *rows)
{
    volatile uint32_t *words = glow;
    for (int y = b->y0; y < b->y1; y += VIS_GLOW_SCALE) {
        int j = y / VIS_GLOW_SCALE, pairs = rows[j + 1] - rows[j], cell = CELLS / 2 - pairs;
        for (int i = 0; i < pairs; i++, cell += 2) {
            words[rows[j] + i] = cell_of(b, cell, y) | cell_of(b, cell + 1, y) << 16;
        }
    }
}

#endif
