// Opens soundscope.html in a hidden, muted Chrome, plays a music file and tries all the controls.
// Usage: node browser.mjs <music file> <folder for pictures>
// Needs Node 22 or newer, Google Chrome and ffmpeg. The music is only read, never copied.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toRaw } from '../src/player.js';
import { NAMES } from '../src/scope.js';
import { openChrome, wait } from './chrome.mjs';

const [music, out] = process.argv.slice(2).map((path) => resolve(path));
const songName = basename(music, extname(music));
mkdirSync(out, { recursive: true });

let failed = 0;
function check(what, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail === '' ? '' : `  (${detail})`}`);
}

// the song decoded by ffmpeg, as the effects should get it: one list for each side
const decoded = execFileSync('ffmpeg', ['-v', 'error', '-i', `file:${music}`, '-f', 'f32le', '-ar', '44100', '-ac', '2', '-'], { maxBuffer: 2 ** 31 });
const samples = new Float32Array(decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.length));
const [songL, songR] = [0, 1].map((side) => Int16Array.from({ length: samples.length / 2 }, (_, i) => toRaw(samples[2 * i + side])));

const page = await openChrome(new URL('../soundscope.html', import.meta.url).href);
const { run, text, until, click, press } = page;
await page.send('Performance.enable', { timeDomain: 'timeTicks' });

const MONO = ' (this song is mono)';
// the selected effect's name, shown after the Effects heading
const effect = async () => (await text('#note')).replace(MONO, '');
const lamp = (name) => run(`document.querySelector('#lamp-${name}').classList.contains('on')`);
const value = (id) => run(`document.querySelector('#${id}').value`);
// a copy of the picture that's quick to read
const PIXELS = `(() => {
  const c = document.querySelector('#picture');
  const copy = new OffscreenCanvas(c.width, c.height).getContext('2d', { willReadFrequently: true });
  copy.drawImage(c, 0, 0);
  return { width: c.width, height: c.height, data: copy.getImageData(0, 0, c.width, c.height).data };
})()`;
const lit = () => run(`(() => {
  const { data } = ${PIXELS};
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] | data[i + 1] | data[i + 2]) n++;
  return n;
})()`);

/** The page's audio element, which isn't in the document. */
async function audio(code) {
  const { result } = await page.send('Runtime.evaluate', { expression: 'HTMLAudioElement.prototype' });
  const { objects } = await page.send('Runtime.queryObjects', { prototypeObjectId: result.objectId });
  const { result: answer } = await page.send('Runtime.callFunctionOn', {
    objectId: objects.objectId, returnByValue: true, functionDeclaration: `function () { const audio = this[0]; return ${code}; }`,
  });
  return answer.value;
}

async function context(code) {
  const { result } = await page.send('Runtime.evaluate', { expression: 'AudioContext.prototype' });
  const { objects } = await page.send('Runtime.queryObjects', { prototypeObjectId: result.objectId });
  const { result: answer } = await page.send('Runtime.callFunctionOn', {
    objectId: objects.objectId, returnByValue: true, functionDeclaration: `function () { const context = this[0]; return ${code}; }`,
  });
  return answer.value;
}

/** How busy the page is, and how many pictures it has drawn. */
async function stats() {
  const { metrics } = await page.send('Performance.getMetrics');
  return { ...Object.fromEntries(metrics.map((m) => [m.name, m.value])), frames: await run('window.frames2') };
}

async function chooseFiles(button, files) {
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  const chooser = page.once('Page.fileChooserOpened');
  await click(button);
  const { backendNodeId } = await chooser;
  await page.send('DOM.setFileInputFiles', { files, backendNodeId });
}

async function goTo(position) {
  await click(`#effects button:nth-child(${position + 1})`);
}

/**
 * Read the wave from the picture. "Thin wave" draws a line from each sample to the next, each in
 * its own column, so this returns the top and bottom of every column (-1 if it's empty).
 */
const readWave = () => run(`(async () => {
  await new Promise(requestAnimationFrame);
  const { width, height, data } = ${PIXELS};
  const columns = [];
  for (let x = 64; x < 575; x++) {
    let top = -1;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
      if (!data[(y * width + x) * 4]) continue;
      if (top < 0) top = y;
      bottom = y;
    }
    columns.push([top, bottom]);
  }
  return { columns, time: performance.now() };
})()`);

/** The wave in the picture, and where the player's clock says the song is (in samples). */
async function waveAndTime() {
  const [at, asked] = await audio('[audio.currentTime, performance.now()]');
  const { columns, time } = await readWave();
  return { columns, middle: Math.round((at + (time - asked) / 1000) * 44100) };
}

/**
 * How far the picture is from the song on average, in pixels, if its 512 samples end at a
 * place in the song and the oldest one is in column oldest.
 */
function difference(columns, end, oldest) {
  const height = (i) => {
    const at = end - 512 + ((i - oldest) & 511);
    return Math.min(507, Math.max(0, ((songL[at] + songR[at]) >> 7) + 254)); // line 2 is at the top
  };
  let total = 0;
  let here = height(0);
  for (let i = 0; i < 511; i++) {
    const next = height(i + 1);
    total += Math.abs(Math.min(here, next) - columns[i][0]) + Math.abs(Math.max(here, next) - columns[i][1]);
    here = next;
  }
  return total / 1022;
}

try {
  console.log('\nStart screen');
  check('the start screen is showing', await run(`!document.querySelector('#start').hidden`));
  check('there are 24 menu pictures', (await run(`document.querySelectorAll('#effects canvas').length`)) === 24);
  check('the start picture is drawn', (await lit()) > 20000);
  await page.shot(join(out, 'start.png'));

  console.log('\nPlaying the music file');
  await chooseFiles('#start [data-do=choose]', [music]);
  await until(`document.querySelector('#play').classList.contains('playing')`, 'the song to start');
  check('the start screen goes away', await run(`document.querySelector('#start').hidden`));
  await wait(150);
  await page.shot(join(out, 'opening.png'));
  check('the display shows the file name', (await text('#song')) === songName);
  await until(`document.querySelector('#elapsed').textContent !== '0:00'`, 'the time to move');
  const duration = await audio('audio.duration');
  check('the length is right', Math.abs(duration - songL.length / 44100) < 0.1, `${duration.toFixed(2)} s`);

  console.log('\nThe sound the effects get, compared with the song decoded by ffmpeg');
  await goTo(NAMES.indexOf('Thin wave'));
  await click('details:nth-of-type(1) summary');
  await click('#inOrder');
  await wait(6500); // until the opening trails are gone
  let clean = 0;
  let exact = 0;
  const behind = [];
  for (let n = 0; n < 12; n++) {
    await wait(200 + Math.random() * 200);
    const { columns, middle } = await waveAndTime();
    if (columns.some(([top, bottom]) => top < 1 || bottom > 506)) continue; // too loud to compare
    clean++;
    let best = Infinity;
    let at;
    for (let end = Math.max(512, middle - 22050); end < Math.min(songL.length, middle + 22050); end++) {
      const average = difference(columns, end, 0);
      if (average < best) [best, at] = [average, end];
    }
    if (best < 0.05) exact++;
    behind.push((middle - at) / 44.1);
  }
  check('the wave on screen is exactly the song', clean >= 5 && exact === clean, `${exact} of ${clean} pictures`);
  const delay = `${Math.min(...behind).toFixed(0)} to ${Math.max(...behind).toFixed(0)} ms behind the player's clock`;
  const reported = await context('(context.outputLatency + context.baseLatency) * 1000');
  check('it waits for the sound to be heard', Math.min(...behind) > reported - 10 && Math.max(...behind) < reported + 45, `${delay}; Chrome says sound is ${reported.toFixed(0)} ms late`);

  await click('#inOrder');
  await wait(100);
  let withJump = 0;
  exact = 0;
  const jumps = new Set();
  for (let n = 0; n < 12; n++) {
    await wait(100 + Math.random() * 100);
    const { columns, middle } = await waveAndTime();
    if (columns.some(([top, bottom]) => top < 1 || bottom > 506)) continue;
    withJump++;
    // find the first 30 columns in the song, then try every place for the jump
    let best = Infinity;
    let oldest;
    for (let start = Math.max(512, middle - 8820); start < Math.min(songL.length - 512, middle + 4410); start++) {
      let same = true;
      for (let i = 0; same && i < 30; i++) {
        const [y0, y1] = [0, 1].map((k) => ((songL[start + i + k] + songR[start + i + k]) >> 7) + 254);
        same = columns[i][0] === Math.min(y0, y1) && columns[i][1] === Math.max(y0, y1);
      }
      for (let jump = 30; same && jump < 512; jump++) {
        const average = difference(columns, start + jump, jump);
        if (average < best) [best, oldest] = [average, jump];
      }
    }
    if (best < 0.05) {
      exact++;
      jumps.add(oldest);
    }
  }
  check('without "Clean wave", it has the PS1\'s jump, and the jump moves', exact >= withJump / 2 && exact >= 3 && jumps.size > 2,
    `found in ${exact} of ${withJump} pictures (it can't be found near the left edge), in columns ${[...jumps].join(', ')}`);

  console.log('\nAll 24 effects');
  await run(`(() => {
    window.frames2 = 0;
    const put = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      window.frames2++;
      put.apply(this, args);
    };
  })()`);
  const pictures = [];
  const loads = [];
  let names = 0;
  let moving = 0;
  let empty = [];
  const rates = [];
  await goTo(0);
  for (let position = 0; position < 24; position++) {
    if (position) await press('ArrowRight');
    if ((await audio('audio.currentTime')) > 14) await audio('audio.currentTime = 1');
    await wait(150);
    if ((await effect()) === NAMES[position]) names++;
    const before = await stats();
    const a = await run(`document.querySelector('#picture').toDataURL()`);
    await wait(900);
    const b = await run(`document.querySelector('#picture').toDataURL()`);
    const after = await stats();
    const seconds = after.Timestamp - before.Timestamp;
    loads.push([(100 * (after.TaskDuration - before.TaskDuration)) / seconds, NAMES[position]]);
    rates.push((after.frames - before.frames) / seconds);
    if (a !== b) moving++;
    if ((await lit()) < 50) empty.push(NAMES[position]);
    pictures.push(b);
  }
  check('the arrow key goes through them in order', names === 24, `${names} of 24 names`);
  // when both sides are the same, the butterfly's triangles have no area, so the PS1 wouldn't draw them
  const mono = songL.every((v, i) => Math.abs(v - songR[i]) < 128);
  const expected = mono ? ['Stereo butterfly'] : [];
  check('every effect moves', moving === 24 - expected.length, `${moving} of 24`);
  check('none is empty, except the butterfly if the song is mono', empty.join() === expected.join(), `${mono ? 'mono' : 'stereo'} song; empty: ${empty.join(', ') || 'none'}`);
  await goTo(NAMES.indexOf('Stereo line'));
  await wait(200);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });
  await wait(100);
  check('the Stereo light and the note about mono songs are right', (await lamp('stereo')) === !mono && (await text('#note')).endsWith(MONO) === mono,
    `note: ${(await text('#note')) || 'none'}`);
  await page.shot(join(out, 'stereo-line.png'));
  await goTo(23);
  check('they run at 50 frames a second', Math.min(...rates) > 48 && Math.max(...rates) < 52, `${Math.min(...rates).toFixed(1)} to ${Math.max(...rates).toFixed(1)}`);
  loads.sort(([x], [y]) => y - x);
  const average = loads.reduce((sum, [load]) => sum + load, 0) / loads.length;
  check('they are quick enough', loads[0][0] < 50, `on average ${average.toFixed(0)}% of one processor core, at most ${loads[0][0].toFixed(0)}% (${loads[0][1]})`);
  const sheet = await run(`(async () => {
    const sheet = new OffscreenCanvas(6 * 324 + 4, 4 * 270 + 4);
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#444';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = '#fff';
    ctx.font = '16px sans-serif';
    const names = ${JSON.stringify(NAMES)};
    for (const [i, url] of ${JSON.stringify(pictures)}.entries()) {
      const image = new Image();
      image.src = url;
      await image.decode();
      const [x, y] = [4 + (i % 6) * 324, 4 + Math.floor(i / 6) * 270];
      ctx.fillText((i + 1) + '  ' + names[i], x + 4, y + 18);
      ctx.drawImage(image, x, y + 26, 320, 240);
    }
    const bytes = new Uint8Array(await (await sheet.convertToBlob()).arrayBuffer());
    return Array.from(bytes, (v) => String.fromCharCode(v)).join('');
  })()`);
  writeFileSync(join(out, 'effects.png'), Buffer.from(sheet, 'latin1'));

  console.log('\nKeyboard');
  await press('ArrowRight');
  check('Right goes from the last effect to the first', (await effect()).startsWith(NAMES[0]));
  await press('ArrowLeft');
  check('Left goes back to the last', (await effect()).startsWith(NAMES[23]));
  await press('ArrowDown');
  const slower = await text('#speed-value');
  await press('ArrowUp');
  check('Down and Up change the update speed', slower === 'Every 2 frames' && (await text('#speed-value')) === 'Every frame', slower);
  await goTo(NAMES.indexOf('Thin wave'));
  await page.keyEvent('keyDown', 'x');
  await press('ArrowUp', 400);
  const line = await run(`(() => { const { width, data } = ${PIXELS}; return [...data.slice((254 * width + 5) * 4, (254 * width + 5) * 4 + 3)]; })()`);
  await page.keyEvent('keyUp', 'x');
  check('X + Up makes it more sensitive', parseInt(await text('#gain-value'), 10) > 120, await text('#gain-value'));
  check('the blue marks show', line[2] > 240 && line[0] === 0, `middle line colour ${line}`);
  check('X + Up does not change the update speed', (await text('#speed-value')) === 'Every frame');
  await press('s', 300);
  check('S changes the colour', Number(await value('hue')) > 20, `${await value('hue')} of 255`);
  await page.keyEvent('keyDown', 't');
  await wait(200);
  const trailsOn = await lamp('trails');
  await page.keyEvent('keyUp', 't');
  check('T turns on the trails', trailsOn);
  await wait(6600);
  check('the trails end about 6 seconds later', !(await lamp('trails')));
  await press('c', 20);
  const seen = new Set();
  for (let n = 0; n < 30; n++) {
    seen.add(await effect());
    await wait(30);
  }
  const ended = await effect();
  await wait(400);
  check('C shuffles for a moment', seen.size >= 5 && (await effect()) === ended, `${seen.size} effects seen, ended on ${ended}`);
  await press(' ');
  check('Space pauses', await audio('audio.paused'));
  await click('[data-do=reset]'); // readWave() looks for the wave's normal colour
  await goTo(NAMES.indexOf('Thin wave'));
  await wait(900);
  const flat = await readWave();
  check('the wave is flat when paused', flat.columns.every(([top, bottom]) => top === 254 && bottom === 254));
  await page.shot(join(out, 'paused.png'));
  await press(' ');
  await wait(100);
  check('Space plays again', !(await audio('audio.paused')));
  await audio('audio.currentTime = 8');
  await press('l');
  const forward = await audio('audio.currentTime');
  await press('j');
  const back = await audio('audio.currentTime');
  check('L and J jump 5 seconds', forward > 12.5 && forward < 14 && back > 7.5 && back < 9.5, `8 to ${forward.toFixed(1)} to ${back.toFixed(1)} s`);
  await press('h');
  check('H hides the controls', await run(`getComputedStyle(document.querySelector('#panel')).display === 'none'`));
  await press('ArrowRight');
  await wait(100);
  check('the effect name shows over the picture', await run(`getComputedStyle(document.querySelector('#toast')).opacity > 0.5`), await text('#toast'));
  await page.shot(join(out, 'controls-hidden.png'));
  await click('#back');
  check('"Show controls" brings them back', await run(`getComputedStyle(document.querySelector('#panel')).display !== 'none'`));
  await page.send('Page.bringToFront'); // hidden Chrome doesn't allow full screen otherwise
  await press('f');
  await wait(500);
  const isFull = await run(`document.fullscreenElement?.id === 'stage'`);
  await press('f');
  await wait(500);
  check('F turns full screen on and off', isFull && (await run(`!document.fullscreenElement`)));

  console.log('\nController (simulated)');
  await run(`navigator.getGamepads = () => [null, { mapping: 'standard', buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: (window.pressed ?? []).includes(i) })) }]`);
  const controller = async (pressed, ms = 80) => {
    await run(`window.pressed = ${JSON.stringify(pressed)}`);
    await wait(ms);
    await run(`window.pressed = []`);
    await wait(60);
  };
  await goTo(4);
  await controller([15]);
  const right = await effect();
  await controller([14]);
  check('Right and Left', right.startsWith(NAMES[5]) && (await effect()).startsWith(NAMES[4]));
  await run(`document.querySelector('[data-do=reset]').click()`);
  await controller([0, 13], 400);
  check('Cross + Down makes it less sensitive', parseInt(await text('#gain-value'), 10) < 85, await text('#gain-value'));
  await controller([2], 300);
  check('Square changes the colour', Number(await value('hue')) > 20);
  await controller([9]);
  const controllerPaused = await audio('audio.paused');
  await controller([9]);
  await wait(100);
  check('Start pauses and plays', controllerPaused && !(await audio('audio.paused')));
  await controller([8]);
  const hidden = await run(`document.body.classList.contains('bare')`);
  await controller([8]);
  check('Select hides and shows the controls', hidden && !(await run(`document.body.classList.contains('bare')`)));
  await run(`navigator.getGamepads = () => []`);

  console.log('\nMouse');
  await click('[data-do=reset]');
  await page.drag('#gain', 0.7, 1);
  check('the sensitivity slider', (await text('#gain-value')) === '300%', await text('#gain-value'));
  const beforeArrow = await effect();
  await wait(50);
  await press('ArrowRight');
  check('the arrow keys still change effects after using a slider', (await effect()) !== beforeArrow && (await text('#gain-value')) === '300%');
  await page.drag('#speed', 0, 1);
  check('the update slider', (await text('#speed-value')) === 'Every 50 frames');
  await page.drag('#hue', 0, 0.5);
  check('the colour slider', Math.abs(Number(await value('hue')) - 128) < 12, `${await value('hue')} of 255`);
  await click('#trails');
  check('"Long trails" stays on', (await run(`document.querySelector('#trails').getAttribute('aria-pressed')`)) === 'true' && (await lamp('trails')));
  await wait(600);
  await page.shot(join(out, 'trails.png'));
  await click('[data-do=reset]');
  check('Reset', (await text('#gain-value')) === '100%' && (await value('hue')) === '0' && (await text('#speed-value')) === 'Every frame'
    && (await run(`document.querySelector('#trails').getAttribute('aria-pressed')`)) === 'false');
  await goTo(NAMES.indexOf('Dancing thunder'));
  await page.drag('#volume', 0.95, 0);
  await wait(300);
  check('turning the volume down does not change the picture', (await value('volume')) === '0' && (await lit()) > 20000);
  await page.drag('#volume', 0.05, 0.5);
  await page.drag('#seek', 0, 0.25);
  const sought = await audio('audio.currentTime');
  check('the song position slider', Math.abs(sought - duration / 4) < 1.5, `${sought.toFixed(1)} of ${duration.toFixed(1)} s`);
  await click('#ntsc');
  const ntscBefore = await stats();
  await wait(1000);
  const ntscAfter = await stats();
  const ntscRate = (ntscAfter.frames - ntscBefore.frames) / (ntscAfter.Timestamp - ntscBefore.Timestamp);
  check('NTSC: 480 lines, 60 frames a second', (await run(`document.querySelector('#picture').height`)) === 480 && ntscRate > 57 && ntscRate < 62
    && (await text('#lamp-video')) === 'NTSC', ntscRate.toFixed(1));
  await click('#interlaced');
  await click('#sharp');
  await wait(300);
  check('the other picture options', (await lit()) > 10000 && (await run(`getComputedStyle(document.querySelector('#picture')).imageRendering`)) === 'pixelated');

  console.log('\nSongs');
  const temp = mkdtempSync(join(tmpdir(), 'soundscope-songs-'));
  try {
    const wrong = join(temp, 'notes.txt');
    const broken = join(temp, 'broken.mp3');
    writeFileSync(wrong, 'not music');
    writeFileSync(broken, 'not music either');
    const drop = async (files) => {
      const data = { items: [], files, dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await page.send('Input.dispatchDragEvent', { type, x: 400, y: 400, data });
      await wait(400);
    };
    const songs = () => run(`[...document.querySelectorAll('#songs button')].map((b) => b.textContent + (b.ariaCurrent === 'true' ? ' *' : ''))`);
    const problem = () => run(`document.querySelector('#problem').hidden ? '' : document.querySelector('#problem').textContent`);

    await drop([wrong]);
    check('a file that is not music shows a message, and the song keeps playing', (await problem()).includes('aren’t music') && !(await audio('audio.paused')), await problem());
    await drop([music]);
    const list = await songs();
    check('dropping a song adds it without stopping this one', list.length === 2 && list[0].endsWith('*') && !(await audio('audio.paused')) && (await problem()) === '');
    await press('n');
    await wait(400);
    const second = await songs();
    await press('p');
    await wait(400);
    check('N and P change the song', second[1].endsWith('*') && (await songs())[0].endsWith('*'));
    await click('#songs li:nth-child(2) button');
    await wait(400);
    check('clicking a song plays it', (await songs())[1].endsWith('*') && !(await audio('audio.paused')));
    await audio('audio.currentTime = audio.duration - 0.5');
    await wait(1500);
    const round = await audio('audio.currentTime');
    check('after the last song, it goes back to the first', (await songs())[0].endsWith('*') && round < 3 && !(await audio('audio.paused')));
    await page.shot(join(out, 'songs.png'));
    await audio('audio.pause()');
    await drop([broken]);
    check('a damaged song shows a message', (await problem()).includes('can’t play “broken”'), await problem());
    await click('#songs li:nth-child(1) button');
    await wait(400);
    check('another song still plays after that', !(await audio('audio.paused')) && (await problem()) === '');
  } finally {
    rmSync(temp, { recursive: true });
  }

  console.log('\nComing back later');
  await goTo(9);
  await page.drag('#gain', 0.7, 0.3);
  const kept = await text('#gain-value');
  await wait(900);
  const loaded = page.once('Page.loadEventFired');
  await page.send('Page.reload');
  await loaded;
  await wait(800);
  check('the settings are kept', (await effect()).startsWith(NAMES[9]) && (await text('#gain-value')) === kept
    && (await run(`document.querySelector('#ntsc').checked && document.querySelector('#interlaced').checked && document.querySelector('#sharp').checked`))
    && Math.abs((await value('volume')) - 0.5) < 0.1, `${await effect()}, ${kept}`);
  check('the start screen is back', await run(`!document.querySelector('#start').hidden`));
  await press(' ');
  await wait(1200);
  check('Space plays the demo when there is no music', (await text('#song')) === 'Demo tune' && !(await audio('audio.paused')));
  await page.send('Page.reload');
  await page.once('Page.loadEventFired');
  await wait(500);
  await run(`localStorage.setItem('soundscope', '{"position":3.5,"gain":"loud","hue":-1,"speed":99,"volume":null}')`);
  await page.send('Page.reload');
  await page.once('Page.loadEventFired');
  await wait(500);
  check('damaged settings are ignored', NAMES.includes(await effect()) && (await text('#gain-value')) === '100%' && (await value('volume')) === '1');
  await run(`(() => {
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException('', 'NotAllowedError'));
    };
  })()`);
  await chooseFiles('#start [data-do=choose]', [music]);
  await wait(300);
  const offered = await run(`!document.querySelector('#start').hidden && !document.querySelector('#begin').hidden`);
  await click('#begin');
  await wait(500);
  check('if the browser blocks the sound, there is a Play button', offered && !(await audio('audio.paused'))
    && (await run(`document.querySelector('#start').hidden`)));
  check('it loaded nothing from the internet', page.requests.every((url) => /^(file|blob|data):/.test(url)), `${page.requests.length} files`);
} catch (error) {
  failed++;
  console.log(`FAIL  ${error.stack}`);
} finally {
  await page.close();
}
console.log(`\nProblems reported by the page: ${page.problems.length ? page.problems.join('\n') : 'none'}`);
console.log(failed ? `${failed} checks failed` : 'All checks passed');
process.exit(failed || page.problems.length ? 1 : 0);
