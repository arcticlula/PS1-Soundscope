package io.github.jqssun.airplay.ui

import android.content.Context
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.github.jqssun.airplay.Prefs
import io.github.jqssun.airplay.get
import io.github.jqssun.airplay.observe
import io.github.jqssun.airplay.scope.SoundScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

private const val LABEL_MS = 2400L
private const val HUE_STEP = 0x10000 / 32  // per key event: held, a colour key turns a whole circle in about 2 s

/*
 * SoundScope over the whole screen, in the PS1's 4:3 picture. The remote works like the console's
 * pad: Left/Right change the effect, Up/Down the sensitivity, OK turns long trails on or off, and
 * a colour key, held, turns the colours. A change of the sender's volume (0..1) shows as a label.
 */
@Composable
fun SoundScopeScreen(volume: Float) {
    var label by remember { mutableStateOf<String?>(null) }
    var shown by remember { mutableIntStateOf(0) }  // counts labels, so each one restarts the timer
    fun show(text: String?) {
        label = text
        shown++
    }

    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        show(SoundScope.nativeStepEffect(0))
        focus.requestFocusUntilLanded()
    }
    LaunchedEffect(shown) {
        delay(LABEL_MS)
        label = null
    }
    var volumeSeen by remember { mutableStateOf(false) }
    LaunchedEffect(volume) {
        if (volumeSeen) show("VOLUME  ${(volume * 100).roundToInt()}%")
        volumeSeen = true
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(focus)
            .focusable()
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                val first = event.nativeKeyEvent.repeatCount == 0
                when (event.key) {
                    Key.DirectionRight, Key.DirectionLeft -> {
                        if (first) show(SoundScope.nativeStepEffect(if (event.key == Key.DirectionRight) 1 else -1))
                        true
                    }
                    Key.DirectionUp, Key.DirectionDown -> {
                        val gain = SoundScope.nativeChangeGain(event.key == Key.DirectionUp)
                        show("SENSITIVITY  ${gain * 100 / 256}%")
                        true
                    }
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                        if (first) show(if (SoundScope.nativeToggleTrails()) "LONG TRAILS" else "TRAILS OFF")
                        true
                    }
                    Key.ProgramRed, Key.ProgramGreen, Key.ProgramYellow, Key.ProgramBlue -> {
                        SoundScope.nativeTurnHue(HUE_STEP)
                        true
                    }
                    else -> false
                }
            },
        contentAlignment = Alignment.Center
    ) {
        SoundScopeView(Modifier.fillMaxHeight().aspectRatio(4f / 3f))
        label?.let {
            Text(
                text = it,
                color = Color.White,
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.titleLarge.copy(shadow = Shadow(Color.Black, blurRadius = 8f)),
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 48.dp)
            )
        }
    }
}

/*
 * SoundScope's picture, which the native side draws into a SurfaceView, with the app's SoundScope
 * settings. Only one is drawn at a time: the last one to appear.
 */
@Composable
fun SoundScopeView(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    LaunchedEffect(Unit) {
        val prefs = context.getSharedPreferences(Prefs.NAME, Context.MODE_PRIVATE)
        launch { prefs.observe { this[Prefs.SCOPE_ALTERNATE_LINES] }.collect { SoundScope.nativeSetAlternateLines(it) } }
        launch { prefs.observe { this[Prefs.SCOPE_NTSC] }.collect { SoundScope.nativeSetNtsc(it) } }
        prefs.observe { this[Prefs.SCOPE_DOUBLE_SIZE] }.collect { SoundScope.nativeSetScale(if (it) 2 else 1) }
    }
    val callbacks = remember {
        object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) = SoundScope.nativeAttach(holder.surface)
            override fun surfaceChanged(holder: SurfaceHolder, fmt: Int, w: Int, h: Int) {}
            override fun surfaceDestroyed(holder: SurfaceHolder) = SoundScope.nativeDetach(holder.surface)
        }
    }
    AndroidView(
        factory = { ctx -> SurfaceView(ctx).also { it.holder.addCallback(callbacks) } },
        modifier = modifier
    )
}
