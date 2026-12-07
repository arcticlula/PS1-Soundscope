#pragma once

/*
 * vis: the music effects of the PS1's CD player, 24 of them, ported from ps1/soundscope (its
 * EFFECTS.md explains each one; names and order are the same).
 *
 * vis_step() advances an effect by one frame of the PS1's clock, 50 a second (60 for NTSC). vis_draw() then
 * draws any part of the picture, so the display can be filled a band at a time: with the normal
 * fade each frame starts from black, and no framebuffer is needed. Only long trails need the
 * last picture. They keep a smaller copy of it, the glow.
 *
 * The effects work in the PS1's coordinates, 640 x 512. Only when drawn are they scaled, by
 * 15/32, so its 512 lines (and its 512-sample waves) span the round window. VIS_FULL_SIZE draws
 * them at 1:1 instead, to compare with the original on a computer, or larger (vis_set_scale).
 */

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef VIS_FULL_SIZE
#define VIS_W 640
#define VIS_H 512
#define VIS_SCALE_MAX 2
#else
#define VIS_W 240
#define VIS_H 240
#endif

#define VIS_EFFECTS  24
#define VIS_SAMPLES  512   /* samples per side that the effects draw */
#define VIS_STEP_MS  20

/* The glow: a third of the picture's size, two pixels to a word, only the round window's part */
#define VIS_GLOW_SCALE 3
#define VIS_GLOW_WORDS 2590

typedef struct vis vis_t;

/* About 6 KB. `glow` is VIS_GLOW_WORDS words for long trails, or NULL to do without. They're only
 * read and written a whole word at a time, so they can be in instruction RAM. NULL if there's no
 * memory. */
vis_t *vis_create(uint32_t *glow);
/* Frees what vis_create() took. The glow stays the caller's. */
void vis_destroy(vis_t *v);

int vis_effect(const vis_t *v);
void vis_set_effect(vis_t *v, int effect);   /* 0..VIS_EFFECTS - 1 */
const char *vis_name(int effect);

/* Turns the colours: 0x10000 is a whole turn */
void vis_turn_hue(vis_t *v, int turn);
/* Sensitivity: 16..768, 256 is normal */
void vis_set_gain(vis_t *v, int gain);
/* Long trails on or off; off, they take about 6 s to shorten. Always off without a glow. */
bool vis_can_trail(const vis_t *v);
bool vis_trails(const vis_t *v);
void vis_set_trails(vis_t *v, bool on);
/* Each frame updates only every other line, the even ones then the odd ones, as a real PS1
 * probably does on its interlaced picture: a line is darkened every second frame, so trails last
 * twice as long. Only with VIS_FULL_SIZE, where the caller keeps the picture between frames. */
bool vis_alternate_lines(const vis_t *v);
void vis_set_alternate_lines(vis_t *v, bool on);
/* Only with VIS_FULL_SIZE: draws the picture `scale` times as large, 1..VIS_SCALE_MAX, as an
 * emulator does at a higher resolution. The shapes are the same, but their edges and shading are
 * worked out at the smaller pixels, and lines stay as wide as one of the PS1's. 1 is the PS1's
 * own picture. The caller's picture becomes vis_width() x vis_height(), and starts from black. */
int vis_scale(const vis_t *v);
void vis_set_scale(vis_t *v, int scale);
int vis_width(const vis_t *v);
int vis_height(const vis_t *v);
/* Only with VIS_FULL_SIZE: an NTSC console's picture, 640 x 480, stepped 60 times a second, in
 * place of PAL's 640 x 512 at 50. The effects move a fifth faster, as they do on an NTSC PS1. */
bool vis_ntsc(const vis_t *v);
void vis_set_ntsc(vis_t *v, bool on);

/* The sound to show from the next step: 512 stereo samples, left in the low half of each word,
 * as they'd be on a disc. Sample i goes in place (first + i) & 511: the PS1 keeps them in a ring,
 * so its waves have a jump, which moves. NULL is silence. */
void vis_set_sound(vis_t *v, const volatile uint32_t *samples, uint32_t first);

void vis_step(vis_t *v);

/* Draws the picture from (x0, y0) up to (x1, y1) into `buf`, RGB565 with `stride` pixels a row:
 * buf[0] is (x0, y0). Nothing outside the round window is drawn. For trails, each frame has to
 * be drawn once from top to bottom, in full-width bands a multiple of 3 rows high. */
void vis_draw(vis_t *v, uint16_t *buf, int stride, int x0, int y0, int x1, int y1);

#ifdef VIS_FULL_SIZE
/* Draws a part of the picture as vis_draw() does, but changes nothing in `v`, so several threads
 * can draw parts of one frame at once. Once all of it is drawn, vis_drawn(). */
void vis_draw_part(const vis_t *v, uint16_t *buf, int stride, int x0, int y0, int x1, int y1);
void vis_drawn(vis_t *v);
#endif

#ifdef __cplusplus
}
#endif
