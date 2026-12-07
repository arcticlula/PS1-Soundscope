/*
 * The page: runs the effects 50 or 60 times a second, and connects them to the controls.
 */
import { Buttons } from './buttons.js';
import { makeDemo } from './demo.js';
import { Gpu, WIDTH } from './gpu.js';
import { Player } from './player.js';
import { FADE_NORMAL, GAIN_MAX, GAIN_MIN, NAMES, PAD, SPEEDS, Scope, makeTables } from './scope.js';

const $ = (id) => document.getElementById(id);
const { body } = document;

// the BIOS's own band edges, weights and curve, which build.mjs puts in the page; a page built with
// --shareable has my own instead
const tables = globalThis.ORIGINAL_TABLES ?? makeTables();
const scope = new Scope(tables);
const gpu = new Gpu();
const left = new Int16Array(512);
const right = new Int16Array(512);
let started = false; // false while the start screen is showing
let trails = false; // the "Long trails" button

// --- settings, kept in the browser between visits ----------------------------------------

const SETTINGS = 'soundscope';
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS)) ?? {};
  } catch {
    return {};
  }
})();

/** A saved whole number, if there is one and it makes sense. */
function savedNumber(name, lowest, highest, otherwise) {
  const value = saved[name];
  return Number.isInteger(value) && value >= lowest && value <= highest ? value : otherwise;
}

let saving;
function save() {
  clearTimeout(saving);
  saving = setTimeout(() => {
    const { position, gain, hue, speed } = scope;
    const settings = { position, gain, hue, speed, trails, volume: Math.round(player.volume * 100) };
    for (const id of OPTIONS) settings[id] = $(id).checked;
    try {
      localStorage.setItem(SETTINGS, JSON.stringify(settings));
    } catch {
      // private windows may not allow it: the settings just won't be kept
    }
  }, 500);
}

// --- the picture -------------------------------------------------------------------------

// screen colours for the 32,768 colours the effects can use
const SCREEN = Uint32Array.from({ length: 0x8000 }, (_, c) => {
  const bright = (shift) => {
    const v = (c >> shift) & 31;
    return (v << 3) | (v >> 2);
  };
  return (0xff000000 | (bright(10) << 16) | (bright(5) << 8) | bright(0)) >>> 0;
});

const canvas = $('picture');
const paint = canvas.getContext('2d', { alpha: false });
let image;
let imagePixels;
let firstLine; // a PAL console shows lines 2 to 509, and NTSC shows all 480

function setVideo(video) {
  scope.setVideo(video);
  gpu.rows = scope.height;
  gpu.clear();
  firstLine = video === 'pal' ? 2 : 0;
  canvas.height = video === 'pal' ? 508 : 480;
  image = paint.createImageData(canvas.width, canvas.height);
  imagePixels = new Uint32Array(image.data.buffer);
}

function showPicture() {
  const from = firstLine * WIDTH;
  for (let i = 0; i < imagePixels.length; i++) imagePixels[i] = SCREEN[gpu.pixels[from + i]];
  paint.putImageData(image, 0, 0);
}

function drawFrame(screen, effects) {
  const shapes = effects.frame();
  screen.fade(effects.fade);
  screen.draw(shapes);
}

/** Give the effects a made-up sound. wave(x, side) gives each sample, where x goes from 0 to 1. */
function madeUpSound(effects, wave) {
  for (let i = 0; i < 512; i++) {
    left[i] = 32767 * wave(i / 512, 0);
    right[i] = 32767 * wave(i / 512, 1);
  }
  effects.loadSound(left, right);
}

/** The start screen: a swirl of squares in rings that grow outwards, each ring a colour further on. It fades away behind the first effect. */
function drawStartPicture() {
  const effects = new Scope(tables, scope.video);
  effects.position = NAMES.indexOf('Stereo squares');
  const SQUARES = 20; // in each ring
  for (let n = 0; n < 36; n++) {
    effects.control(PAD.TRIANGLE);
    effects.hue = (n * 0xe00) & 0xffff;
    // Overlapping squares add up to white. A square is 1/8 of its distance from the middle wide,
    // so each ring is 1.14 times the last to clear the older ones.
    const size = 1.14 ** (n - 35);
    madeUpSound(effects, (x, side) => {
      const i = Math.round(x * 512);
      if (i >= SQUARES) return 1; // full scale puts the other samples' squares off the screen
      const angle = (2 * Math.PI * i) / SQUARES + n * 0.09;
      // flat enough to stay between the title and the buttons
      return side ? 0.15 * size * Math.sin(angle) : 0.44 * size * Math.cos(angle);
    });
    drawFrame(gpu, effects);
  }
  showPicture();
}

// these are too small or too big in the menu at the normal sensitivity (1)
const MENU_GAIN = {
  'Flower disc': 1.6, 'Stereo butterfly': 1.3, 'Parting waves': 0.5, 'Stereo squiggly': 1.2, 'Triangles': 2.5, 'Spinning cones': 3,
};

/** Draw each effect's picture for the menu. */
function drawMenu() {
  const screen = new Gpu();
  NAMES.forEach((name, position) => {
    // the same made-up numbers every time, so the pictures don't change
    let seed = 7;
    const effects = new Scope(tables, 'pal', () => (seed = (seed * 16807) % 2147483647) / 2147483647);
    effects.position = position;
    effects.gain *= MENU_GAIN[name] ?? 1;
    screen.clear();
    for (let n = 0; n < 24; n++) {
      const turn = n / 9;
      const wave = (cycles, x, shift) => Math.sin(2 * Math.PI * cycles * x + shift);
      madeUpSound(effects, (x, side) => (
        0.24 * wave(2, x, turn + 1.1 * side) + 0.1 * wave(3, x, 0.4 + 1.6 * side - turn)
        + 0.05 * wave(11, x, 2 * turn + side) + 0.03 * wave(37, x, side)
      ));
      drawFrame(screen, effects);
    }

    const small = document.createElement('canvas');
    small.width = 136;
    small.height = 102;
    const ctx = small.getContext('2d');
    const out = ctx.createImageData(small.width, small.height);
    const scale = 560 / small.width; // the middle 560 x 420 of the picture
    for (let y = 0; y < small.height; y++) {
      for (let x = 0; x < small.width; x++) {
        // keep each block's brightest colours, so thin lines don't disappear
        let r = 0;
        let g = 0;
        let b = 0;
        for (let v = Math.floor(y * scale); v < (y + 1) * scale; v++) {
          for (let u = Math.floor(x * scale); u < (x + 1) * scale; u++) {
            const c = screen.pixels[(v + 46) * WIDTH + u + 40];
            r = Math.max(r, c & 31);
            g = Math.max(g, (c >> 5) & 31);
            b = Math.max(b, c >> 10);
          }
        }
        out.data.set([r * 8, g * 8, b * 8, 255], (y * small.width + x) * 4);
      }
    }
    ctx.putImageData(out, 0, 0);

    const button = document.createElement('button');
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', name);
    button.append(small);
    button.addEventListener('click', () => {
      scope.position = position;
      showState();
    });
    button.addEventListener('pointerenter', () => showNote(name));
    button.addEventListener('pointerleave', () => showNote());
    $('effects').append(button);
  });
}

// --- music -------------------------------------------------------------------------------

const player = new Player(showSong);

/** Begin, the first time there is music. */
function start() {
  if (started) return;
  started = true;
  $('start').hidden = true;
  scope.open();
}

function playDemo() {
  player.add([{ name: 'Demo tune', url: URL.createObjectURL(makeDemo()), demo: true }]);
}

const NOT_MUSIC = 'Those files aren’t music this page can play.';
let notMusic = false;
function addFiles(files) {
  const music = [...files].filter((file) => (
    file.type.startsWith('audio/') || /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|aiff?)$/i.test(file.name)
  ));
  notMusic = !music.length;
  if (notMusic) {
    say(NOT_MUSIC);
    showSong();
    setTimeout(() => {
      notMusic = false;
      showSong();
    }, 6000);
  }
  player.add(music.map((file) => ({
    name: file.name.replace(/\.[^.]+$/, ''),
    url: URL.createObjectURL(file),
  })));
}

const minutes = (seconds) => {
  const s = Math.floor(seconds || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

let shownSongs = '';
let shownSong = null;
function showSong() {
  const { audio, song, songs, index } = player;
  if (player.playing) start();
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const problem = notMusic ? NOT_MUSIC : song && audio.error ? `This browser can’t play “${song.name}”.` : '';

  $('song').textContent = song?.name ?? 'No music yet';
  $('song').title = song?.name ?? '';
  $('elapsed').textContent = minutes(audio.currentTime);
  $('duration').textContent = minutes(duration);
  $('seek').disabled = !duration;
  $('seek').max = duration || 1;
  if (!$('seek').matches(':active')) $('seek').value = audio.currentTime;
  if ($('problem').textContent !== problem) $('problem').textContent = problem;
  $('problem').hidden = !problem;
  $('begin').hidden = !player.blocked;
  $('play').classList.toggle('playing', player.playing);
  $('play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
  if (song !== shownSong) {
    if (song) say(song.name);
    shownSong = song;
    stereo = false;
    sameUpdates = 0;
  }
  keepAwake();

  const list = `${index} ${songs.map((s) => s.url)}`;
  if (list === shownSongs) return;
  shownSongs = list;
  $('songs').hidden = songs.length < 2;
  $('songs').replaceChildren(...songs.map((s, i) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = s.name;
    if (i === index) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => player.play(i));
    item.append(button);
    return item;
  }));
  $('songs').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
}

// stop the screen from turning off while music plays
let awake = null;
async function keepAwake() {
  const wanted = player.playing && !document.hidden;
  if (wanted && !awake) {
    awake = 'asking';
    awake = await navigator.wakeLock?.request('screen').catch(() => null) ?? null;
    awake?.addEventListener('release', () => (awake = null));
  } else if (!wanted && awake?.release) {
    awake.release();
  }
}

// When both sides of the sound are the same, the stereo effects only draw a line, or nothing.
let stereo = false;
let sameUpdates = 0; // updates in a row that had sound, but no difference between the sides
function checkStereo() {
  let loudest = 0;
  let difference = 0;
  for (let i = 0; i < 512; i++) {
    loudest = Math.max(loudest, Math.abs(left[i]));
    difference = Math.max(difference, Math.abs(left[i] - right[i]));
  }
  if (difference >= 128) { // 2 pixels at normal sensitivity
    stereo = true;
    sameUpdates = 0;
  } else if (loudest >= 1024 && ++sameUpdates === 100) {
    stereo = false;
  }
}

/** Show the effect under the mouse, or else the selected one and whether a mono song spoils it. */
let nothingToShow = false;
function showNote(name = '') {
  const selected = NAMES[scope.position];
  $('note').textContent = name || (nothingToShow ? `${selected} (this song is mono)` : selected);
}

// --- controls ----------------------------------------------------------------------------

/** Show a message over the picture. You only see it when the controls are hidden. */
let hideMessage;
function say(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(hideMessage);
  hideMessage = setTimeout(() => $('toast').classList.remove('on'), 1500);
}

const full = () => document.fullscreenElement;

function toggleControls() {
  if (full()) document.exitFullscreen();
  else body.classList.toggle('bare');
}

function toggleFull() {
  if (full()) document.exitFullscreen();
  else $('stage').requestFullscreen?.().catch(() => {});
}

const ACTIONS = {
  choose: () => $('files').click(),
  demo: playDemo,
  play: () => (player.song ? player.toggle() : playDemo()),
  previous: () => player.songs.length && player.skip(-1),
  next: () => player.songs.length && player.skip(1),
  back: toggleControls,
  fullscreen: toggleFull,
  shuffle: () => (scope.shuffle = 35),
  trails: () => {
    trails = !trails;
    showState();
  },
  reset: () => {
    Object.assign(scope, { gain: 256, hue: 0, speed: 0 });
    trails = false;
    showState();
  },
};

const buttons = new Buttons((button) => {
  if (button === PAD.START) ACTIONS.play();
  else if (button === PAD.SELECT) toggleControls();
  else if (button === PAD.L1) ACTIONS.previous();
  else if (button === PAD.R1) ACTIONS.next();
  else if (button === PAD.L2) player.seek(player.audio.currentTime - 5);
  else if (button === PAD.R2) player.seek(player.audio.currentTime + 5);
});

// the sensitivity slider goes from 16 to 768 in equal ratios, so each bit makes a similar difference
const RANGE = Math.log(GAIN_MAX / GAIN_MIN);

/** Update the controls to match the effects. The buttons can change these too. */
let shown = '';
function showState() {
  const { position, gain, hue, speed, fade, video } = scope;
  const spoiled = sameUpdates >= 100 && NAMES[position].startsWith('Stereo');
  const state = [position, gain, hue, speed, fade !== FADE_NORMAL, video, trails, stereo, spoiled].join();
  if (state === shown) return;
  const before = shown.split(',');
  shown = state;

  [...$('effects').children].forEach((button, i) => button.setAttribute('aria-pressed', i === position));
  const frames = SPEEDS[video][speed];
  const often = frames === 1 ? 'Every frame' : `Every ${frames} frames`;
  if (before[0] && before[0] !== String(position)) say(spoiled ? `${NAMES[position]} (this song is mono)` : NAMES[position]);
  else if (before[3] && before[3] !== String(speed)) say(`Update: ${often.toLowerCase()}`);

  $('gain').value = Math.log(gain / GAIN_MIN) / RANGE;
  $('gain-value').textContent = `${Math.round(gain / 2.56)}%`;
  $('speed').value = speed;
  $('speed-value').textContent = often;
  $('hue').value = hue >> 8;
  body.style.setProperty('--tint', `hsl(${Math.round(((hue >> 8) * 360) / 256)} 100% 50%)`);
  $('trails').setAttribute('aria-pressed', trails);
  $('lamp-trails').classList.toggle('on', fade !== FADE_NORMAL || trails);
  $('lamp-stereo').classList.toggle('on', stereo);
  $('lamp-video').classList.add('on');
  $('lamp-video').textContent = video.toUpperCase();
  nothingToShow = spoiled;
  showNote();
  save();
}

const OPTIONS = ['ntsc', 'interlaced', 'sharp', 'inOrder'];
let field = 0;
function applyOptions() {
  const video = $('ntsc').checked ? 'ntsc' : 'pal';
  if (!image || video !== scope.video) {
    setVideo(video);
    if (!started) drawStartPicture();
  }
  if (!$('interlaced').checked) gpu.field = null;
  canvas.classList.toggle('sharp', $('sharp').checked);
  player.inOrder = $('inOrder').checked;
}

// --- running -----------------------------------------------------------------------------

function step(time) {
  let pad = buttons.read();
  if (!started) return;
  if (trails) pad |= PAD.TRIANGLE;
  scope.control(pad);
  if (scope.wantSound) {
    player.read(time, left, right);
    scope.loadSound(left, right);
    checkStereo();
  }
  if ($('interlaced').checked) {
    field ^= 1;
    gpu.field = field;
  }
  drawFrame(gpu, scope);
}

let next = 0; // when the next step is due
function run(now) {
  requestAnimationFrame(run);
  const period = 1000 / scope.fps;
  if (now - next > 100) next = now; // far behind, for example after being in the background: start again from here
  let steps = 0;
  for (; next <= now; next += period, steps++) step(next);
  if (steps && started) {
    showPicture();
    showState();
  }
}

// --- set everything up -------------------------------------------------------------------

scope.position = savedNumber('position', 0, NAMES.length - 1, -1);
if (scope.position < 0) scope.position = Math.floor(Math.random() * NAMES.length); // like the original, the first time
scope.gain = savedNumber('gain', GAIN_MIN, GAIN_MAX, scope.gain);
scope.hue = savedNumber('hue', 0, 0xffff, scope.hue);
scope.speed = savedNumber('speed', 0, SPEEDS.pal.length - 1, scope.speed);
trails = saved.trails === true;
player.setVolume(savedNumber('volume', 0, 100, 100) / 100);
$('volume').value = player.volume;
for (const id of OPTIONS) {
  $(id).checked = saved[id] === true;
  $(id).addEventListener('change', () => {
    applyOptions();
    save();
  });
}
applyOptions();
drawStartPicture();
drawMenu();
showState();
showSong();
$('fullscreen').hidden = !document.fullscreenEnabled;

document.addEventListener('click', (event) => {
  const name = event.target.closest('[data-do]')?.dataset.do;
  if (name) ACTIONS[name]();
});
document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'f' && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) toggleFull();
});
canvas.addEventListener('dblclick', toggleFull);
document.addEventListener('fullscreenchange', () => body.classList.toggle('full', !!full()));
document.addEventListener('visibilitychange', keepAwake);

$('files').addEventListener('change', () => {
  addFiles($('files').files);
  $('files').value = ''; // so the same file can be chosen again
});
$('seek').addEventListener('input', () => player.seek($('seek').valueAsNumber));
$('volume').addEventListener('input', () => {
  player.setVolume($('volume').valueAsNumber);
  save();
});
$('gain').addEventListener('input', () => scope.setGain(Math.round(GAIN_MIN * Math.exp(RANGE * $('gain').valueAsNumber))));
$('speed').addEventListener('input', () => (scope.speed = $('speed').valueAsNumber));
$('hue').addEventListener('input', () => (scope.hue = $('hue').valueAsNumber << 8));
$('panel').addEventListener('input', showState);
addEventListener('pointerup', () => {
  player.ctx?.resume(); // in case the browser held the sound back until there was a click
  // the keys control the effects again, not the last thing you clicked
  setTimeout(() => document.activeElement.blur());
});

// drop music anywhere on the page
addEventListener('dragover', (event) => {
  event.preventDefault();
  body.classList.add('dropping');
});
addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) body.classList.remove('dropping');
});
addEventListener('drop', (event) => {
  event.preventDefault();
  body.classList.remove('dropping');
  addFiles(event.dataTransfer.files);
});

// hide the mouse pointer over the picture when it hasn't moved for a while
let hidePointer;
for (const type of ['pointermove', 'pointerdown']) {
  $('stage').addEventListener(type, () => {
    $('stage').classList.remove('idle');
    clearTimeout(hidePointer);
    hidePointer = setTimeout(() => $('stage').classList.add('idle'), 2500);
  });
}

requestAnimationFrame(run);
