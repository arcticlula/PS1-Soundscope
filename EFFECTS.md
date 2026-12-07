# How SoundScope works

SoundScope is the music visualizer in the PS1's CD player. These notes come from the BIOS of my own SCPH-7502 (System ROM 4.1, 12/16/97, Europe). They describe all 24 effects in enough detail to build a new version. For the exact arithmetic, read [tools/reference.py](tools/reference.py), which has one short function per effect. There's also a working [browser version](README.md#browser-version), with the same code in JavaScript ([web/src/scope.js](web/src/scope.js)) and a renderer ([web/src/gpu.js](web/src/gpu.js)).

![All 24 effects, drawn by the model](captures/as-on-a-console.png)

*The 24 effects in Left/Right order, drawn by the model without the emulator's line bugs (see [How this was checked](#how-this-was-checked)).*

## How this was checked

| Check | Result |
|---|---|
| **Shapes:** the model predicts one frame from the frame before it and the sound. Every command, corner, colour and its drawing order is compared with the display list the BIOS built. So is the state each effect keeps for the next frame. | **436 of 436 frames match exactly** (260,785 shapes) |
| **Pictures:** the model's shapes, drawn by a small PS1-style renderer, compared with the emulator's screen. | In two separate runs, the same 12 effects matched on every lit pixel. In all the others except positions 4 and 9, at least 99.9% of lit pixels were within 2 of 31 brightness steps. Positions 4 and 9 (diagonal lines) differ more along the line edges: 96.7% and 75.7% in the first run, 92.5% and 75.5% in the second. |
| **The browser version's renderer:** the same comparison, using Mednafen's rules for edges and rounding. The 48 pictures show every effect with the normal fade and with long trails. | Except at positions 0, 2, 4 and 9 (the line bug below), the shapes are identical and no pixel is more than 4 of 31 steps off. At least 98.3% of each picture's lit pixels are within 1 step. |
| **Buttons:** pressed in the emulator while logging the settings. | Match the table in [Buttons](#buttons), except where it says otherwise |

Of these, 408 frames cover all 24 effects with:

- music, also with lower sensitivity, a different hue and long trails (recorded three times, twice from a fresh start)
- silence, a full-scale 440 Hz tone at the highest sensitivity, and 50 Hz and 6400 Hz tones
- left only, right only, left and right opposite, clicks, a constant level and noise
- the NTSC settings, forced in the emulator's memory (this is a PAL BIOS)

The other 28 show the [sensitivity marks](#sensitivity-marks) while the sensitivity goes up or down: 10 sensitivities on PAL and 4 on NTSC.

Everything ran in PCSX-Redux (build `cb70ae56`), not on a real console. Three differences matter:

1. **The emulator draws some shaded lines with their colours swapped.** When it reverses a line (one going left or straight up), it swaps the end points but not the colours. Mednafen swaps both. It also doesn't dither lines, and the hardware docs say the console does. The raw emulator pictures in `captures/` therefore show the wrong colours on parts of positions 0, 2, 4 and 9. `as-on-a-console.png` doesn't have this problem. The picture comparison copies both quirks so it can compare like with like.
2. **A real console very likely updates only every other line in each frame** (see [Screen](#screen)). The emulator updated all of them.
3. **The emulator treats every disc as a game.** `session.lua` changes one reply in the emulated memory so the BIOS sees a music CD, as it would on a console. The BIOS file isn't changed.

## Words and symbols

| Symbol | Meaning |
|---|---|
| `i` | sample number, 0 to 511 |
| `L[i]`, `R[i]` | left and right samples after [scaling](#sound) |
| `S[i]` | `L[i] + R[i]` |
| `H` | middle line of the screen: 256 (PAL) or 240 (NTSC). The middle column is 320. |
| `x >> n` | divide by 2ⁿ, rounding down |
| `a / b` | divide, rounding toward zero |
| angle | 4096 = a full circle; 0 points right and angles turn clockwise on screen |
| add, add ¼, half + half | how a shape mixes with the picture behind it |

Y grows downward, so a positive sample moves the wave **down**. All values are 32-bit integers.

## One frame

SoundScope draws one frame per vertical blank: 50 a second (PAL) or 60 (NTSC).

1. Scale the sound: raw samples → `L` and `R`.
2. Work out the colours for the current effect.
3. Build the effect's shapes.
4. Every few frames, depending on the update speed, ask for new sound. It's copied during the next vertical blank.

The GPU then draws, in this order:

1. **The fade:** subtract `fade >> 8` from the whole picture (the box is 511 lines tall on PAL, 480 on NTSC).
2. **The effect**, starting with its blend mode. The shapes go in **reverse order**: the BIOS puts each new shape at the front of the list, so the last one added is drawn first. This matters wherever shapes overlap without adding. In "Left to right, drawn in reverse", the leftmost shape ends up on top.
3. **The sensitivity marks**, when visible.

### Screen

- **640×512 (PAL) or 640×480 (NTSC), interlaced, 15-bit colour.** Each colour has 32 brightness steps. The PAL console shows lines 2 to 509.
- **There's one picture, not two.** Every frame draws over the previous one, so the fade leaves trails.
- **Dithering is on.** It affects shaded shapes and all lines, but not plain squares or the fade.
- **Every other line (very likely, not tested on a console).** The GPU isn't allowed to draw on the field being shown. DuckStation and Mednafen both then skip that field's lines, with no exception for PAL. So each line would be updated 25 times a second on PAL, and trails would last twice as long. To test on a console, hold Triangle, pause the music and time how long the trails take to disappear:
  - **about 0.6 s:** every line is updated in each frame
  - **about 1.2 s:** only every other line is

## Sound

- **Source:** the sound chip (SPU) always keeps the latest 512 samples of CD sound for each side, 16-bit at 44.1 kHz (11.6 ms). SoundScope copies all 2048 bytes in one go. The copy comes before the CD volume setting.
- **Level:** CD sound reaches the SPU at **0.924** of its level on the disc (0.950, clamp to 16 bits, then 0.973). The emulator's authors measured this on an SCPH-9002, and my tones came out at 0.9242 to 0.9243 in the emulator.
- **Scaling:** `L[i] = (raw × gain) >> 8`, and the same for `R`. `gain` is the sensitivity: 256 is normal, and it goes from 16 to 768. (The code also multiplies by a level that's always 100%.)
- **The jump in the wave:** the 512 samples are a ring buffer, and SoundScope doesn't look up where the newest sample is. The wave usually has a jump where the newest samples meet the oldest. The jump moves every time, because 882 new samples (PAL) or about 735 (NTSC) arrive per frame. Copy this for the original look, or put the samples in order for a clean wave.
- **Update speed:** new sound is read every N frames. N is 1, 2, 3, 4, 5, 10, 15, 25 or 50 on PAL, and 1, 2, 4, 6, 12, 15, 20, 30 or 60 on NTSC. While trails are showing, the fastest setting becomes 2.
- **Paused CD:** the sound goes silent, so waves become flat.

## Frequency bands

Positions 3, 8, 13, 17 and 22 use 64 band levels from 0 to 255:

1. Take the first 256 samples and mix them: `S[i] >> 1`.
2. Run a 256-point FFT, with no window. Sine and cosine use 4096 for 1.0, and each product is shifted right by 12. Shift the results right by 7.
3. Magnitude = about `64 × sqrt(re² + im²)`. The BIOS uses a fast approximation (`sqrt12`).
4. Make 64 bands:
   - **Positions 3 and 8 (logarithmic):** band `k` is the average magnitude between edges `k` and `k + 1`, with straight lines between the FFT bins. The edges, in hundredths of a bin, are `round(128 × (101^(k/64) − 1))`. This matches all 65 values in the BIOS.
   - **Positions 13, 17 and 22 (linear):** the first 64 FFT bins, which are 172 Hz apart.
5. Boost: `v = min(1023, ((magnitude >> 11) × weight) >> 7)`.
6. Curve: `round(255 × ln(1 + v/8) / ln(1 + 1023/8))`. This differs from the BIOS table by 1 in 11 of its 1024 entries, and matches the rest.
7. Fall slowly: `band = max(new value, band × 85 / 100)`. Bands rise at once and drop by at most 15% per frame.

**Weights:** these look tuned by hand. They rise from 2 to 90 over the first 40 bands, mostly in steps of 2. After that they rise faster, usually by 12 per band, up to 364 at band 61, and end with 180 and 100. A version you share can use its own values with a similar shape.

**Six groups** (positions 13, 17 and 22): add up the band levels, then multiply by the group's weight.

| Group | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| Bands | 0–1 | 2–3 | 4–7 | 8–15 | 16–31 | 32–63 |
| Weight | 32 | 16 | 8 | 4 | 2 | 1 |

**Loud sounds overflow.** The FFT doesn't check for numbers that don't fit in 32 bits, so they wrap around and change the bands. In the loudest test, one frame had 64 overflows. It also happens at normal sensitivity: the 50 Hz test had a few, and so did one of the two sets of music recordings (5 in each of its five frequency-effect frames). The model matches all of those frames. Copy the 32-bit wrap for exactly the same look, or use normal floating-point numbers for a cleaner one.

## Colours

Every colour starts from a fixed one. The code converts it to hue, saturation and value (0–255 each, with 256 hue steps in a full turn), adds `hue >> 8` to its hue, and converts it back. **Square** changes `hue`.

| Name | RGB | | Name | RGB |
|---|---|---|---|---|
| red | 255, 0, 0 | | amber | 255, 224, 0 |
| yellow | 255, 255, 0 | | dark red | 160, 0, 0 |
| orange | 255, 128, 0 | | darker red | 128, 0, 0 |
| gold | 255, 192, 0 | | | |

The names below are for the starting hue. "Bright red" and "bright yellow" have 20 added to each of R, G and B, up to 255. "Pale red" is red with its saturation lowered by 20 or 30, which makes it pinkish. The saturation of pure red is 255.

## The 24 effects

**Position** is the order when you press Right. **ID** is the number in the BIOS and in `reference.py` (`effect0` to `effect23`). The names are mine.

| Position | ID | Name | Reacts to |
|---|---|---|---|
| 0 | 0 | Filled wave | wave |
| 1 | 1 | Colour bar | wave |
| 2 | 4 | Stereo ribbon | left and right waves |
| 3 | 9 | Filled spectrum | frequencies |
| 4 | 2 | Stereo bow | left against right |
| 5 | 5 | Slanted wave | wave |
| 6 | 3 | Flower disc | wave |
| 7 | 6 | Thin wave | wave |
| 8 | 7 | Mirrored spectrum | frequencies |
| 9 | 8 | Stereo line | left against right |
| 10 | 15 | Chunky | wave |
| 11 | 11 | Dancing thunder | wave |
| 12 | 10 | Stereo butterfly | left against right |
| 13 | 16 | Cylinders | frequency groups |
| 14 | 23 | Low res wave | wave |
| 15 | 13 | Parting waves | left and right waves, and volume |
| 16 | 12 | Stereo squiggly | left against right |
| 17 | 17 | Triangles | frequency groups |
| 18 | 18 | Rings | wave, now and earlier |
| 19 | 19 | Pipes | wave |
| 20 | 20 | Rainbow tunnel | a few samples, and volume |
| 21 | 14 | Stereo squares | left against right |
| 22 | 21 | Spinning cones | frequency groups |
| 23 | 22 | Radar | wave |

"Left against right" means each sample is a point: the left side sets x and the right side sets y. The same sound on both sides makes a diagonal line, and opposite sides make the other diagonal. Positions 9 and 16 flip y.

![How each effect reacts to 11 test sounds](captures/reactions.png)

*Every effect (rows, in Left/Right order) with 11 test sounds (columns). These are raw emulator pictures, so parts of rows 0, 2, 4 and 9 have their line colours swapped. The clicks column shows the brightest of three frames around one click.*

What the chart shows:

- **Opposite sides cancel out** in every effect that adds left and right together, including all five frequency effects. Positions 2, 4, 9, 12, 15, 16 and 21 treat the sides separately, so they can still react.
- **Mono sound** makes positions 4, 9, 12, 16 and 21 a thin diagonal line, and makes position 2 almost disappear. They look best with wide stereo music.
- **One click can be missed.** The frequency effects use only the first 256 of the 512 samples. This click was at sample 308, so they didn't react. The wave effects did.
- **Loud sound empties position 15.** At normal sensitivity, tones at half of full scale already push its waves off the screen, or almost.

### Waves

**0 · Filled wave.** 512 vertical lines at x = `64 + i`. Each goes from `H` (red) to `H + (S >> 7)` (yellow). The length is limited to 255.

**1 · Colour bar.** 512 vertical lines at x = `64 + i`, from `H − 47` to `H + 47` (40 on NTSC). Let `g = (S >> 7) + 128`, limited to 0–255. The top keeps red's R and B and uses `g` as its green. The bottom keeps orange's G and B and uses `g` as its red.

**2 · Stereo ribbon.** 512 vertical lines at x = `64 + i`, from `H + (L >> 7)` (red) to `H + (R >> 7)` (gold). It's thinnest where both sides match, and vanishes to a thin line for mono sound.

**5 · Slanted wave.** 512 short lines from (`60 + i`, `y`) in gold to (`68 + i`, `y + 8`) in red, with `y = H + (S >> 7)`.

**6 · Flower disc.** 512 triangles around the centre (red), with a gold rim. The rim radius is `2 × ((S >> 9) + 50)`. Sample 0 is at the top, and the wave goes once around clockwise.

**7 · Thin wave.** 511 gold lines. Each stays at x = `64 + i` and goes from this sample's height to the next one's: `H + (S >> 7)`. Only neighbouring heights are joined, so steep parts are solid.

**10 · Chunky.**
- **Front:** 512 squares in bright yellow, **add**, from `−8` to `+8` around (`64 + i`, `H + (S >> 7)`). Where many overlap, they turn white.
- **Behind:** a solid grid, 16 columns of 32 samples (32 pixels wide each, from x = 64). Rows are `tall = (screen height + 14) / 15` lines, which is 35 on PAL and 32 on NTSC. Each sample adds 1 to row `k = (−S / 4096) + 7`, if `k` is 0 to 13. A row with `n` samples is red × `min(4n, 32) / 32`. Its top edge is `H − (k − 7) × tall − tall / 2`. Empty cells aren't drawn.

**11 · Dancing thunder.** The wave runs down the screen, one sample per line. On line `y`, with sample `y`, two **add** lines go from black to yellow and back to black. They run from `x − 100` to `x + 100`, with `x = 320 + (S >> 7)`. A white dot at `320 + (S >> 9)` shows the same wave at a quarter of the size. NTSC uses only 480 samples.

**14 · Low res wave.** Like the grid in position 10, but finer and soft: 32 columns of 16 samples and 30 rows. Rows are `tall = (screen height + 29) / 30` lines (18 on PAL, 16 on NTSC), and the row number is `k = (−S / 2048) + 15`, if it's 0 to 29. The colour is pale red (−20) × `min(4n, 16) / 16`, **add ¼**. Each cell is 10 pixels bigger on every side than its place in the grid, so neighbours overlap and glow. Column `c` covers x = `54 + 16c` to `90 + 16c`. Vertically, a cell goes from `m − tall/2 − 10` to `m + tall/2 + 10`, with `m = H − (k − 15) × tall`.

**15 · Parting waves.** Two vertical waves, left and right, one sample per line. They're solid lines from black to yellow to black, 100 pixels to each side.
- `away` is the sum of `|L| + |R|` over 512 samples (480 on NTSC), then `>> 14`.
- The left wave is at `320 + (L >> 6) − away`, and the right one at `320 + (R >> 6) + away`.
- The wave in front changes on every line, so they mix like a comb where they cross.
- **Loud sound pushes both off the screen**, which then stays black. That's normal. Lower the sensitivity (X + Down) to bring them back.

### Left against right

**4 · Stereo bow.** 512 lines from the centre (red) to (`320 + (L >> 6)`, `H + (R >> 6)`) (gold).

**9 · Stereo line.** 511 lines joining the points (`320 + (L >> 6)`, `H + (−R >> 6)`). The colour is gold with its green replaced by `((256 − d) × 3) >> 2`, limited to 0–192, where `d` is the distance from the centre. It gets redder further out. The first point uses `(150 − d) × 192 / 150` instead.

**12 · Stereo butterfly.** Up to 169 **half + half** triangles from the centre (red) to each pair of neighbouring points (yellow). It uses the first 170 samples: `L >> 6` limited to ±290 and `R >> 6` limited to ±(`H` − 30). It stops early when the sound is loud. That was probably meant to limit how much the GPU has to fill, but it has two mistakes that change where it stops:
- The angle between two points is shifted right by 12, so only "upper half" or "lower half" is left. Then the code keeps the difference instead of the angle, so the number can slowly grow.
- It multiplies by a rough sine that gives −56 instead of 0 at zero, so every triangle counts.

`effect10` copies both exactly. In a version without them, drawing all 169 triangles is fine.

**16 · Stereo squiggly.** 255 **add** quads along the points (`320 + x`, `H + y`), with `x = L >> 6` and `y = −R >> 6`, for the first 256 samples. The outer edge is bright red. The inner edge is black, at 210/256 of the distance from the centre.

**21 · Stereo squares.** 512 **add** squares centred on (`320 + (L >> 6)`, `H + (R >> 6)`). The half-width is 1/16 of the distance from the centre, at least 1. The left corners are bright red and the right corners are bright yellow.

### Frequencies

**3 · Filled spectrum.** The baseline is `H + 71` (60 on NTSC). 63 quads, 8 pixels wide, start at x = `68 + 8b` and join band `b` to band `b + 1`. The bottom is red and the top is gold. The height is twice the band level, and never more than the baseline. A 1-pixel red line runs along the bottom from x = 64 to 576.

**8 · Mirrored spectrum.** 64 overlapping diamonds centred at x = `72 + 8b`, each 36 pixels wide. They reach `h` above and below `H`, with `h = min(255, 2 × band)`. The side corners are amber, the top corner is dark red and the bottom one is darker red. The two reds also have 4 added to their hue. Left to right, drawn in reverse.

**13 · Cylinders.** The six groups share 512 pixels from x = 64: each bar is `512 × group / total` wide. Each one goes from black to its colour to black. They all reach `min(240, total >> 5)` above and below `H`. The colours start at red, and each hue is 20 after the last. In silence the height is 0, so nothing shows.

**17 · Triangles.** Six rows of **add** triangles above `H`, with a copy below turned by half a turn (x becomes `640 − x`). Their bases are black and their tips are coloured. Group `k` sets the height, `group >> 3` limited to 1–240, and the starting x, `(group >> 4) mod gap`. A louder group is taller and also moves sideways. Each row has `(gap + 511) / gap` triangles. The colours are the same as in position 13.

| Group | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| Triangle width | 120 | 100 | 80 | 60 | 40 | 20 |
| Gap (start to start) | 400 | 300 | 200 | 100 | 50 | 32 |

**22 · Spinning cones.** Six circles side by side, in a row that turns by 8 each frame (0.7°) around the screen's centre.
- The whole row is `min(total >> 3, 1280)` long. Each circle's radius is half its group's share, `(length × group / total) >> 1`. Circles with radius 0 are skipped.
- Each circle has 32 triangles. Its brightness goes from full to black (at triangle 16) and back to full, so it looks like a cone.
- Each one spins by `2000 / radius` per frame, so smaller ones spin faster. Directions alternate. The row's own turn is added to this.
- Each cone's hue is 20 after the last.
- The cones are solid normally. During trails they use **add**, or **add ¼** while `fade` is below 0x2000.

### Effects with memory

**18 · Rings.** Three rings of 512 **add** squares. Ring 0 shows the current wave, and rings 1 and 2 show the two before it. The waves move along one ring every time new sound is read, so a slower update speed makes a slower echo.

| Ring | Base | Square half-width | Extra angle | Colour |
|---|---|---|---|---|
| 0 | 70 | 10 | 0 | pale red (−20) |
| 1 | 45 | 5 | −256 | hue + 10 |
| 2 | 20 | 2 | −512 | hue + 20 |

The radius is `2 × ((S >> 9) + base)`. Sample `i` is at angle `8i + turn + extra angle`. `turn` grows by 8 each frame.

**19 · Pipes.** A trail of **add** squares, 22 pixels wide, in pale red (−30). It follows a random path made of 15 straight stretches:
- **Path:** the first direction is random. After that, stretches alternate between vertical and horizontal. Each length is random, from 125 to 274.
- **Start:** a vertical first stretch starts at x = 295 to 344, at the top if it goes down or at the bottom if it goes up. A horizontal one starts at y = `H − 20` to `H + 19`, at the left or right edge.
- **Drawing:** every sample moves the pen 4 pixels, and `S >> 10` pushes the square sideways. Each step counts as 3 toward a vertical stretch's length and 4 toward a horizontal one. Vertical stretches are therefore 4/3 as long as their number. After sample 511 it goes back to sample 0. Each corner is moved so it joins up with the pushed line. It stops at the end of the path or after 1776 squares. Squares that start off the screen aren't drawn.
- **New path:** every 240 frames, or when the sound suddenly gets much lower in pitch. The code counts how often the raw wave changes sign in a frame (`c`). A new path starts if `c < 30`, the last count was lower than the one before it, the one before it was at least 61, and `c` is less than half of that one. I've checked the drawing exactly, and I recorded 11 real paths, which all follow these rules. I only read the code for when a new path starts.

**20 · Rainbow tunnel.** Left and right are mirrored. Sample `k` sets a half-width, `|S[k] >> 8|`. A new sample is used every 16 lines, so only the first 33 or so (31 on NTSC) matter.
- **Colour:** line `y − 8` is filled with **add** colour from `321 − width` to `319 + width`, and fades to black over `glow` pixels on each side. The width changes in steps. The hue starts at red and goes down by 1 every 8 lines.
- **White edges:** one white dot on each side of every line `y`, at `320 ± width`. Here the width changes smoothly between samples. The colour is 8 lines higher than its dots.
- **Glow:** `energy` is the sum of `|left + right|`, using unscaled samples, over the first `H` samples. Then `glow = min(200, energy >> 14)`. When the sound gets quieter, the saved energy drops to 250/256 of itself each frame, so the glow fades slowly. The sensitivity doesn't change it.

**23 · Radar.**
- **Outline:** 512 **add** squares (`−4` to `+4`) around the centre, at angle `8i`. The radius is `2 × ((S >> 9) − lowest + 20)`, where `lowest` is the smallest `S >> 9`, so it's never less than 40. The brightness is `((200i >> 9) + 200 − (sweep mod 4096) × 200 / 4096) mod 200`. It's brightest just before the sweep's starting edge, and that point moves with it.
- **Sweep:** 32 **add** quads in a full circle, starting at angle `sweep`. They go from radius 32 to `2 × min(200, size + 4)`. The brightness rises from 0 to 64, or to 128 while `fade` is below 0x2000.
- **Size:** `size` is the largest `S >> 9` minus the smallest, plus 20. When it would shrink, it only drops to 252/256 of its last value each frame.
- `sweep` grows by 50 each frame (4.4°). While `fade` is below 0x2000, everything uses **add ¼** instead of **add**.
- All the colours use pale red (−30), with the brightness above.

## Buttons

| Button | What it does |
|---|---|
| **Select** | Open or close SoundScope (music must be playing in the CD player) |
| **Left / Right** | Previous or next effect, one per press |
| **Up / Down** | Update the sound more or less often, one step per press |
| **Square** (hold) | Change the colour: +4 hue steps per frame, so a full cycle takes 64 frames |
| **Triangle** (hold) | Long trails: `fade` = 0x0800. After you let go, `fade` grows by 100 per frame. Once it passes 0x7FFF, it jumps to the normal 0xFF00. That's about 310 frames, or 6 seconds on PAL. |
| **X + Up / Down** (hold) | More or less sensitive: each frame, `gain` changes by `gain >> 5`, plus 1. The [sensitivity marks](#sensitivity-marks) show until 60 frames after you let go, but never during playback. |
| **Circle** | Shuffle: a random new effect every 2 frames, for 35 frames. It also ends the trails. |
| **Start** | Pause or play the CD. I pressed it twice, and neither press froze the effects. |
| **L1 / R1** | Previous or next track. I tested R1 and read L1 in the code. |
| **L2 / R2** | Rewind or fast-forward (read in the code, not tested) |
| **X + R1** | Get ready to record. Recording starts with your next effect button and shows a red dot. Press again to stop. |
| **X + L1** | Play the recording on repeat, with a green dot. Press again to stop. |
| **X + R2 / X + L2** | Save to or load from a memory card, as "SoundScope" (read in the code, not tested) |

- **Fade amounts:** a colour step on screen is 8, so `fade` = 0x0800 takes away 1 of the 31 steps per frame. The normal 0xFF00 takes away all 31.
- **Opening:** the first time, it picks a random effect. After that, it returns to the last one. The first frame uses long trails, so the CD player fades away behind the effect.
- **Recordings** store up to 900 button events. Every time a recording repeats, it restores the sensitivity and update speed from when it was recorded, but not the effect or colour. Those carry on from where they are, so each repeat can look different.
- **PlayStation Mouse** (read in the code, not tested): moving sideways changes the update speed, moving up and down changes the colour, and one button shuffles.

### Sensitivity marks

These are drawn on top of everything else, and they aren't transparent:

- **A blue line** (0, 128, 255) goes across the whole middle line, `y = H`. The BIOS only works out `H` for this line when SoundScope starts.
- **Marks on both edges**, at x = 0 to 64 and 576 to 640. For `j` = 1 to 8, there's one at `H + offset` and one at `H − offset`, where `offset = 2 × j × gap`. It stops at the first `offset` that reaches `H`.
- **The gap** is `gain >> n`, where `n` is 0 below 32, 1 below 64, 2 below 128, 3 below 256, 4 below 512, and 5 above that. So the gap is always 16 to 31, and it starts again at 16 each time the sensitivity doubles.
- **Each mark** is 8 lines tall and fades from blue (0, 32, 255) to black. The blue side is further from the middle after turning the sensitivity up, and closer to it after turning it down.

## Building a new version

**What to keep for the original look:**

1. **Subtract, don't clear.** Keep one picture. At the start of each frame, take 1 to 31 brightness steps off it, then draw the effect.
2. **Draw in reverse order**, using the same blend mode as the BIOS. Limit the result to the maximum, because overlapping glows are meant to turn white or yellow.
3. **Use raw samples**: 512 per side at 44.1 kHz, about 0.924 times the disc level, read once per update. Don't smooth them.
4. **Run the animation at 50 or 60 frames a second.** The turning, falling and trail speeds are all per frame. For another frame rate, keep a separate 50 or 60 Hz clock.
5. **Use PS1-style colour:** 32 steps per colour and 4×4 dithering. Without them, gradients look smoother and more modern.

**What you can choose:**

| Choice | Closer to the original | Cleaner |
|---|---|---|
| Jump in the wave | Keep the ring buffer's order | Put the oldest sample first |
| Loud sounds in the FFT | Wrap at 32 bits | Floating-point numbers |
| Every other line | Update one field per frame | Update every line. To keep the same trail length, take off half as much each frame. |
| Stereo butterfly limit | Copy `effect10` | Draw all 169 triangles |

**Which way to draw it:**

- **Browser, in software:** this is how the browser version works. It's exact, and the slowest effect uses about a sixth of one processor core on this Mac.
- **Browser or desktop with a GPU:** keep the picture in a texture, and draw lines and triangles with blending. Use a 16-bit float texture, or copy the 5-bit steps in a shader. An 8-bit texture can't hold such small fades accurately. Make sure each shape's result is limited to the maximum before the next shape is blended.
- **ESP32 or similar:** a software renderer in RGB565 works well, because most shapes are short lines, squares or thin strips. A smaller picture, such as 320×240, uses a quarter of the pixels. The large glows (positions 11, 15 and 20) fill the most. A 640×512 picture needs 640 KB at 16 bits per pixel, so it needs external RAM.

## Not certain yet

- Whether a real console updates every other line (see [Screen](#screen) for a test).
- Whether the busiest effects keep up at 50 or 60 frames a second on a real console. They did in the emulator, but its GPU timing isn't exact. If one falls behind, its turning, falling and trails slow down too.
- The exact edge pixels of triangles and diagonal lines. The browser version uses Mednafen's rules. They differ from PCSX-Redux on some diagonal lines, and I haven't compared either with a real console.
- The buttons marked "not tested", and when effect 19 starts a new path.
- Other PS1 models. These notes are only for BIOS 4.1 (Europe). Others may have different effects or numbers.

## Sharing

I wrote `reference.py` and `render.py` from these notes. They don't contain BIOS code or graphics, but some numbers (such as the group weights, sizes and colours) are the same as in the BIOS.

Before you share your version:

- Leave out everything in `private/`. It contains parts of Sony's BIOS.
- Leave out the BIOS file and the pictures from the emulator.
- Use your own band weights, and the formulas above instead of the other two tables.
- Give it its own name, not "SoundScope" or "PlayStation".

Changing colours, sizes and some effects makes it more clearly your own. Writing new code lowers the copyright risk but doesn't remove it, so get legal advice before you sell it.
