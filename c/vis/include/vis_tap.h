#pragma once

/*
 * The sound the effects show. The player writes everything it sends to its speaker, which
 * plays it a little later. To match what you hear, this keeps a short piece of the sound every
 * 40 ms (25 a second, the PS1's second fastest setting), and gives the effects one from a moment
 * ago.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Memory that's only read and written a whole word at a time. With ESP-IDF (ESP_PLATFORM) it
 * comes from what's left of the instruction RAM, so it takes nothing from the ordinary heap;
 * elsewhere it's malloc(). NULL if there isn't enough; it's never freed. */
uint32_t *vis_alloc_words(size_t words);

/* False if there's no memory, and then there's never any sound */
bool vis_tap_init(void);

/* Sound as it's sent: 44.1 kHz, 16-bit stereo. From one task. */
void vis_tap_write(const void *pcm, size_t bytes);

/* How long the speaker takes to play what it's sent, or 0 if it hasn't said */
void vis_tap_set_delay(int ms);

/* About what's being heard: VIS_SAMPLES samples for vis_set_sound(), and the `first` it wants.
 * `number` goes up with each new piece. Use it straight away: it's written over later. NULL if
 * there's none yet. From another task. */
const volatile uint32_t *vis_tap_read(uint32_t *number, uint32_t *first);

#ifdef __cplusplus
}
#endif
