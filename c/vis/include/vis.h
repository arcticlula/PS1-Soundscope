#pragma once

/*
 * vis: the music effects of the PS1's CD player, 24 of them, ported from the browser version in
 * this repo (EFFECTS.md explains each one; names and order are the same).
 *
 * The picture is the PS1's: 640 x 512 for PAL, 640 x 480 for NTSC. vis_step() advances an effect
 * by one frame of the PS1's clock, 50 a second (60 for NTSC). vis_draw() then draws the frame
 * over the last one, which the caller keeps, as the PS1 keeps its own: the effects fade it out,
 * or with long trails only darken it a little.
 */

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define VIS_W 640          /* the picture, before vis_set_scale() */
#define VIS_H 512          /* PAL's lines; NTSC has 480 */
#define VIS_SCALE_MAX 2

#define VIS_EFFECTS  24
#define VIS_SAMPLES  512   /* samples per side that the effects draw */
#define VIS_STEP_MS  20

typedef struct vis vis_t;

/* About 5.5 KB. NULL if there's no memory. */
vis_t *vis_create(void);
void vis_destroy(vis_t *v);

int vis_effect(const vis_t *v);
void vis_set_effect(vis_t *v, int effect);   /* 0..VIS_EFFECTS - 1 */
const char *vis_name(int effect);

/* Turns the colours: 0x10000 is a whole turn */
void vis_turn_hue(vis_t *v, int turn);
/* Sensitivity: 16..768, 256 is normal */
void vis_set_gain(vis_t *v, int gain);
/* Long trails on or off; off, they take about 6 s to shorten */
bool vis_trails(const vis_t *v);
void vis_set_trails(vis_t *v, bool on);
/* Each frame updates only every other line, the even ones then the odd ones, as a real PS1
 * probably does on its interlaced picture: a line is darkened every second frame, so trails last
 * twice as long. */
bool vis_alternate_lines(const vis_t *v);
void vis_set_alternate_lines(vis_t *v, bool on);
/* Draws the picture `scale` times as large, 1..VIS_SCALE_MAX, as an
 * emulator does at a higher resolution. The shapes are the same, but their edges and shading are
 * worked out at the smaller pixels, and lines stay as wide as one of the PS1's. 1 is the PS1's
 * own picture. The caller's picture becomes vis_width() x vis_height(), and starts from black. */
int vis_scale(const vis_t *v);
void vis_set_scale(vis_t *v, int scale);
int vis_width(const vis_t *v);
int vis_height(const vis_t *v);
/* An NTSC console's picture, 640 x 480, stepped 60 times a second, in
 * place of PAL's 640 x 512 at 50. The effects move a fifth faster, as they do on an NTSC PS1. */
bool vis_ntsc(const vis_t *v);
void vis_set_ntsc(vis_t *v, bool on);

/* The sound to show from the next step: 512 stereo samples, left in the low half of each word,
 * as they'd be on a disc. Sample i goes in place (first + i) & 511: the PS1 keeps them in a ring,
 * so its waves have a jump, which moves. NULL is silence. */
void vis_set_sound(vis_t *v, const uint32_t *samples, uint32_t first);

void vis_step(vis_t *v);

/* Draws the picture from (x0, y0) up to (x1, y1) into `buf`, RGB565 with `stride` pixels a row:
 * buf[0] is (x0, y0), and it holds what the last frame left there. It changes nothing in `v`, so
 * several threads can draw parts of one frame at once. Once all of it is drawn, vis_drawn(). */
void vis_draw(const vis_t *v, uint16_t *buf, int stride, int x0, int y0, int x1, int y1);
void vis_drawn(vis_t *v);

#ifdef __cplusplus
}
#endif
