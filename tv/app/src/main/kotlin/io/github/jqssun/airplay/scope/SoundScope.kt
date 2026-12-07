package io.github.jqssun.airplay.scope

import android.view.Surface

// SoundScope's native side (cpp/scope.cpp): the PS1 CD player's effects, drawn from the sound being played
object SoundScope {
    init {
        System.loadLibrary("airplay_native")
    }

    // starts drawing into the surface, in place of any earlier one
    external fun nativeAttach(surface: Surface)

    // stops drawing into the surface, if it's still the one being drawn into
    external fun nativeDetach(surface: Surface)

    // +1 next, -1 previous, 0 the current one; returns its label, "NAME  n/24"
    external fun nativeStepEffect(delta: Int): String?

    // returns whether long trails are on now
    external fun nativeToggleTrails(): Boolean

    // 0x10000 is a whole turn
    external fun nativeTurnHue(turn: Int)

    // returns the sensitivity, 256 being normal
    external fun nativeChangeGain(up: Boolean): Int

    // each frame updates only the even or the odd lines, so trails last twice as long
    external fun nativeSetAlternateLines(on: Boolean)

    // 1: the PS1's own pixels; 2: twice as many across and down, with finer edges and shading
    external fun nativeSetScale(scale: Int)

    // NTSC: 640 x 480, 60 frames a second; PAL: 640 x 512, 50
    external fun nativeSetNtsc(on: Boolean)
}
