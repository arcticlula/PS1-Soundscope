/*
 * Runs the TV fork's effects (vis/, VIS_FULL_SIZE) on cases read from stdin and writes every
 * frame's 640 x 512 RGB565 picture to stdout, for compare.mjs. NTSC fills only the top 480 rows.
 *
 * Case:  int32 effect (-1 ends), gain, hue, trails, alternate lines, NTSC, frames
 * Frame: int32 load; if load, uint32 first and 512 words (left in the low half)
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "vis.h"
#include "vis_tap.h"

static int read_all(void *p, size_t n)
{
    return fread(p, 1, n, stdin) == n;
}

int main(void)
{
    static uint16_t picture[VIS_W * VIS_H];
    static uint32_t words[VIS_SAMPLES];
    uint32_t *glow = vis_alloc_words(VIS_GLOW_WORDS);
    int32_t head[7];
    while (read_all(head, sizeof(head)) && head[0] >= 0) {
        vis_t *v = vis_create(glow);
        vis_set_effect(v, head[0]);
        vis_set_gain(v, head[1]);
        vis_turn_hue(v, head[2]);
        vis_set_trails(v, head[3] != 0);
        vis_set_alternate_lines(v, head[4] != 0);
        vis_set_ntsc(v, head[5] != 0);
        memset(picture, 0, sizeof(picture));
        for (int f = 0; f < head[6]; f++) {
            int32_t load;
            uint32_t first;
            if (!read_all(&load, 4)) return 1;
            if (load) {
                if (!read_all(&first, 4) || !read_all(words, sizeof(words))) return 1;
                vis_set_sound(v, words, first);
            }
            vis_step(v);
            vis_draw(v, picture, VIS_W, 0, 0, VIS_W, vis_height(v));
            fwrite(picture, sizeof(picture), 1, stdout);
        }
        free(v);
    }
    return 0;
}
