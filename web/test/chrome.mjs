// Controls a hidden, muted Chrome with a temporary profile, for browser.mjs. Needs Node 22 or newer.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const CODES = { ' ': 'Space', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown' };
const NUMBERS = { ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };

export async function openChrome(url, { width = 1440, height = 810, dark = false, scale = 1 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'soundscope-test-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--mute-audio',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: 'ignore' });
  const ended = new Promise((done) => chrome.once('exit', done));

  let port;
  for (let tries = 0; !port; tries++) {
    await wait(100);
    try {
      [port] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
    } catch {
      if (tries > 100) throw new Error('Chrome did not start');
    }
  }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener('open', done, { once: true }));

  const waiting = new Map();
  const listeners = new Map();
  let lastId = 0;
  socket.addEventListener('message', ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(data);
    if (id) {
      const { done, fail, name } = waiting.get(id);
      waiting.delete(id);
      if (error) fail(new Error(`${name}: ${error.message}`));
      else done(result);
    } else {
      for (const listener of listeners.get(method) ?? []) listener(params);
    }
  });

  const page = {
    problems: [], // errors in the page
    requests: [], // everything the page loaded
    send(method, params = {}) {
      const id = ++lastId;
      return new Promise((done, fail) => {
        waiting.set(id, { done, fail, name: method });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, listener) {
      listeners.set(method, [...(listeners.get(method) ?? []), listener]);
    },
    once(method) {
      return new Promise((done) => page.on(method, done));
    },
    async run(code) {
      const { result, exceptionDetails } = await page.send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(`${code}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
      return result.value;
    },
    text: (selector) => page.run(`document.querySelector(${JSON.stringify(selector)}).textContent`),
    async until(code, what, seconds = 5) {
      for (let tries = 0; tries < seconds * 20; tries++) {
        if (await page.run(code)) return;
        await wait(50);
      }
      throw new Error(`Timed out waiting for ${what}`);
    },
    async place(selector, at = 0.5) {
      return page.run(`(() => {
        const e = document.querySelector(${JSON.stringify(selector)});
        e.scrollIntoView({ block: 'center' });
        const r = e.getBoundingClientRect();
        return { x: r.x + r.width * ${at}, y: r.y + r.height / 2 };
      })()`);
    },
    async click(selector, at) {
      const point = await page.place(selector, at);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    },
    async drag(selector, from, to) {
      const a = await page.place(selector, from);
      const b = await page.place(selector, to);
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...a, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...b, button: 'left', buttons: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b, button: 'left', clickCount: 1 });
    },
    keyEvent(type, key) {
      return page.send('Input.dispatchKeyEvent', {
        type, key,
        code: CODES[key] ?? `Key${key.toUpperCase()}`,
        windowsVirtualKeyCode: NUMBERS[key] ?? key.toUpperCase().charCodeAt(0),
        ...(type === 'keyDown' && key.length === 1 ? { text: key } : {}),
      });
    },
    async press(key, ms = 60) {
      await page.keyEvent('keyDown', key);
      await wait(ms);
      await page.keyEvent('keyUp', key);
    },
    async shot(path) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path, Buffer.from(data, 'base64'));
    },
    /** Change the window size, or light and dark mode. */
    async view({ width: w = width, height: h = height, dark: d = dark, scale: s = scale, touch = false }) {
      await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: s, mobile: touch });
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: touch });
      await page.send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: d ? 'dark' : 'light' },
        { name: 'hover', value: touch ? 'none' : 'hover' },
      ] });
      await wait(400);
    },
    async close() {
      socket.close();
      chrome.kill();
      await ended;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };

  page.on('Runtime.exceptionThrown', ({ exceptionDetails: e }) => page.problems.push(e.exception?.description ?? e.text));
  page.on('Runtime.consoleAPICalled', ({ type, args }) => {
    if (['error', 'warning', 'assert'].includes(type)) page.problems.push(args.map((a) => a.value ?? a.description).join(' '));
  });
  page.on('Log.entryAdded', ({ entry }) => {
    if (['error', 'warning'].includes(entry.level)) page.problems.push(`${entry.text} ${entry.url ?? ''}`);
  });
  page.on('Network.requestWillBeSent', ({ request }) => page.requests.push(request.url));
  for (const domain of ['Page', 'Runtime', 'Log', 'Network', 'DOM']) await page.send(`${domain}.enable`);
  await page.view({});
  const loaded = page.once('Page.loadEventFired');
  await page.send('Page.navigate', { url });
  await loaded;
  await wait(800);
  return page;
}
