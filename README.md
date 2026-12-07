# PS1 Soundscope

How the music visualizer in my SCPH-7502's BIOS works, and my own versions of it: in the browser, in C, and on my TV as an AirPlay speaker.

![Six of the 24 effects: Rings, Mirrored spectrum, Flower disc, Triangles, Cylinders and Rainbow tunnel](captures/soundscope.gif)

- **To see the effects,** open [PS1 Soundscope on my website](https://lulalab.pt/#/projects/soundscope) (see [Browser version](#browser-version)).
- **To learn how they work,** read [EFFECTS.md](EFFECTS.md).
- **To see them on a TV,** install the app from [Releases](https://github.com/arcticlula/PS1-Soundscope/releases/latest) (see [TV](#tv)).

| File or folder | What it is |
|---|---|
| [web/](web) | The browser version, "PS1 Soundscope": `soundscope.html` is the finished page, and `src/` is its code |
| [EFFECTS.md](EFFECTS.md) | How the sound, colours, buttons and all 24 effects work, plus advice for building a new version |
| [c/](c) | The C port (`c/vis`), which the TV app draws with (see [C port](#c-port)) |
| [tv/](tv) | The TV app: an AirPlay speaker for Android TV that shows the effects with what it plays (see [TV](#tv)) |
| [tools/reference.py](tools/reference.py) | All 24 effects in Python. To port them, start here or from [web/src/scope.js](web/src/scope.js), which does the same in JavaScript and adds the controls. |
| [captures/](captures) | Pictures: `as-on-a-console.png` (the model, without the emulator's line bugs), `reactions.png` (every effect with 11 sounds), `trails-and-other-colours.png`, `bios-vs-model.png`, `all-effects.png`, and two emulator pictures of each effect (`eNNa.png`, `eNNb.png`, by position). From the browser version: `browser-mp3.png` (every effect with my mono MP3) and `browser-demo.png` (with the stereo demo tune). For this README: `soundscope.gif` (made by `node tools/make_gif.mjs`), `browser-page.png` and `tv-stereo-squares.png` (from the TV). |
| [disc/](disc) | The test CD: nine tracks of sounds I generated. `tracks.json` lists them, and `python3 -I tools/make_test_disc.py disc` makes the image. |
| [tables.json](tables.json) | The BIOS's three number tables. The browser page and the C port contain them too. |
| [tools/](tools) | The other scripts (see below) |
| `private/` | **Parts of Sony's BIOS, not in the repo. Don't share this folder.** Mine has a memory dump and the converted code. |

The scripts also need a BIOS dump, `private/scph7502-bios-4.1E.bin` (or set `BIOS` to its path). Don't share that either.

## Browser version

It runs on my website, [lulalab.pt](https://lulalab.pt/#/projects/soundscope). Or double-click `web/soundscope.html`: it's one file that works offline. Either way, your music stays on your computer. It contains the BIOS's three number tables (`tables.json`). Other SoundScope projects online use the real names and numbers, so I'm fine sharing those (the rest of `private/` stays private). `node web/build.mjs <file>` writes the same page somewhere else: the copy on lulalab.pt is made this way (`public/soundscope/component/index.html` in that repo). `node web/build.mjs --shareable <file>` leaves the tables out, and that page uses my own weights. Choose music, drop files on the page or play the demo. The full list of keys and controller buttons is on the page, under "Keyboard and controller". They match the console's, except that Select hides the controls, L2 and R2 jump 5 seconds, and you can't record.

![The browser version playing its demo tune with Rings](captures/browser-page.png)

- **Numbers:** the page counts the effects from 1 to 24. EFFECTS.md uses positions 0 to 23, so subtract 1.
- **Mono songs:** the six stereo effects compare left with right. With a mono song, they only draw a thin line, and Stereo butterfly draws nothing. The page says when this happens.
- **Different from the BIOS:** I haven't included recording or memory cards. The effects use the BIOS's own tables; only a `--shareable` page uses my weights (0.73 to 1.25 times the BIOS's).
- **Uneven movement:** PAL draws 50 frames a second, but most screens show 60, so movement can look slightly uneven. "NTSC picture" matches a 60 Hz screen, but the effects run 20% faster and have 480 lines.
- **Every other line:** every line is updated by default. If the test in [EFFECTS.md](EFFECTS.md#screen) shows that your console updates every other line, turn on "Alternate lines" in the picture options.

| File in `web/src/` | What it does |
|---|---|
| `scope.js` | The effects and their controls: buttons and sound in, shapes out. No browser code, so it's easy to port. |
| `gpu.js` | Draws the shapes into a 640 × 512 picture like the PS1 does. No browser code here either. |
| `player.js` | Plays the music and finds the samples you're hearing |
| `buttons.js`, `demo.js` | Keyboard and controllers, and the demo tune |
| `main.js`, `index.html`, `style.css` | The page |

After changing anything in `src/`, run `node web/build.mjs` to make `soundscope.html` again.

## C port

`c/vis` has the same 24 effects in C, with nothing else needed. It draws the PS1's own picture, 640 × 512 for PAL or 640 × 480 for NTSC, and alternate lines and twice the resolution work too. The TV app draws with it. [c/vis/include/vis.h](c/vis/include/vis.h) explains the calls: give it 512 stereo samples, step it 50 times a second and draw over the last picture. It uses the BIOS's tables (`vis_tables.h`). To use it, compile `vis.c` and `vis_draw.c` with `-fwrapv` and `-Ic/vis/include`. `-fwrapv` matters: the effects count on 32-bit numbers wrapping round, as they do on the PS1.

`c/test/run.sh` compares it with the browser version pixel by pixel, with the test CD's sounds. It should say `84000 of 84000 frames identical`. It takes about 4 minutes and needs Node 22 or newer and `cc`.

## TV

[tv/](tv) is my fork of [android-airplay-server](https://github.com/jqssun/android-airplay-server) for my Sony TV (Google TV, Android 12). It's an AirPlay speaker called "PS1 Soundscope": pick it as the Mac's sound output, and the TV plays the sound and shows the effects drawn from it, with the remote as the controller. [tv/SOUNDSCOPE.md](tv/SOUNDSCOPE.md) has what the fork changes, the remote's keys, and how to build and install it. Like the original, it's GPL-3.0.

<img src="captures/tv-stereo-squares.png" width="480" alt="Stereo squares on my TV, from a screenshot over adb">

**To install it,** download `ps1-soundscope-tv-<version>.apk` from [Releases](https://github.com/arcticlula/PS1-Soundscope/releases/latest) and install it with adb (turn on the TV's developer options and debugging first):

```sh
adb connect <tv-ip>:5555
adb install ps1-soundscope-tv-<version>.apk
# lets it come to the front by itself when a stream starts
adb shell appops set pt.lulalab.soundscope SYSTEM_ALERT_WINDOW allow
```

It needs Android 6.0 or newer, and I've only tried it on my Sony. A Mac, iPhone or iPad can send to it. Most Windows and Android AirPlay apps can't: they use the older AirPlay, which the app doesn't understand.

To build it yourself, the app needs UxPlay, libplist, openssl-cmake and FFmpeg as submodules: clone with `git clone --recurse-submodules`, or run `git submodule update --init` afterwards.

## Run the checks again

You need a Mac with Apple Silicon and Python 3. To compare pictures, you also need `numpy` and `Pillow`. The browser version's checks need Node 22 or newer, and the last one also needs Chrome and ffmpeg.

1. **Get PCSX-Redux.** I used the Apple Silicon build of commit `cb70ae56` (30 November 2026), from the project's GitHub Actions. Newer builds may behave differently. For example, they may fix the line colours or the music CD problem.
2. **Set these paths and make the test CD.** Use paths without spaces. The folders can be new and empty.
   ```sh
   cd ps1-soundscope
   export REDUX=/path/to/PCSX-Redux.app/Contents/MacOS/PCSX-Redux
   export REDUX_HOME=/tmp/redux-home   # the emulator's settings and memory cards go here
   W=/tmp/soundscope-work
   python3 -I tools/make_test_disc.py disc   # about 23 MB
   ```
3. **Start SoundScope and save that moment** (about 1 minute):
   ```sh
   python3 -I tools/make_plans.py $W
   tools/run.sh $W/start.txt $W/states
   ```
4. **Check every shape** (about 2 minutes, 300 MB). It should say `76 of 76 frames match completely`.
   ```sh
   tools/run.sh $W/pairs.txt $W/pairs
   python3 -I tools/verify.py $W/pairs
   ```
5. **Compare the pictures** (under a minute, 120 MB). This makes `bios-vs-model.png` and `as-on-a-console.png`.
   ```sh
   python3 -m venv $W/venv && $W/venv/bin/pip install numpy Pillow
   tools/run.sh $W/pics.txt $W/pics
   $W/venv/bin/python -I tools/render.py $W/pics $W/pictures
   ```
6. **Compare the browser version's shapes with `reference.py`** (a few seconds). It should say `4320 of 4320 frames are identical`. It uses `tables.json`.
   ```sh
   python3 -I web/test/parity.py $W/cases.json
   node web/test/parity.mjs $W/cases.json
   ```
7. **Compare the browser version's pictures with the emulator's**, with the normal fade and with trails (under a minute, 140 MB). Positions 0, 2, 4 and 9 should differ, because of the emulator's line bug.
   ```sh
   tools/run.sh $W/trails.txt $W/trails
   $W/venv/bin/python -I web/test/pictures.py $W/pics $W/web.png
   $W/venv/bin/python -I web/test/pictures.py $W/trails $W/web-trails.png
   ```
8. **Test the whole page in Chrome** (a little over a minute). Chrome is hidden and muted. The test plays a song, compares the wave on screen with the song and tries all the controls. It saves pictures in the folder you give it. Use a song that's at least 17 seconds long, and not silent or very loud between 8 and 16 seconds in.
   ```sh
   node web/test/browser.mjs "/path/to/a song.mp3" $W/browser
   ```

You can delete both `/tmp` folders afterwards. The emulator runs without a window, at about normal speed.

## Scripts

| Script | What it does |
|---|---|
| `make_test_disc.py` | Makes the test CD image again: `python3 -I tools/make_test_disc.py disc` |
| `make_plans.py` | Writes the emulator steps (plans) used above: `start`, `pairs`, `pics` and `trails` |
| `run.sh`, `session.lua` | Run a plan: press buttons, take pictures, and save memory or emulator states. The list of plan commands is at the top of `session.lua`. |
| `verify.py` | Compares `reference.py` with the shapes the BIOS drew |
| `render.py` | Draws `reference.py`'s shapes like the PS1 does, and compares the pictures |
| `reactions.py` | Makes the sound chart from a folder of pictures |
| `make_gif.mjs` | Makes `captures/soundscope.gif`: six effects drawn by the browser version's code from its demo tune. Needs ffmpeg. |
| `fold.py`, `names.txt` | Convert BIOS code from a memory dump into readable pseudo-C. Example: `python3 -I tools/fold.py private/ram-effect-5-playing-tone.bin -n tools/names.txt 8004860c` |

**Music CD fix:** this build of PCSX-Redux tells the BIOS that every disc is a licensed game, so the CD player never opens. `session.lua` changes how the BIOS handles that one reply, but only in the emulator's memory. It first checks that the code there is the one it expects. The BIOS file never changes.

## Licence

The TV app in `tv/` is GPL-3.0, like the app it's forked from ([tv/LICENSE](tv/LICENSE)). Everything else is mine and MIT ([LICENSE](LICENSE)), apart from the BIOS's three number tables (`tables.json`, `c/vis/vis_tables.h` and their copy in `web/soundscope.html`), which come from Sony's BIOS.
