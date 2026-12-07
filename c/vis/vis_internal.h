#pragma once

/* Drawing, shared by vis.c and vis_draw.c; not part of the public API */

#include <stdint.h>
#include "vis.h"

/* Picture pixels: 5 bits a colour, as on the PS1, but where RGB565 has them, so a band can go
 * straight to the display. Green's lowest bit stays 0. */
#define PIX_R    0xF800u
#define PIX_G    0x07C0u
#define PIX_B    0x001Fu
#define PIX_STEP 0x0841u   /* one brightness step of all three */

/* Colours in the effects: red | green << 8 | blue << 16, 8 bits each */
typedef uint32_t rgb_t;

/* How a shape mixes with the picture: opaque, or the PS1's modes 0, 1 and 3 */
typedef enum { OPAQUE = -1, HALF = 0, ADD = 1, ADD_QUARTER = 3 } mix_t;

/* The part of the picture being drawn */
typedef struct {
    uint16_t *buf;        /* pixel (x0, y0) */
    int stride;
    int x0, y0, x1, y1;
    int field;            /* -1 draws every row; 0 or 1 only the even or the odd ones */
    int scale;            /* picture pixels to one of the effects' pixels, across and down */
} band_t;

static inline bool in_field(const band_t *b, int y)
{
    return b->field < 0 || (y & 1) == b->field;
}

/* Picture coordinates of the effects' 640 x 512 ones */
static inline int px(const band_t *b, int x) { return x * b->scale; }
static inline int py(const band_t *b, int y) { return y * b->scale; }
/* The line of the effects' picture that a row shows */
static inline int row_line(const band_t *b, int row) { return row / b->scale; }

/* False if none of these lines of the effects' picture are in the band: a quick way out */
static inline bool in_band(const band_t *b, int y0, int y1)
{
    return py(b, y1) + b->scale - 1 >= b->y0 && py(b, y0) < b->y1;
}

/* These take the effects' coordinates. Lines include both ends; the others leave out their right
 * and bottom edges. */
void draw_line(const band_t *b, int x0, int y0, rgb_t c0, int x1, int y1, rgb_t c1, mix_t mix);
void draw_box(const band_t *b, int x0, int y0, int x1, int y1, rgb_t c, mix_t mix);
/* A box that goes from c0 on its left to c1 on its right */
void draw_shaded_box(const band_t *b, int x0, int y0, int x1, int y1, rgb_t c0, rgb_t c1, mix_t mix);

typedef struct {
    rgb_t c;
    int x, y;
} corner_t;

void draw_triangle(const band_t *b, corner_t p, corner_t q, corner_t r, mix_t mix);
/* Corners in the order top left, top right, bottom left, bottom right */
void draw_quad(const band_t *b, corner_t p, corner_t q, corner_t r, corner_t s, mix_t mix);

/* Along one row of the picture, from xa to xb in the effects' coordinates: for effects that
 * draw one line of their picture at a time */
void draw_row(const band_t *b, int row, int xa, rgb_t ca, int xb, rgb_t cb, mix_t mix);

/* Takes `fade` brightness steps off the last picture in the band: all 31 make it black */
void fade_band(const band_t *b, int fade);
