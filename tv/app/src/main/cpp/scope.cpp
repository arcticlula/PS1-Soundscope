/*
 * SoundScope: the PS1 CD player's music effects (vis, the C port), drawn from the AirPlay
 * sound as it's played. A thread steps the effects 60
 * times a second at 640 x 480, like an NTSC console, or 50 at 640 x 512, like a PAL one, and
 * shows each frame on a Surface at that size or twice it. The display scales it to the 4:3 view.
 */
#include <android/log.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>
#include <dlfcn.h>
#include <jni.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <mutex>
#include <thread>
#include <vector>

#include "scope.h"
#include "vis.h"
#include "vis_tap.h"

namespace {

constexpr uint32_t MAX_STEPS = 3;    // after a slow frame it catches up this far; further back, it skips
constexpr uint32_t SILENT_MS = 200;  // no new sound for this long: the effects go flat, as when a CD pauses
constexpr int GAIN_MIN = 16, GAIN_MAX = 768;
constexpr int REPORT_FRAMES = 250;   // logs the frame rate and drawing time every 250 frames
// Each frame is drawn in this many bands at once. At twice the size, the slowest effects take
// up to 19 ms on one of the TV's cores, and a frame has 20.
constexpr int BANDS = 3;

std::once_flag g_tapReady;

std::mutex g_lock;  // guards g_vis, g_gain, g_alternate, g_scale and g_ntsc: the UI changes them while the thread draws
vis_t *g_vis;       // made once and kept, so the effect and colours stay when the screen comes back
int g_gain = 256;
bool g_alternate = true;  // the setting's default (Prefs.SCOPE_ALTERNATE_LINES)
int g_scale = 2;          // the setting's default (Prefs.SCOPE_DOUBLE_SIZE); the thread applies it
bool g_ntsc = true;       // the setting's default (Prefs.SCOPE_NTSC); the thread applies it

std::mutex g_threadLock;  // guards g_thread and g_window
std::thread g_thread;
std::atomic<bool> g_running{false};
ANativeWindow *g_window;

void tapInit() {
    std::call_once(g_tapReady, [] { vis_tap_init(); });
}

vis_t *visLocked() {  // caller holds g_lock
    if (!g_vis) {
        g_vis = vis_create(vis_alloc_words(VIS_GLOW_WORDS));
        // like the console: a random effect the first time
        if (g_vis) {
            vis_set_effect(g_vis, (int)(time(nullptr) % VIS_EFFECTS));
            vis_set_alternate_lines(g_vis, g_alternate);
        }
    }
    return g_vis;
}

uint32_t nowMs() {
    using namespace std::chrono;
    return (uint32_t)duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}

uint64_t nowUs() {
    using namespace std::chrono;
    return (uint64_t)duration_cast<microseconds>(steady_clock::now().time_since_epoch()).count();
}

// Asks for a display mode at the effects' rate, which movement needs to look even. The Sony TV
// has only 60 Hz. API 30+, so looked up.
void preferRate(ANativeWindow *window, int fps) {
    using SetFrameRate = int32_t (*)(ANativeWindow *, float, int8_t);
    static auto setFrameRate = (SetFrameRate)dlsym(RTLD_DEFAULT, "ANativeWindow_setFrameRate");
    if (setFrameRate) setFrameRate(window, (float)fps, 1 /* FIXED_SOURCE */);
}

// Draws a frame in BANDS bands at once: the calling thread the top one, a helper each of the others
class Painters {
public:
    Painters() {
        for (int k = 1; k < BANDS; k++) helpers_.emplace_back([this, k] { work(k); });
    }

    ~Painters() {
        {
            std::lock_guard<std::mutex> lk(lock_);
            stop_ = true;
        }
        start_.notify_all();
        for (auto &t : helpers_) t.join();
    }

    // Returns once the whole picture is drawn
    void draw(const vis_t *v, uint16_t *picture, int width, int height) {
        {
            std::lock_guard<std::mutex> lk(lock_);
            v_ = v;
            picture_ = picture;
            width_ = width;
            height_ = height;
            pending_ = BANDS - 1;
            frame_++;
        }
        start_.notify_all();
        drawBand(0);
        std::unique_lock<std::mutex> lk(lock_);
        done_.wait(lk, [this] { return pending_ == 0; });
    }

private:
    void drawBand(int k) {
        const int y0 = height_ * k / BANDS, y1 = height_ * (k + 1) / BANDS;
        vis_draw_part(v_, picture_ + (size_t)y0 * width_, width_, 0, y0, width_, y1);
    }

    void work(int k) {
        uint32_t seen = 0;
        std::unique_lock<std::mutex> lk(lock_);
        for (;;) {
            start_.wait(lk, [&] { return stop_ || frame_ != seen; });
            if (stop_) return;
            seen = frame_;
            lk.unlock();
            drawBand(k);
            lk.lock();
            if (--pending_ == 0) done_.notify_one();
        }
    }

    std::mutex lock_;  // guards everything below; the bands are drawn without it
    std::condition_variable start_, done_;
    std::vector<std::thread> helpers_;
    uint32_t frame_ = 0;
    int pending_ = 0;  // helpers still drawing this frame
    bool stop_ = false;
    const vis_t *v_ = nullptr;
    uint16_t *picture_ = nullptr;
    int width_ = 0, height_ = 0;
};

void run(ANativeWindow *window) {
    Painters painters;
    // kept between frames: long trails fade the last picture rather than start from black
    std::vector<uint16_t> picture;
    int width = 0, height = 0;
    // step k is due at clockAt + k / fps seconds; the clock starts again when the rate changes
    int fps = 0;
    uint64_t clockAt = 0, steppedTo = 0;
    uint32_t piece = UINT32_MAX, pieceAt = nowMs() - SILENT_MS;
    bool silent = false;
    uint32_t frames = 0, skipped = 0, reportAt = nowMs();
    int64_t effectsUs = 0, screenUs = 0, worstUs = 0;
    int effect = 0, loudest = 0;  // the loudest sample since the last report
    bool ntsc = false;
    while (g_running.load()) {
        {
            std::lock_guard<std::mutex> lk(g_lock);
            ntsc = g_ntsc;
        }
        if (fps != (ntsc ? 60 : 1000 / VIS_STEP_MS)) {
            fps = ntsc ? 60 : 1000 / VIS_STEP_MS;
            preferRate(window, fps);
            clockAt = nowUs();
            steppedTo = 0;
        }
        const uint64_t due = (nowUs() - clockAt) * fps / 1000000;
        if (due <= steppedTo) {
            const uint64_t next = clockAt + ((steppedTo + 1) * 1000000 + fps - 1) / fps, at = nowUs();
            if (next > at) std::this_thread::sleep_for(std::chrono::microseconds(next - at));
            continue;
        }
        const uint32_t steps = (uint32_t)(due - steppedTo);
        steppedTo = due;
        skipped += steps - 1;
        const uint32_t now = nowMs();
        const auto began = std::chrono::steady_clock::now();
        auto since = [](std::chrono::steady_clock::time_point t) {
            return (int64_t)std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - t).count();
        };
        {
            std::lock_guard<std::mutex> lk(g_lock);
            vis_t *v = visLocked();
            if (!v) return;
            uint32_t number, first;
            const volatile uint32_t *samples = vis_tap_read(&number, &first);
            if (samples && number != piece) {
                piece = number;
                pieceAt = now;
                silent = false;
                vis_set_sound(v, samples, first);
                for (int i = 0; i < VIS_SAMPLES; i++) {
                    const uint32_t both = samples[i];
                    loudest = std::max({loudest, std::abs((int)(int16_t)both), std::abs((int)(int16_t)(both >> 16))});
                }
            } else if (!silent && now - pieceAt >= SILENT_MS) {
                silent = true;
                vis_set_sound(v, nullptr, 0);
            }
            if (vis_ntsc(v) != ntsc) vis_set_ntsc(v, ntsc);
            for (uint32_t i = 0; i < steps && i < MAX_STEPS; i++) vis_step(v);
            if (vis_scale(v) != g_scale) vis_set_scale(v, g_scale);
            if (vis_width(v) != width || vis_height(v) != height) {
                width = vis_width(v);
                height = vis_height(v);
                picture.assign((size_t)width * height, 0);
                ANativeWindow_setBuffersGeometry(window, width, height, WINDOW_FORMAT_RGB_565);
            }
            painters.draw(v, picture.data(), width, height);
            vis_drawn(v);
            effect = vis_effect(v);
        }
        const int64_t drawn = since(began);
        ANativeWindow_Buffer out;
        if (ANativeWindow_lock(window, &out, nullptr) == 0) {
            auto *dst = static_cast<uint16_t *>(out.bits);
            const int w = std::min(out.width, width), h = std::min(out.height, height);
            for (int y = 0; y < h; y++) {
                memcpy(dst + (size_t)y * out.stride, picture.data() + (size_t)y * width, w * sizeof(uint16_t));
            }
            ANativeWindow_unlockAndPost(window);
        }
        const int64_t total = since(began);
        effectsUs += drawn;
        screenUs += total - drawn;
        worstUs = std::max(worstUs, total);
        if (++frames == REPORT_FRAMES) {
            const uint32_t at = nowMs();
            __android_log_print(ANDROID_LOG_INFO, "SoundScope",
                                "effect %d at %dx%d %s: %.1f fps, %u steps skipped, effects %.1f ms + to screen %.1f ms "
                                "(worst frame %.1f), sound %s, loudest %.1f dBFS",
                                effect + 1, width, height, ntsc ? "NTSC" : "PAL",
                                frames * 1000.0f / (float)(at - reportAt), skipped,
                                effectsUs / 1000.0f / frames, screenUs / 1000.0f / frames,
                                worstUs / 1000.0f, silent ? "silent" : "playing",
                                loudest ? 20.0f * std::log10(loudest / 32768.0f) : -INFINITY);
            frames = skipped = 0;
            loudest = 0;
            effectsUs = screenUs = worstUs = 0;
            reportAt = at;
        }
    }
}

void detachLocked() {  // caller holds g_threadLock
    if (g_thread.joinable()) {
        g_running.store(false);
        g_thread.join();
    }
    if (g_window) {
        ANativeWindow_release(g_window);
        g_window = nullptr;
    }
}

}  // namespace

extern "C" void scope_tap(const int16_t *pcm, int32_t frames, int channels) {
    if (channels != 2) return;
    tapInit();
    vis_tap_write(pcm, (size_t)frames * 2 * sizeof(int16_t));
}

extern "C" void scope_set_delay(int ms) {
    tapInit();
    vis_tap_set_delay(ms);
}

extern "C" JNIEXPORT void JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeAttach(JNIEnv *env, jobject, jobject surface) {
    ANativeWindow *window = ANativeWindow_fromSurface(env, surface);
    if (!window) return;
    std::lock_guard<std::mutex> lk(g_threadLock);
    detachLocked();
    g_window = window;
    g_running.store(true);
    g_thread = std::thread(run, window);
}

// Stops drawing into the surface, if it's still the one being drawn into
extern "C" JNIEXPORT void JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeDetach(JNIEnv *env, jobject, jobject surface) {
    ANativeWindow *window = ANativeWindow_fromSurface(env, surface);
    std::lock_guard<std::mutex> lk(g_threadLock);
    if (window == g_window) detachLocked();
    if (window) ANativeWindow_release(window);
}

// Next (+1) or previous (-1) effect; returns its label, "NAME  n/24"
extern "C" JNIEXPORT jstring JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeStepEffect(JNIEnv *env, jobject, jint delta) {
    std::lock_guard<std::mutex> lk(g_lock);
    vis_t *v = visLocked();
    if (!v) return nullptr;
    const int effect = ((vis_effect(v) + delta) % VIS_EFFECTS + VIS_EFFECTS) % VIS_EFFECTS;
    if (delta != 0) vis_set_effect(v, effect);
    char label[64];
    snprintf(label, sizeof(label), "%s  %d/%d", vis_name(effect), effect + 1, VIS_EFFECTS);
    return env->NewStringUTF(label);
}

// Long trails on or off; returns whether they're on now
extern "C" JNIEXPORT jboolean JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeToggleTrails(JNIEnv *, jobject) {
    std::lock_guard<std::mutex> lk(g_lock);
    vis_t *v = visLocked();
    if (!v || !vis_can_trail(v)) return JNI_FALSE;
    vis_set_trails(v, !vis_trails(v));
    return vis_trails(v) ? JNI_TRUE : JNI_FALSE;
}

// Turns the colours; 0x10000 is a whole turn
extern "C" JNIEXPORT void JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeTurnHue(JNIEnv *, jobject, jint turn) {
    std::lock_guard<std::mutex> lk(g_lock);
    if (vis_t *v = visLocked()) vis_turn_hue(v, turn);
}

// Sensitivity up or down by about an eighth; returns it, 256 being normal
extern "C" JNIEXPORT jint JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeChangeGain(JNIEnv *, jobject, jboolean up) {
    std::lock_guard<std::mutex> lk(g_lock);
    vis_t *v = visLocked();
    if (!v) return g_gain;
    const int step = (g_gain >> 3) + 1;
    g_gain = std::clamp(up ? g_gain + step : g_gain - step, GAIN_MIN, GAIN_MAX);
    vis_set_gain(v, g_gain);
    return g_gain;
}

// Every other line a frame, or every line
extern "C" JNIEXPORT void JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeSetAlternateLines(JNIEnv *, jobject, jboolean on) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_alternate = on;
    if (g_vis) vis_set_alternate_lines(g_vis, on);
}

// 1: the PS1's own pixels; 2: twice as many across and down. The thread changes it before its next frame.
extern "C" JNIEXPORT void JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeSetScale(JNIEnv *, jobject, jint scale) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_scale = std::clamp((int)scale, 1, VIS_SCALE_MAX);
}

// NTSC (640 x 480, 60 frames a second) or PAL (640 x 512, 50). The thread changes it before its next frame.
extern "C" JNIEXPORT void JNICALL
Java_io_github_jqssun_airplay_scope_SoundScope_nativeSetNtsc(JNIEnv *, jobject, jboolean on) {
    std::lock_guard<std::mutex> lk(g_lock);
    g_ntsc = on;
}
