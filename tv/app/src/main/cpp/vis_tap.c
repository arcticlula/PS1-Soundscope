#include <stdlib.h>
#include "vis.h"
#include "vis_tap.h"

#define PERIOD        1764   /* samples from the start of one piece to the next: 40 ms */
#define PERIOD_MS     40
#define PIECES        5      /* the one being written, and up to 160 ms before it */
#define OLDEST        (PIECES - 2)
#define DEFAULT_DELAY 150    /* ms, for speakers that don't say */

static uint32_t *s_pieces;
static uint32_t s_pos;       /* in the period; only the writer uses it */
static uint32_t s_done;      /* pieces finished. The next one goes in s_done % PIECES. */
static volatile int s_back;  /* how many pieces ago the effects show */

bool vis_tap_init(void)
{
    vis_tap_set_delay(0);
    s_pieces = calloc(PIECES * VIS_SAMPLES, sizeof(uint32_t));
    return s_pieces != NULL;
}

void vis_tap_set_delay(int ms)
{
    /* The newest finished piece is half a period old on average, so this rounds to the nearest */
    int back = (ms > 0 ? ms : DEFAULT_DELAY) / PERIOD_MS;
    s_back = back > OLDEST ? OLDEST : back;
}

void vis_tap_write(const void *pcm, size_t bytes)
{
    if (!s_pieces) {
        return;
    }
    const int16_t *in = pcm;
    size_t left = bytes / 4;
    while (left > 0) {
        uint32_t part = s_pos < VIS_SAMPLES ? VIS_SAMPLES - s_pos : PERIOD - s_pos;
        part = part < left ? part : left;
        if (s_pos < VIS_SAMPLES) {
            uint32_t *out = s_pieces + s_done % PIECES * VIS_SAMPLES + s_pos;
            for (uint32_t i = 0; i < part; i++) {
                out[i] = (uint16_t)in[2 * i] | (uint32_t)(uint16_t)in[2 * i + 1] << 16;
            }
            if (s_pos + part == VIS_SAMPLES) {
                __atomic_store_n(&s_done, s_done + 1, __ATOMIC_RELEASE);
            }
        }
        in += 2 * part;
        left -= part;
        s_pos = (s_pos + part) % PERIOD;
    }
}

const uint32_t *vis_tap_read(uint32_t *number, uint32_t *first)
{
    uint32_t done = __atomic_load_n(&s_done, __ATOMIC_ACQUIRE), back = (uint32_t)s_back;
    if (!s_pieces || done <= back) {
        return NULL;
    }
    uint32_t piece = done - 1 - back;
    *number = piece;
    *first = piece * PERIOD;
    return s_pieces + piece % PIECES * VIS_SAMPLES;
}
