/*
 * The effects. vis_step() works out what changes over time, once a step. The show_...() functions
 * draw the result into a band, and change nothing, so they can run once per band.
 *
 * The PS1 draws the shape it adds last first, so where shapes cover each other, the loops run
 * backwards. Shapes that only add light can be drawn in any order.
 *
 * All integers, and they wrap round at 32 bits as on the PS1 (built with -fwrapv): the FFT does,
 * even with ordinary music. Angles: 4096 = a full circle. Sine and cosine: 4096 = 1.
 */
#include <stdlib.h>
#include <string.h>
#include "vis_internal.h"
#include "vis_tables.h"

#define CX 320           /* the middle of the effects' picture, across; v->cy is down */
#define N VIS_SAMPLES

#define FADE_NORMAL 0xFF00   /* takes the whole old picture away */
#define FADE_TRAILS 0x0800   /* takes 1 of its 31 brightness steps */
#define FADE_LONG   0x2000   /* trails longer than this make some effects dimmer */
#define DARKEST     31

#define FFT_SIZE    256
#define BANDS       64
#define GROUPS      6
#define RINGS       3
#define CELLS_MAX   (32 * 30)
#define PEN_TURNS   15
#define PEN_MAX     1776     /* squares the pen draws at most */
#define PEN_STEPS   240      /* a new path this often */
#define FAN_LIMIT   0x11170000

/* In the PS1's order */
enum {
    FILLED_WAVE, COLOUR_BAR, STEREO_RIBBON, FILLED_SPECTRUM, STEREO_RAYS, SLANTED_WAVE,
    WAVE_DISC, THIN_WAVE, MIRRORED_SPECTRUM, STEREO_LINE, WAVE_OVER_BLOCKS, VERTICAL_GLOW,
    STEREO_FAN, SIX_BARS, SOFT_BLOCKS, PARTING_WAVES, STEREO_BAND, TRIANGLE_ROWS,
    ECHO_RINGS, WANDERING_PEN, RAINBOW_TUNNEL, STEREO_SQUARES, SPINNING_CONES, RADAR,
};

static const char *const s_names[VIS_EFFECTS] = {
    "Filled wave", "Colour bar", "Stereo ribbon", "Filled spectrum", "Stereo bow", "Slanted wave",
    "Flower disc", "Thin wave", "Mirrored spectrum", "Stereo line", "Chunky", "Dancing thunder",
    "Stereo butterfly", "Cylinders", "Low res wave", "Parting waves", "Stereo squiggly", "Triangles",
    "Rings", "Pipes", "Rainbow tunnel", "Stereo squares", "Spinning cones", "Radar",
};

typedef struct {
    int h, s, v;   /* 0..255 each; h wraps round */
} hsv_t;

struct vis {
    uint32_t sound[N];       /* left in the low half, right in the high half */
    bool new_sound;          /* since the last step */
    int effect, gain, hue;   /* hue: 0..0xFFFF is a whole turn */

    /* The fade and the glow */
    uint32_t *glow;
    uint16_t glow_rows[VIS_H / VIS_GLOW_SCALE + 2];
    uint8_t edge[VIS_H];     /* the round window's left edge, by row */
    bool trails;
    bool alternate;          /* each frame only updates every other line */
    int field;               /* the lines this frame updates: 0 even, 1 odd */
    int scale;               /* picture pixels to one of the effects', across and down */
    int lines, cy;           /* the effects' picture is 640 x lines: 512 for PAL, 480 for NTSC */
    bool glow_ready;         /* it holds the last picture */
    int fade;
    int darken;              /* brightness steps to take off the last picture */
    int kept_rows;           /* rows of this frame copied to the glow so far */

    /* What the effects show and remember. Only one effect uses `work` at a time. */
    rgb_t col[7];
    union {
        struct {
            int32_t re[FFT_SIZE], im[FFT_SIZE];
        } fft;
        int16_t ring[RINGS][N];
        uint8_t level[N];          /* stereo line: each point's green; stereo squares: its size */
        uint8_t cells[CELLS_MAX];  /* samples in each cell, a column at a time */
    } work;
    uint8_t peaks[BANDS];
    int group[GROUPS];
    int total;                     /* of the groups: cylinders */
    int count;                     /* parting waves: how far apart; stereo butterfly: points drawn */
    int ring_turn, ring_now, ring_turn_shown, ring_now_shown;
    int tunnel_hold, tunnel_glow;
    int cone_angle[GROUPS], cone_turn;
    struct {
        int x, y, r, angle;
    } cone[GROUPS];
    hsv_t tint;                    /* radar */
    int sweep, sweep_shown, sweep_hold, lowest, reach;
    struct {
        int8_t dir;                /* 0 down, 1 up, 2 right, 3 left */
        int16_t length;
    } path[PEN_TURNS];
    int pen_x, pen_y, pen_steps, pen_crossings, pen_before;
    bool pen_done;                 /* starts a new path next step */
    uint32_t seed;
};

/* ---- Maths ---- */

static inline int clamp(int x, int lo, int hi)
{
    return x < lo ? lo : x > hi ? hi : x;
}

static int rsin(int a)
{
    if (a < 0) {
        return -rsin(-a);
    }
    a &= 0xFFF;
    return a < 0x400 ? SINE[a] : a < 0x800 ? SINE[0x7FF - a] : a < 0xC00 ? -SINE[a - 0x800] : -SINE[0xFFF - a];
}

static int rcos(int a)
{
    a = abs(a) & 0xFFF;
    return a < 0x400 ? SINE[0x3FF - a] : a < 0x800 ? -SINE[a - 0x400] : a < 0xC00 ? -SINE[0xBFF - a] : SINE[a - 0xC00];
}

static inline int shift(int a, int right)
{
    return right >= 0 ? a >> right : (int)((uint32_t)a << -right);
}

/* About 64 sqrt(a), with the original's rounding errors */
static int sqrt12(int a)
{
    static const uint8_t steps[] = { 1, 2, 3, 4, 4, 5, 6 };
    if (a == 0) {
        return 0;
    }
    uint32_t size = a < 0 ? ~(uint32_t)a : (uint32_t)a;
    int v = 8 - (size ? __builtin_clz(size) : 32);
    int s = v >= 0 ? v >> 1 : (v >> 1) + 1;
    a = shift(a, 2 * s);
    int x = a + 0x5D50AD, y = a - 0x5D50AD;
    for (unsigned i = 0; i < sizeof(steps); i++) {
        int dx = y >> steps[i], dy = x >> steps[i];
        if (y >= 0) {
            x -= dx;
            y -= dy;
        } else {
            x += dx;
            y += dy;
        }
    }
    return shift(x, 6 - s);
}

/* The stereo butterfly's rough sine, for 0 <= a < 1024. It gives -56 at 0. */
static int rough_sin(int a)
{
    static const int16_t steps[] = { 511, 302, 159, 81, 41, 20 };
    int x = 0x9B7, y = 0;
    for (int i = 0; i < 6; i++) {
        int dx = y >> i, dy = x >> i;
        if (a >= 0) {
            x -= dx;
            y += dy;
            a -= steps[i];
        } else {
            x += dx;
            y -= dy;
            a += steps[i];
        }
    }
    return y + ((a * x) >> 12);
}

/* -1 for a point in the upper half (a negative angle), otherwise 0 */
static int half_turn(int x, int y)
{
    return y < 0 && !(x > 0 && -y * 4096 / x < 4) ? -1 : 0;
}

static int random_below(vis_t *v, int n)
{
    v->seed ^= v->seed << 13;
    v->seed ^= v->seed >> 17;
    v->seed ^= v->seed << 5;
    return (int)(v->seed % (uint32_t)n);
}

/* ---- Sound ---- */

static inline int raw_left(const vis_t *v, int i)
{
    return (int16_t)v->sound[i];
}

static inline int raw_right(const vis_t *v, int i)
{
    return (int16_t)(v->sound[i] >> 16);
}

static inline int left(const vis_t *v, int i)
{
    return (raw_left(v, i) * v->gain) >> 8;
}

static inline int right(const vis_t *v, int i)
{
    return (raw_right(v, i) * v->gain) >> 8;
}

static inline int both(const vis_t *v, int i)
{
    return left(v, i) + right(v, i);
}

/* A disc's sound reaches the PS1's effects at 0.924 of its level */
static uint32_t disc_level(uint32_t sample)
{
    int s = clamp(((int16_t)sample * 31130) >> 15, -32768, 32767);
    return (uint32_t)((s * 31880) >> 15) & 0xFFFF;
}

void vis_set_sound(vis_t *v, const volatile uint32_t *samples, uint32_t first)
{
    for (uint32_t i = 0; i < N; i++) {
        uint32_t s = samples ? samples[i] : 0;
        v->sound[(first + i) & (N - 1)] = disc_level(s) | disc_level(s >> 16) << 16;
    }
    v->new_sound = true;
}

/* ---- Frequency bands ---- */

/* FFT of the first 256 samples, both sides together. It overflows at times, as on the PS1. */
static void fft(vis_t *v)
{
    int32_t *re = v->work.fft.re, *im = v->work.fft.im;
    for (int i = 0; i < FFT_SIZE; i++) {
        re[i] = both(v, i) >> 1;
        im[i] = 0;
    }
    for (int half = FFT_SIZE / 2, step = 1; half > 0; half >>= 1, step <<= 1) {
        for (int k = 0; k < half; k++) {
            int c = rcos(-16 * k * step), s = rsin(-16 * k * step);
            for (int a = k; a < FFT_SIZE; a += 2 * half) {
                int b = a + half;
                int dr = re[a] - re[b], di = im[a] - im[b];
                re[a] += re[b];
                im[a] += im[b];
                re[b] = (dr * c - di * s) >> 12;
                im[b] = (dr * s + di * c) >> 12;
            }
        }
    }
    for (int i = 0; i < FFT_SIZE; i++) {
        int j = 0;
        for (int bit = 0; bit < 8; bit++) {
            j |= ((i >> bit) & 1) << (7 - bit);
        }
        if (j > i) {
            int32_t t = re[i];
            re[i] = re[j];
            re[j] = t;
            t = im[i];
            im[i] = im[j];
            im[j] = t;
        }
    }
    for (int i = 0; i < FFT_SIZE; i++) {
        re[i] >>= 7;
        im[i] >>= 7;
    }
}

static int magnitude(const vis_t *v, int bin)
{
    int re = v->work.fft.re[bin], im = v->work.fft.im[bin];
    return sqrt12(re * re + im * im);
}

static void store_band(vis_t *v, int band, int mag)
{
    uint32_t level = (uint32_t)((mag >> 11) * WEIGHTS[band]) >> 7;
    int height = CURVE[level < 1023 ? level : 1023], held = v->peaks[band] * 85 / 100;
    v->peaks[band] = (uint8_t)(height > held ? height : held);
}

/* A band for each of the first 64 bins */
static void bands_linear(vis_t *v)
{
    fft(v);
    for (int b = 0; b < BANDS; b++) {
        store_band(v, b, magnitude(v, b));
    }
}

/* The magnitude at a place between two bins. `at` is the first one's, 100 to a bin. */
static int between(const vis_t *v, int bin, int at, int edge)
{
    int m = magnitude(v, bin);
    return m + (magnitude(v, bin + 1) - m) * (edge - at) / 100;
}

/* Bands that get wider as they go up: each is the average magnitude between two edges */
static void bands_log(vis_t *v)
{
    fft(v);
    int before = EDGES[0], bin = 0, at = 0, here = magnitude(v, 0);
    for (int b = 0; b < BANDS; b++) {
        int edge = EDGES[b + 1], area;
        if (edge < at + 100) {
            int now = between(v, bin, at, edge);
            area = (here + now) * (edge - before) / 2;
            here = now;
        } else {
            area = (here + magnitude(v, bin + 1)) * (at + 100 - before) / 2;
            bin++;
            at += 100;
            while (edge >= at + 100) {
                here = magnitude(v, bin + 1);
                area += (here + magnitude(v, bin)) * 50;
                bin++;
                at += 100;
            }
            if (at < edge) {
                int now = between(v, bin, at, edge);
                area += (now + magnitude(v, bin)) * (edge - at) / 2;
                here = now;
            }
        }
        store_band(v, b, area / (edge - before));
        before = edge;
    }
}

/* The bands in six groups, each an octave; returns their total */
static int group_bands(vis_t *v)
{
    bands_linear(v);
    int total = 0;
    for (int g = 0, b = 0; g < GROUPS; g++) {
        int sum = 0;
        for (int end = 2 << g; b < end; b++) {
            sum += v->peaks[b];
        }
        v->group[g] = sum * (32 >> g);
        total += v->group[g];
    }
    return total;
}

/* The same, but six equal groups in silence */
static int group_bands_or_equal(vis_t *v)
{
    int total = group_bands(v);
    if (total == 0) {
        for (int g = 0; g < GROUPS; g++) {
            v->group[g] = 1;
        }
        total = GROUPS;
    }
    return total;
}

/* ---- Colour ---- */

#define RGB(r, g, b) ((rgb_t)(r) | (rgb_t)(g) << 8 | (rgb_t)(b) << 16)
#define BLACK      RGB(0, 0, 0)
#define WHITE      RGB(255, 255, 255)
#define RED        RGB(255, 0, 0)
#define YELLOW     RGB(255, 255, 0)
#define ORANGE     RGB(255, 128, 0)
#define GOLD       RGB(255, 192, 0)
#define AMBER      RGB(255, 224, 0)
#define DARK_RED   RGB(160, 0, 0)
#define DARKER_RED RGB(128, 0, 0)

static int hue_part(int high, int c, int span)
{
    return (high - c) * 256 / 6 / span;
}

static hsv_t to_hsv(rgb_t c)
{
    int r = c & 255, g = (c >> 8) & 255, b = (c >> 16) & 255;
    int high = r > g ? r : g, low = r < g ? r : g;
    high = b > high ? b : high;
    low = b < low ? b : low;
    int span = high - low;
    hsv_t t = { 0, high ? clamp(span * 256 / high, 0, 255) : 0, high };
    if (t.s) {
        if (r == high) {
            t.h = hue_part(high, b, span) - hue_part(high, g, span);
        } else if (g == high) {
            t.h = hue_part(high, r, span) - hue_part(high, b, span) + 85;
        } else {
            t.h = hue_part(high, g, span) - hue_part(high, r, span) + 170;
        }
        if (t.h < 0) {
            t.h += 256;
        }
    }
    return t;
}

static rgb_t to_rgb(hsv_t t)
{
    int v = t.v, s = t.s, h = t.h & 255;
    if (s == 0) {
        return RGB(v, v, v);
    }
    int k = h / 6 * 6, rise = (0x10000 - s * 256) / 6;
    int from = k < 43 ? 0 : k < 86 ? 42 : k < 129 ? 85 : k < 171 ? 128 : k < 214 ? 170 : 213;
    int top = (v << 16) / 6, low = v * rise;
    int up = v * (rise + s * (h - from)), down = v * (0x2AAA - s * (h - from));
    int r, g, b;
    if (k < 43) {
        r = top, g = up, b = low;
    } else if (k < 86) {
        r = down, g = top, b = low;
    } else if (k < 129) {
        r = low, g = top, b = up;
    } else if (k < 171) {
        r = low, g = down, b = top;
    } else if (k < 214) {
        r = up, g = low, b = top;
    } else {
        r = top, g = low, b = down;
    }
    return RGB(clamp(r * 6 / 65536, 0, 255), clamp(g * 6 / 65536, 0, 255), clamp(b * 6 / 65536, 0, 255));
}

static rgb_t turned(rgb_t c, int turn)
{
    hsv_t t = to_hsv(c);
    t.h += turn;
    return to_rgb(t);
}

static rgb_t brighter(rgb_t c)
{
    int r = c & 255, g = (c >> 8) & 255, b = (c >> 16) & 255;
    return RGB(clamp(r + 20, 0, 255), clamp(g + 20, 0, 255), clamp(b + 20, 0, 255));
}

static void set_colours(vis_t *v)
{
    int turn = v->hue >> 8;
    rgb_t *col = v->col;
    hsv_t tint = to_hsv(RED);
    tint.h += turn;
    switch (v->effect) {
    case FILLED_WAVE:
    case STEREO_FAN:
    case VERTICAL_GLOW:
    case PARTING_WAVES:
        col[0] = turned(RED, turn);
        col[1] = turned(YELLOW, turn);
        break;
    case COLOUR_BAR:
        col[0] = turned(RED, turn);
        col[2] = turned(ORANGE, turn);
        break;
    case MIRRORED_SPECTRUM:
        col[6] = turned(AMBER, turn);
        col[4] = turned(DARK_RED, turn + 4);
        col[5] = turned(DARKER_RED, turn + 4);
        break;
    case STEREO_BAND:
    case STEREO_SQUARES:
        col[0] = brighter(turned(RED, turn));
        col[1] = brighter(turned(YELLOW, turn));
        break;
    case WAVE_OVER_BLOCKS:
        col[0] = turned(RED, turn);
        col[1] = brighter(turned(YELLOW, turn));
        break;
    case SIX_BARS:
    case TRIANGLE_ROWS:
        for (int k = 0; k < GROUPS; k++, tint.h += 20) {
            col[k] = to_rgb(tint);
        }
        break;
    case ECHO_RINGS:
        tint.s -= 20;
        for (int k = 0; k < RINGS; k++, tint.h += 10) {
            col[k] = to_rgb(tint);
        }
        break;
    case SOFT_BLOCKS:
        tint.s -= 20;
        col[0] = to_rgb(tint);
        break;
    case WANDERING_PEN:
    case RADAR:
        tint.s -= 30;
        col[0] = to_rgb(tint);
        break;
    default:
        col[0] = turned(RED, turn);
        col[3] = turned(GOLD, turn);
        break;
    }
}

/* ---- Waves ---- */

static void show_filled_wave(const vis_t *v, const band_t *b)
{
    for (int i = N - 1; i >= 0; i--) {
        draw_line(b, 64 + i, v->cy, v->col[0], 64 + i, v->cy + clamp(both(v, i) >> 7, -255, 255), v->col[1], OPAQUE);
    }
}

/* The wave changes the green at the top and the red at the bottom */
static void show_colour_bar(const vis_t *v, const band_t *b)
{
    int h = v->lines == 512 ? 47 : 40;
    if (!in_band(b, v->cy - h, v->cy + h)) {
        return;
    }
    for (int i = N - 1; i >= 0; i--) {
        rgb_t level = (rgb_t)clamp((both(v, i) >> 7) + 128, 0, 255);
        draw_line(b, 64 + i, v->cy - h, (v->col[0] & 0xFF00FF) | level << 8, 64 + i, v->cy + h, (v->col[2] & 0xFFFF00) | level,
                  OPAQUE);
    }
}

static void show_slanted_wave(const vis_t *v, const band_t *b)
{
    for (int i = N - 1; i >= 0; i--) {
        int y = v->cy + (both(v, i) >> 7);
        draw_line(b, 60 + i, y, v->col[3], 68 + i, y + 8, v->col[0], OPAQUE);
    }
}

static void show_thin_wave(const vis_t *v, const band_t *b)
{
    for (int i = N - 2; i >= 0; i--) {
        draw_line(b, 64 + i, v->cy + (both(v, i) >> 7), v->col[3], 64 + i, v->cy + (both(v, i + 1) >> 7), v->col[3], OPAQUE);
    }
}

/* Points around the middle. ">> 11" doubles the radius on purpose. */
static inline int spot_x(int r, int angle)
{
    return CX + ((r * rcos(angle)) >> 11);
}

static inline int spot_y(const vis_t *v, int r, int angle)
{
    return v->cy + ((r * rsin(angle)) >> 11);
}

static corner_t disc_point(const vis_t *v, int i)
{
    int r = (both(v, i) >> 9) + 50, angle = -1024 + 8 * i;
    return (corner_t){ v->col[3], spot_x(r, angle), spot_y(v, r, angle) };
}

static void show_wave_disc(const vis_t *v, const band_t *b)
{
    corner_t middle = { v->col[0], CX, v->cy }, point = disc_point(v, 0);
    for (int i = N - 1; i >= 0; i--) {
        corner_t before = disc_point(v, i);
        draw_triangle(b, middle, before, point, OPAQUE);
        point = before;
    }
}

/* A grid: how many samples are in each cell. `across` samples to a column. */
static void count_cells(vis_t *v, int across, int rows, int scale)
{
    int middle = rows / 2;
    memset(v->work.cells, 0, sizeof(v->work.cells));
    for (int i = 0; i < N; i++) {
        int k = -both(v, i) / (1 << scale) + middle;
        if (k >= 0 && k < 2 * middle) {
            v->work.cells[i / across * rows + k]++;
        }
    }
}

/* The more samples a cell has, the brighter it is, up to `full` of them after * 4 */
static void show_cells(const vis_t *v, const band_t *b, int across, int rows, int full, int soft, mix_t mix)
{
    int tall = (v->lines + rows - 1) / rows, half = tall / 2;
    for (int k = 0; k < rows; k++) {
        int top = v->cy - (k - rows / 2) * tall - half - soft;
        int bottom = soft ? top + 2 * half + 2 * soft : top + tall;
        if (!in_band(b, top, bottom)) {
            continue;
        }
        for (int c = 0; c < N / across; c++) {
            int count = v->work.cells[c * rows + k];
            if (count) {
                int lit = count * 4 < full ? count * 4 : full, x = 64 + c * across;
                rgb_t col = v->col[0];
                rgb_t dim = RGB((int)(col & 255) * lit / full, (int)(col >> 8 & 255) * lit / full,
                                (int)(col >> 16 & 255) * lit / full);
                draw_box(b, x - soft, top, x + across + soft, bottom, dim, mix);
            }
        }
    }
}

static void show_wave_over_blocks(const vis_t *v, const band_t *b)
{
    show_cells(v, b, 32, 15, 32, 0, OPAQUE);
    for (int i = 0; i < N; i++) {
        int y = v->cy + (both(v, i) >> 7);
        draw_box(b, i + 56, y - 8, i + 72, y + 8, v->col[1], ADD);
    }
}

/* These two draw a line of their picture at a time, for each row of the screen */
static void show_vertical_glow(const vis_t *v, const band_t *b)
{
    for (int row = b->y0; row < b->y1; row++) {
        int s = both(v, row_line(b, row)), x = CX + (s >> 7), dot = CX + (s >> 9);
        draw_row(b, row, x, v->col[1], x + 100, BLACK, ADD);
        draw_row(b, row, x - 100, BLACK, x, v->col[1], ADD);
        draw_row(b, row, dot, WHITE, dot, WHITE, OPAQUE);
    }
}

static void find_distance(vis_t *v)
{
    int away = 0;
    for (int i = 0; i < v->lines; i++) {
        away += abs(left(v, i)) + abs(right(v, i));
    }
    v->count = away >> 14;
}

static void show_parting_waves(const vis_t *v, const band_t *b)
{
    for (int row = b->y0; row < b->y1; row++) {
        int i = row_line(b, row);
        int x[2] = { (left(v, i) >> 6) - v->count + CX, (right(v, i) >> 6) + v->count + CX };
        for (int k = 0; k < 2; k++) {   /* they take turns to be in front, a row of the effects' picture each */
            int at = x[((row / b->scale) & 1) ^ k];
            draw_row(b, row, at, v->col[1], at + 100, BLACK, OPAQUE);
            draw_row(b, row, at - 100, BLACK, at, v->col[1], OPAQUE);
        }
    }
}

/* ---- Left against right ---- */

static void show_stereo_ribbon(const vis_t *v, const band_t *b)
{
    for (int i = N - 1; i >= 0; i--) {
        draw_line(b, 64 + i, v->cy + (left(v, i) >> 7), v->col[0], 64 + i, v->cy + (right(v, i) >> 7), v->col[3], OPAQUE);
    }
}

static void show_stereo_rays(const vis_t *v, const band_t *b)
{
    for (int i = N - 1; i >= 0; i--) {
        draw_line(b, CX, v->cy, v->col[0], CX + (left(v, i) >> 6), v->cy + (right(v, i) >> 6), v->col[3], OPAQUE);
    }
}

/* Its green fades further from the middle */
static void find_line_green(vis_t *v)
{
    for (int i = 0; i < N; i++) {
        int x = left(v, i) >> 6, y = -right(v, i) >> 6;
        int d = sqrt12((x * x + y * y) * 4096) >> 12;
        v->work.level[i] = (uint8_t)clamp(i ? ((256 - d) * 3) >> 2 : (150 - d) * 192 / 150, 0, 192);
    }
}

static void show_stereo_line(const vis_t *v, const band_t *b)
{
    rgb_t base = v->col[3] & 0xFF00FF;
    for (int i = N - 1; i > 0; i--) {
        draw_line(b, CX + (left(v, i - 1) >> 6), v->cy + (-right(v, i - 1) >> 6), base | (rgb_t)v->work.level[i - 1] << 8,
                  CX + (left(v, i) >> 6), v->cy + (-right(v, i) >> 6), base | (rgb_t)v->work.level[i] << 8, OPAQUE);
    }
}

static corner_t fan_point(const vis_t *v, int i)
{
    int limit = v->cy - 30;
    return (corner_t){ v->col[1], clamp(left(v, i) >> 6, -290, 290), clamp(right(v, i) >> 6, -limit, limit) };
}

/* Stops at an area limit, which has the original's two mistakes (see EFFECTS.md) */
static void find_fan_size(vis_t *v)
{
    int area = 0, far = 0, turn = 0, i = 0;
    for (; i < 170; i++) {
        corner_t p = fan_point(v, i);
        int before = far, half = half_turn(p.x, p.y);
        far = sqrt12(p.x * p.x + p.y * p.y) >> 6;
        if (i == 0) {
            turn = half;
        } else {
            turn = abs(turn - half);
            area += abs(before * far * rough_sin(turn));
            if (area > FAN_LIMIT) {
                break;
            }
        }
    }
    v->count = i;
}

static void show_stereo_fan(const vis_t *v, const band_t *b)
{
    corner_t middle = { v->col[0], CX, v->cy };
    for (int i = v->count - 1; i > 0; i--) {
        corner_t p = fan_point(v, i - 1), q = fan_point(v, i);
        p.x += CX;
        p.y += v->cy;
        q.x += CX;
        q.y += v->cy;
        draw_triangle(b, middle, p, q, HALF);
    }
}

static void show_stereo_band(const vis_t *v, const band_t *b)
{
    for (int i = 1; i < 256; i++) {
        int ax = left(v, i - 1) >> 6, ay = -right(v, i - 1) >> 6, bx = left(v, i) >> 6, by = -right(v, i) >> 6;
        corner_t p = { BLACK, CX + ax * 210 / 256, v->cy + ay * 210 / 256 }, q = { v->col[0], CX + ax, v->cy + ay };
        corner_t r = { BLACK, CX + bx * 210 / 256, v->cy + by * 210 / 256 }, s = { v->col[0], CX + bx, v->cy + by };
        draw_quad(b, p, q, r, s, ADD);
    }
}

static void find_square_sizes(vis_t *v)
{
    for (int i = 0; i < N; i++) {
        int dx = left(v, i) >> 6, dy = right(v, i) >> 6;
        int r = sqrt12(dx * dx + dy * dy) >> 10;
        v->work.level[i] = (uint8_t)(r ? r : 1);
    }
}

static void show_stereo_squares(const vis_t *v, const band_t *b)
{
    for (int i = 0; i < N; i++) {
        int x = CX + (left(v, i) >> 6), y = v->cy + (right(v, i) >> 6), r = v->work.level[i];
        draw_shaded_box(b, x - r, y - r, x + r, y + r, v->col[0], v->col[1], ADD);
    }
}

/* ---- Frequencies ---- */

static void show_filled_spectrum(const vis_t *v, const band_t *b)
{
    int base = v->cy + (v->lines == 512 ? 71 : 60);
    for (int row = py(b, base); row < py(b, base) + b->scale; row++) {
        if (row >= b->y0 && row < b->y1) {
            draw_row(b, row, 64, v->col[0], 575, v->col[0], OPAQUE);
        }
    }
    for (int k = BANDS - 2; k >= 0; k--) {
        int x = 68 + 8 * k, h0 = clamp(v->peaks[k] * 2, 0, base), h1 = clamp(v->peaks[k + 1] * 2, 0, base);
        corner_t p = { v->col[0], x, base }, q = { v->col[3], x, base - h0 };
        corner_t r = { v->col[0], x + 8, base }, s = { v->col[3], x + 8, base - h1 };
        draw_quad(b, p, q, r, s, OPAQUE);
    }
}

static void show_mirrored_spectrum(const vis_t *v, const band_t *b)
{
    for (int k = BANDS - 1; k >= 0; k--) {
        int x = 72 + 8 * k, h = clamp(v->peaks[k] * 2, 0, 255);
        corner_t p = { v->col[5], x, v->cy + h }, q = { v->col[6], x - 18, v->cy };
        corner_t r = { v->col[6], x + 18, v->cy }, s = { v->col[4], x, v->cy - h };
        draw_quad(b, p, q, r, s, OPAQUE);
    }
}

static void show_six_bars(const vis_t *v, const band_t *b)
{
    int h = clamp(v->total >> 5, 0, 240);
    for (int k = 0, x = 64; k < GROUPS; k++) {
        int w = v->group[k] * 512 / v->total, m = x + w / 2;
        draw_shaded_box(b, x, v->cy - h, m, v->cy + h, BLACK, v->col[k], OPAQUE);
        draw_shaded_box(b, m, v->cy - h, x + w, v->cy + h, v->col[k], BLACK, OPAQUE);
        x += w;
    }
}

static void show_triangle_rows(const vis_t *v, const band_t *b)
{
    static const uint8_t width[GROUPS] = { 120, 100, 80, 60, 40, 20 };
    static const int16_t gaps[GROUPS] = { 400, 300, 200, 100, 50, 32 };
    for (int k = 0; k < GROUPS; k++) {
        int w = width[k], gap = gaps[k], h = clamp(v->group[k] >> 3, 1, 240);
        if (!in_band(b, v->cy - h, v->cy + h)) {
            continue;
        }
        int x = (v->group[k] >> 4) % gap;
        for (int n = (gap + 511) / gap; n > 0; n--, x += gap) {
            int tip = x + w / 2;
            draw_triangle(b, (corner_t){ BLACK, x, v->cy }, (corner_t){ BLACK, x + w, v->cy },
                          (corner_t){ v->col[k], tip, v->cy - h }, ADD);
            draw_triangle(b, (corner_t){ BLACK, 640 - x, v->cy }, (corner_t){ BLACK, 640 - (x + w), v->cy },
                          (corner_t){ v->col[k], 640 - tip, v->cy + h }, ADD);
        }
    }
}

/* ---- Effects with memory ---- */

/* The wave as it is now, and two earlier ones, which move along one ring with each new sound.
 * The PS1 moves them at the end of the frame before the sound comes; moving them as it comes
 * gives the same picture. */
static void step_rings(vis_t *v)
{
    if (v->new_sound) {
        v->ring_now = (v->ring_now + 2) % RINGS;
    }
    for (int i = 0; i < N; i++) {
        v->work.ring[v->ring_now][i] = (int16_t)(both(v, i) >> 9);
    }
    v->ring_turn_shown = v->ring_turn;
    v->ring_now_shown = v->ring_now;
    v->ring_turn += 8;
}

static void show_rings(const vis_t *v, const band_t *b)
{
    static const uint8_t size[RINGS] = { 70, 45, 20 }, dots[RINGS] = { 10, 5, 2 };
    for (int k = 0; k < RINGS; k++) {
        const int16_t *wave = v->work.ring[(v->ring_now_shown + k) % RINGS];
        int dot = dots[k];
        for (int i = 0; i < N; i++) {
            int angle = 8 * i + v->ring_turn_shown - 256 * k, r = wave[i] + size[k], y = spot_y(v, r, angle);
            if (in_band(b, y - dot, y + dot)) {
                int x = spot_x(r, angle);
                draw_box(b, x - dot, y - dot, x + dot, y + dot, v->col[k], ADD);
            }
        }
    }
}

static void new_pen_path(vis_t *v)
{
    v->seed ^= v->sound[0] << 1;
    v->seed = v->seed ? v->seed : 1;
    int dir = random_below(v, 4);
    for (int i = 0; i < PEN_TURNS; i++) {
        v->path[i].dir = (int8_t)dir;
        v->path[i].length = (int16_t)(125 + random_below(v, 150));
        dir = dir < 2 ? 2 + random_below(v, 2) : random_below(v, 2);   /* turn a corner */
    }
    int first = v->path[0].dir;
    v->pen_x = first < 2 ? 295 + random_below(v, 50) : first == 2 ? 0 : 639;
    v->pen_y = first >= 2 ? v->cy - 20 + random_below(v, 40) : first == 0 ? 0 : v->lines;
}

/* Follows the pen along its path, the wave shaking it sideways, and draws it if there's a band.
 * Returns how often the wave crosses zero. */
static int follow_pen(const vis_t *v, const band_t *b)
{
    int x = v->pen_x, y = v->pen_y, n = 0, turn = 0, gone = 0, made = 0, crossings = 0, sign = -1;
    int dir = v->path[0].dir;
    for (;;) {
        int s = raw_left(v, n) + raw_right(v, n) >= 0 ? 1 : -1;
        crossings += s != sign;
        sign = s;
        int shake = both(v, n) >> 10;
        bool vertical = dir < 2;
        if (x >= -11 && x <= 650 && y >= -11 && y < v->lines + 11) {
            if (b) {
                int sx = vertical ? x + shake : x, sy = vertical ? y : y + shake;
                draw_box(b, sx - 11, sy - 11, sx + 11, sy + 11, v->col[0], ADD);
            }
            made++;
        }
        int tip_x, tip_y;
        if (vertical) {
            y += dir == 0 ? 4 : -4;
            gone += 3;
            tip_x = x + shake;
            tip_y = y;
        } else {
            x += dir == 2 ? 4 : -4;
            gone += 4;
            tip_x = x;
            tip_y = y + shake;
        }
        if (made >= PEN_MAX) {
            break;
        }
        n = (n + 1) & (N - 1);
        if (gone >= v->path[turn].length) {
            gone = 0;
            if (++turn == PEN_TURNS) {
                break;
            }
            dir = v->path[turn].dir;
            /* Starts where the shaken pen is, so the corner joins up */
            shake = both(v, n) >> 10;
            x = dir < 2 ? tip_x - shake : tip_x;
            y = dir < 2 ? tip_y : tip_y - shake;
        }
    }
    return crossings;
}

/* A new path every so often, or when the pitch suddenly drops */
static void step_pen(vis_t *v)
{
    if (v->pen_done) {
        new_pen_path(v);
        v->pen_done = false;
    }
    int crossings = follow_pen(v, NULL), last = v->pen_crossings, before = v->pen_before;
    bool dropped = crossings < 30 && last < before && before >= 61 && crossings < before >> 1;
    if (++v->pen_steps % PEN_STEPS == 0 || dropped) {
        v->pen_steps = 0;
        v->pen_done = true;
    }
    v->pen_before = last;
    v->pen_crossings = crossings;
}

static void step_tunnel(vis_t *v)
{
    int energy = 0;
    for (int i = 0; i < v->cy; i++) {
        energy += abs(raw_left(v, i) + raw_right(v, i));
    }
    if (energy < v->tunnel_hold) {
        v->tunnel_glow = v->tunnel_hold >> 14;
        v->tunnel_hold = (v->tunnel_hold * 250) >> 8;
    } else {
        v->tunnel_glow = energy >> 14;
        v->tunnel_hold = energy;
    }
    v->tunnel_glow = clamp(v->tunnel_glow, 0, 200);
}

/* Half its width for lines 16 m to 16 m + 15 */
static int tunnel_width(const vis_t *v, int m)
{
    return abs(both(v, m ? m : 1) >> 8);
}

static void show_tunnel(const vis_t *v, const band_t *b)
{
    hsv_t tint = to_hsv(RED);
    int glow = v->tunnel_glow;
    for (int row = b->y0; row < b->y1; row++) {
        int y = row_line(b, row);
        int wide = tunnel_width(v, (y + 8) >> 4);   /* the colours are 8 lines above the white edges */
        tint.h = (v->hue >> 8) - 1 - ((y + 8) >> 3);
        rgb_t c = to_rgb(tint);
        draw_row(b, row, CX + 1 - wide, c, CX - 1 + wide, c, ADD);
        draw_row(b, row, CX + wide, c, CX + wide + glow, BLACK, ADD);
        draw_row(b, row, CX - glow - wide, BLACK, CX - wide, c, ADD);
        int from = tunnel_width(v, y >> 4), to = abs(both(v, (y >> 4) + 1) >> 8);
        int edge = from + (to - from) * (y & 15) / 16;
        draw_row(b, row, CX + edge, WHITE, CX + edge, WHITE, OPAQUE);
        draw_row(b, row, CX - edge, WHITE, CX - edge, WHITE, OPAQUE);
    }
}

static void step_cones(vis_t *v)
{
    int total = group_bands_or_equal(v);
    int span = total >> 3 < 1280 ? total >> 3 : 1280;
    int x = (640 - span) / 2, way = 1;
    for (int k = 0; k < GROUPS; k++) {
        int r = span * v->group[k] / total >> 1;
        v->cone[k].r = r;
        if (r) {
            v->cone_angle[k] += way * 2000 / r;
            way = -way;
            x += r;
            v->cone[k].angle = v->cone_angle[k] + v->cone_turn;
            v->cone[k].x = CX + (((x - CX) * rcos(v->cone_turn)) >> 12);
            v->cone[k].y = v->cy + (((x - CX) * rsin(v->cone_turn)) >> 12);
            x += r;
        }
    }
    v->cone_turn += 8;
}

static corner_t cone_corner(const vis_t *v, int k, int j, hsv_t tint)
{
    int a = v->cone[k].angle + 128 * j, r = v->cone[k].r;
    tint.v = j ? tint.v * abs(16 - j) / 16 : tint.v;
    return (corner_t){ to_rgb(tint), v->cone[k].x + ((r * rcos(a)) >> 12), v->cone[k].y + ((r * rsin(a)) >> 12) };
}

static void show_cones(const vis_t *v, const band_t *b)
{
    mix_t mix = v->fade == FADE_NORMAL ? OPAQUE : v->fade >= FADE_LONG ? ADD : ADD_QUARTER;
    for (int k = GROUPS - 1; k >= 0; k--) {
        int r = v->cone[k].r, y = v->cone[k].y;
        if (!r || !in_band(b, y - r - 1, y + r + 1)) {
            continue;
        }
        hsv_t tint = to_hsv(RED);
        tint.h += (v->hue >> 8) + 20 * k;
        corner_t now = cone_corner(v, k, 32, tint);
        for (int j = 32; j > 0; j--) {
            corner_t before = cone_corner(v, k, j - 1, tint);
            draw_triangle(b, (corner_t){ now.c, v->cone[k].x, y }, before, now, mix);
            now = before;
        }
    }
}

static void step_radar(vis_t *v)
{
    int lowest = both(v, 0) >> 9, highest = lowest;
    for (int i = 1; i < N; i++) {
        int s = both(v, i) >> 9;
        lowest = s < lowest ? s : lowest;
        highest = s > highest ? s : highest;
    }
    int size = highest - lowest + 20;
    if (size < v->sweep_hold) {
        size = v->sweep_hold * 252 / 256;   /* shrinks slowly */
    }
    v->sweep_hold = size;
    v->reach = size + 4 < 200 ? size + 4 : 200;
    v->lowest = lowest;
    v->tint = to_hsv(v->col[0]);
    v->sweep_shown = v->sweep;
    v->sweep += 50;
}

static void show_radar(const vis_t *v, const band_t *b)
{
    bool dim = v->fade < FADE_LONG;
    mix_t mix = dim ? ADD_QUARTER : ADD;
    hsv_t tint = v->tint;
    tint.v = 0;
    corner_t in = { to_rgb(tint), spot_x(16, v->sweep_shown), spot_y(v, 16, v->sweep_shown) };
    corner_t out = { in.c, spot_x(v->reach, v->sweep_shown), spot_y(v, v->reach, v->sweep_shown) };
    for (int j = 1; j <= 32; j++) {
        int a = v->sweep_shown + 128 * j;
        tint.v = (dim ? 128 : 64) * j / 32;
        corner_t in2 = { to_rgb(tint), spot_x(16, a), spot_y(v, 16, a) };
        corner_t out2 = { in2.c, spot_x(v->reach, a), spot_y(v, v->reach, a) };
        draw_quad(b, in, out, in2, out2, mix);
        in = in2;
        out = out2;
    }
    int lit = v->sweep_shown % 4096 * 200 / 4096;
    for (int i = 0; i < N; i++) {
        int r = (both(v, i) >> 9) - v->lowest + 20, y = spot_y(v, r, 8 * i);
        if (in_band(b, y - 4, y + 4)) {
            int x = spot_x(r, 8 * i);
            tint.v = ((200 * i >> 9) + 200 - lit) % 200;
            draw_box(b, x - 4, y - 4, x + 4, y + 4, to_rgb(tint), mix);
        }
    }
}

/* ---- Frames ---- */

void vis_step(vis_t *v)
{
    if (v->trails) {
        v->fade = FADE_TRAILS;
    } else {
        v->fade = v->fade > 0x7FFF ? FADE_NORMAL : v->fade + 100;
    }
    v->darken = clamp(v->darken + (v->fade >> 11), 0, DARKEST);
    v->glow_ready = v->glow_ready && v->fade != FADE_NORMAL;
    v->kept_rows = 0;
    if (v->alternate) {
        v->field ^= 1;
    }

    set_colours(v);
    switch (v->effect) {
    case FILLED_SPECTRUM:
    case MIRRORED_SPECTRUM:
        bands_log(v);
        break;
    case STEREO_LINE:
        find_line_green(v);
        break;
    case WAVE_OVER_BLOCKS:
        count_cells(v, 32, 15, 12);
        break;
    case STEREO_FAN:
        find_fan_size(v);
        break;
    case SIX_BARS:
        v->total = group_bands_or_equal(v);
        break;
    case SOFT_BLOCKS:
        count_cells(v, 16, 30, 11);
        break;
    case PARTING_WAVES:
        find_distance(v);
        break;
    case TRIANGLE_ROWS:
        group_bands(v);
        break;
    case ECHO_RINGS:
        step_rings(v);
        break;
    case WANDERING_PEN:
        step_pen(v);
        break;
    case RAINBOW_TUNNEL:
        step_tunnel(v);
        break;
    case STEREO_SQUARES:
        find_square_sizes(v);
        break;
    case SPINNING_CONES:
        step_cones(v);
        break;
    case RADAR:
        step_radar(v);
        break;
    default:
        break;   /* draws straight from the sound */
    }
    v->new_sound = false;
}

static void show_effect(const vis_t *v, const band_t *b)
{
    switch (v->effect) {
    case FILLED_WAVE:       show_filled_wave(v, b); break;
    case COLOUR_BAR:        show_colour_bar(v, b); break;
    case STEREO_RIBBON:     show_stereo_ribbon(v, b); break;
    case FILLED_SPECTRUM:   show_filled_spectrum(v, b); break;
    case STEREO_RAYS:       show_stereo_rays(v, b); break;
    case SLANTED_WAVE:      show_slanted_wave(v, b); break;
    case WAVE_DISC:         show_wave_disc(v, b); break;
    case THIN_WAVE:         show_thin_wave(v, b); break;
    case MIRRORED_SPECTRUM: show_mirrored_spectrum(v, b); break;
    case STEREO_LINE:       show_stereo_line(v, b); break;
    case WAVE_OVER_BLOCKS:  show_wave_over_blocks(v, b); break;
    case VERTICAL_GLOW:     show_vertical_glow(v, b); break;
    case STEREO_FAN:        show_stereo_fan(v, b); break;
    case SIX_BARS:          show_six_bars(v, b); break;
    case SOFT_BLOCKS:       show_cells(v, b, 16, 30, 16, 10, ADD_QUARTER); break;
    case PARTING_WAVES:     show_parting_waves(v, b); break;
    case STEREO_BAND:       show_stereo_band(v, b); break;
    case TRIANGLE_ROWS:     show_triangle_rows(v, b); break;
    case ECHO_RINGS:        show_rings(v, b); break;
    case WANDERING_PEN:     follow_pen(v, b); break;
    case RAINBOW_TUNNEL:    show_tunnel(v, b); break;
    case STEREO_SQUARES:    show_stereo_squares(v, b); break;
    case SPINNING_CONES:    show_cones(v, b); break;
    case RADAR:             show_radar(v, b); break;
    }
}

/* The last picture faded, or black, then the effect */
static void draw_part(const vis_t *v, uint16_t *buf, int stride, int x0, int y0, int x1, int y1)
{
    band_t b = { buf, stride, x0, y0, x1, y1, v->edge, v->alternate ? v->field : -1, v->scale };
    glow_show(&b, v->glow_ready ? v->glow : NULL, v->glow_rows, v->darken);
    show_effect(v, &b);
}

void vis_draw(vis_t *v, uint16_t *buf, int stride, int x0, int y0, int x1, int y1)
{
    band_t b = { buf, stride, x0, y0, x1, y1, v->edge, v->alternate ? v->field : -1, v->scale };
    int width = vis_width(v), height = vis_height(v);
    draw_part(v, buf, stride, x0, y0, x1, y1);

    /* Kept for the next frame, once, from the top down */
    /* At full size the last band ends at row 512, which isn't a multiple of 3 */
    bool whole = x0 == 0 && x1 == width && y0 % VIS_GLOW_SCALE == 0 &&
                 (y1 % VIS_GLOW_SCALE == 0 || y1 == height);
    if (y0 == v->kept_rows && whole) {
        if (v->glow && v->fade != FADE_NORMAL) {
            glow_keep(&b, v->glow, v->glow_rows);
        }
        v->kept_rows = y1;
        if (y1 == height) {
            v->darken = 0;
            v->glow_ready = v->glow && v->fade != FADE_NORMAL;
        }
    }
}

#ifdef VIS_FULL_SIZE

void vis_draw_part(const vis_t *v, uint16_t *buf, int stride, int x0, int y0, int x1, int y1)
{
    draw_part(v, buf, stride, x0, y0, x1, y1);
}

void vis_drawn(vis_t *v)
{
    v->kept_rows = vis_height(v);
    v->darken = 0;
    v->glow_ready = v->glow && v->fade != FADE_NORMAL;
}

#endif

/* ---- Settings ---- */

void vis_destroy(vis_t *v)
{
    free(v);
}

vis_t *vis_create(uint32_t *glow)
{
    vis_t *v = calloc(1, sizeof(*v));
    if (!v) {
        return NULL;
    }
    v->gain = 256;
    v->fade = FADE_NORMAL;
    v->seed = 7502;
    v->glow = glow;
    v->pen_done = true;
    v->ring_now = 1;   /* the first sound moves the rings to 0, where the PS1's start */
    v->scale = 1;
    v->lines = 512;
    v->cy = 256;
#ifndef VIS_FULL_SIZE
    /* The round window: row y's middle is at y + 0.5, so in halves of a pixel */
    for (int y = 0; y < VIS_H; y++) {
        int dy = abs(2 * y + 1 - VIS_H) - 1, x = 0;
        while ((VIS_H - 2 * x) * (VIS_H - 2 * x) + dy * dy > VIS_H * VIS_H) {
            x++;
        }
        v->edge[y] = (uint8_t)(x > 0 ? x - 1 : 0);
    }
    int words = 0;
    for (int j = 0; j < VIS_H / VIS_GLOW_SCALE; j++) {
        int y = j * VIS_GLOW_SCALE, half = VIS_W / VIS_GLOW_SCALE / 2;
        int edge = v->edge[y] < v->edge[y + VIS_GLOW_SCALE - 1] ? v->edge[y] : v->edge[y + VIS_GLOW_SCALE - 1];
        v->glow_rows[j] = (uint16_t)words;
        words += half - edge / VIS_GLOW_SCALE;   /* pairs of cells */
    }
    v->glow_rows[VIS_H / VIS_GLOW_SCALE] = (uint16_t)words;
    if (words > VIS_GLOW_WORDS) {
        v->glow = NULL;   /* VIS_GLOW_WORDS is wrong for this size of picture */
    }
#endif
    return v;
}

int vis_effect(const vis_t *v)
{
    return v->effect;
}

void vis_set_effect(vis_t *v, int effect)
{
    v->effect = effect;
    memset(&v->work, 0, sizeof(v->work));
    memset(v->peaks, 0, sizeof(v->peaks));
}

const char *vis_name(int effect)
{
    return s_names[effect];
}

void vis_turn_hue(vis_t *v, int turn)
{
    v->hue = (v->hue + turn) & 0xFFFF;
}

void vis_set_gain(vis_t *v, int gain)
{
    v->gain = clamp(gain, 16, 768);
}

bool vis_can_trail(const vis_t *v)
{
    return v->glow != NULL;
}

bool vis_trails(const vis_t *v)
{
    return v->trails;
}

void vis_set_trails(vis_t *v, bool on)
{
    v->trails = on && v->glow;
}

bool vis_alternate_lines(const vis_t *v)
{
    return v->alternate;
}

void vis_set_alternate_lines(vis_t *v, bool on)
{
#ifdef VIS_FULL_SIZE
    v->alternate = on;
#else
    (void)v;   /* the round window starts each frame from black, so there's no last picture to show between lines */
    (void)on;
#endif
}

int vis_scale(const vis_t *v)
{
    return v->scale;
}

void vis_set_scale(vis_t *v, int scale)
{
#ifdef VIS_FULL_SIZE
    v->scale = clamp(scale, 1, VIS_SCALE_MAX);
#else
    (void)v;   /* the round window has its own size */
    (void)scale;
#endif
}

int vis_width(const vis_t *v)
{
    return VIS_W * v->scale;
}

int vis_height(const vis_t *v)
{
#ifdef VIS_FULL_SIZE
    return v->lines * v->scale;
#else
    return VIS_H;
#endif
}

bool vis_ntsc(const vis_t *v)
{
    return v->lines == 480;
}

void vis_set_ntsc(vis_t *v, bool on)
{
#ifdef VIS_FULL_SIZE
    v->lines = on ? 480 : 512;
    v->cy = v->lines / 2;
    v->pen_done = true;   /* the pen's path starts and ends at the picture's edges */
#else
    (void)v;   /* the round window has its own size */
    (void)on;
#endif
}
