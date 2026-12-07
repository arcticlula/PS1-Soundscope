#ifndef SCOPE_H
#define SCOPE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Hands SoundScope the sound as it goes to the output: 16-bit frames at 44.1 kHz. Only stereo is
 * kept. From the audio callback, one thread at a time. */
void scope_tap(const int16_t *pcm, int32_t frames, int channels);

/* How long the output takes to play what it's handed, in ms, so the picture matches the sound */
void scope_set_delay(int ms);

#ifdef __cplusplus
}
#endif

#endif  // SCOPE_H
