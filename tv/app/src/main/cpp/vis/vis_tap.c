#include <stdlib.h>
#include "vis.h"
#include "vis_tap.h"

#if defined(ESP_PLATFORM)
#include "esp_heap_caps.h"
#include "esp_memory_utils.h"
#endif

#define PERIOD        1764   /* samples from the start of one piece to the next: 40 ms */
#define PERIOD_MS     40
#define PIECES        5      /* the one being written, and up to 160 ms before it */
#define OLDEST        (PIECES - 2)
#define DEFAULT_DELAY 150    /* ms, for speakers that don't say */

/* Instruction RAM takes whole words only: `volatile` keeps the compiler from splitting them */
static volatile uint32_t *s_pieces;
static uint32_t s_pos;       /* in the period; only the writer uses it */
static uint32_t s_done;      /* pieces finished. The next one goes in s_done % PIECES. */
static volatile int s_back;  /* how many pieces ago the effects show */

uint32_t *vis_alloc_words(size_t words)
{
#if defined(ESP_PLATFORM)
    /* Only the part that can't be used as ordinary memory */
    uint32_t *p = heap_caps_malloc(words * sizeof(uint32_t), MALLOC_CAP_EXEC | MALLOC_CAP_32BIT);
    if (p && (!esp_ptr_in_iram(p) || esp_ptr_in_diram_iram(p))) {
        heap_caps_free(p);
        p = NULL;
    }
#else
    uint32_t *p = malloc(words * sizeof(uint32_t));
#endif
    for (size_t i = 0; p && i < words; i++) {
        ((volatile uint32_t *)p)[i] = 0;   /* not memset: it may write bytes */
    }
    return p;
}

bool vis_tap_init(void)
{
    vis_tap_set_delay(0);
    s_pieces = vis_alloc_words(PIECES * VIS_SAMPLES);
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
            volatile uint32_t *out = s_pieces + s_done % PIECES * VIS_SAMPLES + s_pos;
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

const volatile uint32_t *vis_tap_read(uint32_t *number, uint32_t *first)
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
