/*
 * Plays music files, and finds the samples you're hearing so the effects can use them.
 */

const SIZE = 512; // samples a side that the effects need
const HISTORY = 32768; // how far back to look: 0.7 s, enough for slow wireless headphones

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp16 = (v) => clamp(v, -32768, 32767);

/**
 * Turn a sample (-1 to 1) into what the PS1's effects get: 16 bits, at 0.924 of the level
 * on the disc.
 */
export function toRaw(sample) {
  const s = clamp16(Math.round(sample * 32768));
  return (clamp16((s * 31130) >> 15) * 31880) >> 15;
}

/**
 * Copy the 512 samples that end just before buffer[end].
 * The PS1 keeps them in a ring, so the oldest one can be anywhere, and the wave has a jump
 * where new sound meets old. number is how many samples came before buffer[end], and
 * decides where the jump is. With inOrder, the oldest sample goes first instead.
 */
export function copyRing(buffer, end, number, out, inOrder = false) {
  for (let i = 0; i < SIZE; i++) {
    const to = inOrder ? i : (number - SIZE + i) & (SIZE - 1);
    out[to] = toRaw(buffer[end - SIZE + i]);
  }
}

export class Player {
  /** onChange runs whenever something worth showing changes: the song, the time, play or pause. */
  constructor(onChange) {
    this.onChange = onChange;
    this.songs = []; // { name, url, demo }
    this.index = -1; // the current song
    this.volume = 1;
    this.inOrder = false;
    this.blocked = false; // true if the browser wants a click before it plays anything
    this.left = new Float32Array(HISTORY);
    this.right = new Float32Array(HISTORY);
    this.audio = new Audio();
    this.audio.addEventListener('ended', () => this.skip(1));
    for (const event of ['play', 'pause', 'timeupdate', 'durationchange', 'error']) {
      this.audio.addEventListener(event, onChange);
    }
  }

  get song() {
    return this.songs[this.index];
  }

  get playing() {
    return !this.audio.paused;
  }

  /** Browsers only allow sound after a click or a key press, so this waits for the first play(). */
  connect() {
    if (this.ctx) return;
    const ctx = new AudioContext({ sampleRate: 44100 });
    const stereo = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' }); // mono goes to both sides
    const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    this.speaker = new GainNode(ctx, { gain: this.volume ** 2 });
    ctx.createMediaElementSource(this.audio).connect(stereo);
    // the effects get the sound before the volume control
    stereo.connect(this.speaker).connect(ctx.destination);
    stereo.connect(split);
    this.taps = [0, 1].map((side) => {
      const tap = new AnalyserNode(ctx, { fftSize: HISTORY });
      split.connect(tap, side);
      return tap;
    });
    this.ctx = ctx;
  }

  setVolume(volume) {
    this.volume = volume;
    if (this.speaker) this.speaker.gain.value = volume ** 2; // squared, so it sounds more even
  }

  /** Add songs, and play the first new one unless your music is already playing. */
  add(songs) {
    if (!songs.length) return;
    const busy = this.playing && !this.song.demo;
    if (this.song?.demo) this.stop();
    this.songs = this.songs.filter((song) => !song.demo);
    const first = this.songs.length;
    this.songs.push(...songs);
    if (busy) this.onChange();
    else this.play(first);
  }

  stop() {
    this.audio.pause();
    this.index = -1;
  }

  async play(index = this.index) {
    const song = this.songs[index];
    if (!song) return;
    if (index !== this.index) {
      this.index = index;
      this.audio.src = song.url;
      this.audio.loop = !!song.demo;
    }
    this.connect();
    this.ctx.resume();
    try {
      await this.audio.play();
      this.blocked = false;
    } catch (error) {
      // it's blocked, it can't be played, or you've already chosen another song
      this.blocked = error.name === 'NotAllowedError';
    }
    this.onChange();
  }

  toggle() {
    if (this.playing) this.audio.pause();
    else this.play();
  }

  /** Go forward or back through the songs, and round again at the end. */
  skip(by) {
    const to = (this.index + by + this.songs.length) % this.songs.length;
    if (to === this.index) this.audio.currentTime = 0;
    this.play(to);
  }

  seek(seconds) {
    const { duration } = this.audio;
    if (duration > 0) this.audio.currentTime = clamp(seconds, 0, duration);
  }

  /** Fill left and right with the samples heard at a time (as given by performance.now()). */
  read(time, left, right) {
    const { ctx } = this;
    if (!ctx) return;
    let made;
    for (let tries = 0; tries < 3; tries++) {
      // if new sound arrives between reading the two sides, they don't line up: try again
      made = ctx.currentTime;
      this.taps[0].getFloatTimeDomainData(this.left);
      this.taps[1].getFloatTimeDomainData(this.right);
      if (ctx.currentTime === made) break;
    }
    const newest = Math.round(made * ctx.sampleRate);
    const heard = Math.round(this.heardAt(time) * ctx.sampleRate);
    const late = clamp(newest - heard, 0, HISTORY - SIZE);
    copyRing(this.left, HISTORY - late, newest - late, left, this.inOrder);
    copyRing(this.right, HISTORY - late, newest - late, right, this.inOrder);
  }

  /** Sound takes a while to reach your ears. This gives the audio time of what you hear at a time. */
  heardAt(time) {
    const { contextTime, performanceTime } = this.ctx.getOutputTimestamp?.() ?? {};
    if (performanceTime) return contextTime + (time - performanceTime) / 1000;
    return this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }
}
