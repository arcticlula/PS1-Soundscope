# PS1 Soundscope (TV)

My fork of [android-airplay-server](https://github.com/jqssun/android-airplay-server) for the living-room TV (Sony BRAVIA 4K VH2, Google TV, Android 12, 32-bit ARM). It's an AirPlay speaker called "PS1 Soundscope": pick it as the Mac's sound output, and the TV plays the sound and shows the PS1 CD player's SoundScope effects drawn from it.

The C port it draws with is in the repo's [`c/vis`](../c/vis), and `c/vis/vis_tables.h` holds three of the BIOS's number tables. Other SoundScope projects online use the real names and numbers, so I'm fine with those being in here. The app is GPL-3.0 like the original.

## What the fork changes

| File | Change |
|---|---|
| The repo's `c/vis/` (was `cpp/vis/`) | The SoundScope C port, copied from my first C port on 2026-12-03, and since 12-07 in the repo's `c/vis`, with `vis_destroy` added. Also since 12-07 it draws only the PS1's own picture: the round window, its glow and `VIS_FULL_SIZE` are gone, and trails darken the last picture, which the app keeps. A fix in `vis.c`: Rings moved its rings one sound late; the PS1 starts them at ring 0 and moves them with each new sound. Added: alternate lines (`vis_set_alternate_lines`), where each frame fades and draws only the even or the odd lines, as the browser version's option does. Twice the resolution (`vis_set_scale`): the picture is 1280 × 1024 and shapes are drawn at the smaller pixels, as an emulator does at a higher resolution, with lines as wide as one PS1 pixel. `vis_draw` draws a band of a frame without changing anything, so threads can draw bands at once, and `vis_drawn` ends the frame. NTSC (`vis_set_ntsc`): the picture is 640 × 480 with its middle at line 240, and the colour bar and filled spectrum use the NTSC console's sizes (40 and 60 in place of 47 and 71), as the browser version's NTSC option does. |
| `cpp/scope.cpp`, `scope.h` | A thread that steps the effects 60 times a second at 640 × 480 (NTSC) or 50 at 640 × 512 (PAL), draws each frame at that size or twice it into a Surface, in 3 bands at once (two helper threads), plus the JNI calls for the controls |
| `cpp/audio_output.h` | Hands each block of sound to SoundScope as it goes to the speaker (before the volume), and tells it the output's delay |
| `cpp/CMakeLists.txt` | Builds the repo's `c/vis/` with `-fwrapv` |
| `cpp/vis_tap.c`, `vis_tap.h` | Keeps a piece of the sound sent to the speaker every 40 ms, and gives SoundScope the one being heard. It was part of the C port until 12-07. |
| `ui/SoundScopeScreen.kt`, `scope/SoundScope.kt` | The full-screen 4:3 view and the remote's keys. `SoundScopeView` is the picture itself, used there and in the small window. |
| `ui/SettingsScreen.kt`, `Prefs.kt` | A SoundScope section with "Alternate lines" (`scope_alternate_lines`), "Twice the resolution" (`scope_double_size`) and "60 Hz (NTSC)" (`scope_ntsc`), all on by default. The Sony TV's screen runs only at 60 Hz, so at PAL's 50 fps every fifth frame shows twice (seen in a screen recording, 12-03). |
| `ui/MainScreen.kt` | While sound alone is streaming, shows SoundScope. Back shows the receiver's own screen, with SoundScope in a small window in place of the cover art; it has the focus, and OK opens it over the whole screen again. On any tab, Left with nothing further left (any row in Settings) moves the focus to that tab in the bottom bar, so getting out of the long Settings list doesn't take Down all the way to its end. |
| `build.gradle.kts`, `Prefs.kt`, `strings.xml` | Package `pt.lulalab.soundscope`, name "PS1 Soundscope", port 7300 (Sony's own AirPlay holds 7000). `-Pabis=armeabi-v7a` builds only the TV's ABI. "Sync sender volume" (`sync_client_volume`) is off by default. The TV's Android music volume is the volume of its HDMI inputs, but this app's sound ignores it: with sync on, the Mac's volume keys did nothing here and pushed the HDMI volume to 100 (12-03). Off, the app turns the sound down itself, after SoundScope reads it. The audio buffer is a fixed 500 ms by default (`audio_auto_buffer` off, `audio_cushion_ms` 500): the adaptive one, about 135 ms, ran dry and the song stuck. |
| `service/AirPlayService.kt`, `MainActivity.kt` | Android TV doesn't pass the volume keys to apps. While the app is on screen, a press that changes the TV's volume steps the Mac's volume over DACP instead, and the TV's volume goes back where it was. |
| `ui/MainScreen.kt`, `ui/SoundScopeScreen.kt` | The "Receiver" volume slider shows only with sync on, since it sets the TV's HDMI volume. SoundScope shows the Mac's volume for a moment when it changes. |
| `cpp/android_dnssd_shim.c`, `patches/UxPlay/0010-per-receiver-pairing-id.patch` | Each install has its own pairing ID, sent as `pi` and `psi` in the Bonjour record and in `/info`: UxPlay's shared ID with its last 12 digits replaced by the device id. With UxPlay's shared `pi` and no `psi`, macOS logged "Ignoring device found without pairing ID", and once its record of the app went bad for days: every pick failed at once (-16727) until `sudo killall AirPlayXPCHelper` (12-07). |
| `service/AirPlayService.kt`, `Prefs.kt` | A sender that has no volume saved for the receiver asks for it. The original answered 0 dB (full), and played at full until the sender set one, so the first connection after the new pairing ID was at full volume (12-07). Now the app saves the last volume a sender set above the bottom (`last_client_volume`, -20 dB until there is one) and uses it for both. |
| `release.sh` | Builds the release APK for GitHub, signed with my own key |

## Remote

| Key | What it does |
|---|---|
| Left / Right | Previous or next effect |
| Up / Down | More or less sensitive |
| OK | Long trails on or off |
| Red, green, yellow or blue (hold) | Turns the colours |
| Volume + / − | The Mac's volume; the TV's own volume stays where it was. At the TV's volume 0 or 100 the TV reports a press as no change, which counts as − or + |
| Back | The receiver's own screen, with SoundScope in a small window: OK brings it back |

## Build and install

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk   # the SDK is in /opt/homebrew/share/android-commandlinetools (local.properties)
./gradlew assembleDebug -Pabis=armeabi-v7a   # about 3 min the first time, then seconds
adb -s <tv-ip>:5555 install -r app/build/outputs/apk/debug/app-debug.apk
# lets it come to the front when a stream starts
adb -s <tv-ip>:5555 shell appops set pt.lulalab.soundscope SYSTEM_ALERT_WINDOW allow
```

`./release.sh` builds the APK for a GitHub release: all three ABIs (arm64-v8a, armeabi-v7a, x86_64), signed with my release key. The top of the script says where the key and its password are. Debug builds are signed with another key, so to go between a debug and a release install, uninstall first (that loses the app's settings).

## Checks

`../c/test/run.sh` draws all 24 effects with the C port at full size and with the browser version (`../web`, BIOS tables), using the test CD's sounds at the TV's speed (new sound every second frame), and compares every pixel: 5 sounds × 7 settings (two with alternate lines, two NTSC) × 100 frames per effect. It should say `84000 of 84000 frames identical`. It takes about 4 minutes and needs Node 22+ and `cc`.

`../c/test/run.sh` only checks the PS1's own resolution (`vis_set_scale` 1). Twice the resolution has nothing to compare with.

`adb logcat -s SoundScope` prints the picture size, frame rate and drawing time every 5 s. On the TV (12-03) it held 50 fps on every effect at 640 × 512, at 3–7 ms a frame. Drawing at 1280 × 1024 on one of its cores took up to 13.8 ms, and 19 ms with long trails and alternate lines off, so the frame is drawn in 3 bands at once, which takes up to about 9 ms (measured with a test program over adb, not in the app).

Settings over adb work as in the original's README, with the new package: `adb shell am broadcast -a io.github.jqssun.airplay.LIST_SETTINGS -n pt.lulalab.soundscope/io.github.jqssun.airplay.SettingsReceiver`.
