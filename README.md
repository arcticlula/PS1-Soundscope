# SoundScope analysis

How the music visualizer in my SCPH-7502's BIOS works, and my own version of it for the browser.

- **To see the effects,** open [web/soundscope.html](web/soundscope.html) in a browser (see [Browser version](#browser-version)).
- **To learn how they work,** read [EFFECTS.md](EFFECTS.md).

| File or folder | What it is |
|---|---|
| [web/](web) | The browser version, "PS1 Soundscope": `soundscope.html` is the finished page, and `src/` is its code |
| [EFFECTS.md](EFFECTS.md) | How the sound, colours, buttons and all 24 effects work, plus advice for building a new version |
| [tools/reference.py](tools/reference.py) | All 24 effects in Python. To port them, start here or from [web/src/scope.js](web/src/scope.js), which does the same in JavaScript and adds the controls. |
| [captures/](captures) | Pictures: `as-on-a-console.png` (the model, without the emulator's line bugs), `reactions.png` (every effect with 11 sounds), `trails-and-other-colours.png`, `bios-vs-model.png`, `all-effects.png`, and two emulator pictures of each effect (`eNNa.png`, `eNNb.png`, by position). From the browser version: `browser-mp3.png` (every effect with my mono MP3) and `browser-demo.png` (with the stereo demo tune). |
| [disc/](disc) | The test CD image: nine tracks of sounds I generated. `tracks.json` lists them. |
| [tools/](tools) | The other scripts (see below) |
| `private/` | **Parts of Sony's BIOS. Don't share this folder.** It has a memory dump, the converted code and the three number tables (only the tables go in the page). |

The scripts also need my BIOS dump, `../bios-dump/scph7502-bios-4.1E.bin`. Don't share that either.

## Browser version

Double-click `web/soundscope.html`. It's one file that works offline, and your music stays on your computer. It contains the BIOS's three number tables. Other SoundScope projects online use the real names and numbers, so I'm fine sharing those (the rest of `private/` stays private). `node web/build.mjs <file>` writes the same page somewhere else: the copy on lulalab.pt is made this way (`public/soundscope/component/index.html` in that repo). `node web/build.mjs --shareable <file>` leaves the tables out, and that page uses my own weights. Choose music, drop files on the page or play the demo. The full list of keys and controller buttons is on the page, under "Keyboard and controller". They match the console's, except that Select hides the controls, L2 and R2 jump 5 seconds, and you can't record.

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

## Run the checks again

You need a Mac with Apple Silicon and Python 3. To compare pictures, you also need `numpy` and `Pillow`. The browser version's checks need Node 22 or newer, and the last one also needs Chrome and ffmpeg.

1. **Get PCSX-Redux.** I used the Apple Silicon build of commit `cb70ae56` (30 November 2026), from the project's GitHub Actions. Newer builds may behave differently. For example, they may fix the line colours or the music CD problem.
2. **Set these paths.** Use paths without spaces. The folders can be new and empty.
   ```sh
   cd ~/Documents/Projects/ps2/ps1/soundscope
   export REDUX=/path/to/PCSX-Redux.app/Contents/MacOS/PCSX-Redux
   export REDUX_HOME=/tmp/redux-home   # the emulator's settings and memory cards go here
   W=/tmp/soundscope-work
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
6. **Compare the browser version's shapes with `reference.py`** (a few seconds). It should say `4320 of 4320 frames are identical`. It needs `private/tables.json`.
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
| `fold.py`, `names.txt` | Convert BIOS code from a memory dump into readable pseudo-C. Example: `python3 -I tools/fold.py private/ram-effect-5-playing-tone.bin -n tools/names.txt 8004860c` |

**Music CD fix:** this build of PCSX-Redux tells the BIOS that every disc is a licensed game, so the CD player never opens. `session.lua` changes how the BIOS handles that one reply, but only in the emulator's memory. It first checks that the code there is the one it expects. The BIOS file never changes.
