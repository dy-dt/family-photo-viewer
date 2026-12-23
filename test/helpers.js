import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';

export class FakeClock {
  time = 0;
  #timers = new Map();
  #next = 1;
  setTimeout = (fn, ms) => {
    this.#timers.set(this.#next, { at: this.time + ms, fn });
    return this.#next++;
  };
  clearTimeout = (id) => { this.#timers.delete(id); };
  get pending() { return this.#timers.size; }
  advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.#timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.#timers.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
    }
    this.time = end;
  }
}

const cleanups = new WeakMap(); // test -> steps

/** Runs the newest step first, so an app stops before its folder is removed. */
function cleanUp(t, step) {
  if (!cleanups.has(t)) {
    const steps = [];
    cleanups.set(t, steps);
    t.after(async () => { while (steps.length) await steps.pop()(); });
  }
  cleanups.get(t).push(step);
}

export async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-viewer-test-'));
  cleanUp(t, () => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const quiet = { warn() {}, error() {}, log() {} };

export async function startApp(t, photosDir, options = {}) {
  const dataDir = options.dataDir ?? await tempDir(t);
  const app = await createApp({ folders: [photosDir], dataDir, port: 0, interfaces: () => [], log: quiet, ...options });
  await app.start();
  let closed = false;
  app.stop = async () => { if (!closed) { closed = true; await app.close(); } };
  cleanUp(t, app.stop);
  app.dataDir = dataDir;
  app.host = `127.0.0.1:${app.port}`;
  app.url = `http://${app.host}`;
  app.login = async (pin = app.pin, headers = {}) => fetch(`${app.url}/api/login`, {
    method: 'POST', body: JSON.stringify({ pin }), headers: { Origin: app.url, ...headers },
  });
  app.cookie = async () => (await app.login()).headers.get('set-cookie').split(';')[0];
  return app;
}

/** A WebSocket that remembers what it was sent and can wait for a matching message. */
export async function connect(t, app, role, { cookie, origin = app.url, headers = {} } = {}) {
  const ws = new WebSocket(`ws://${app.host}/ws?role=${role}`, {
    headers: { ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
  });
  cleanUp(t, () => ws.terminate());
  const client = { ws, messages: [], state: null, photos: null, closeCode: null };
  const waiting = new Set();
  const check = () => { for (const w of waiting) if (w.test(client)) { waiting.delete(w); w.resolve(); } };
  ws.on('message', (data) => {
    const m = JSON.parse(data);
    client.messages.push(m);
    if (m.type === 'state') client.state = m;
    if (m.type === 'photos') client.photos = m.photos;
    if (m.type === 'status') client.status = m;
    check();
  });
  ws.on('close', (code) => { client.closeCode = code; check(); });
  client.send = (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  client.until = (test, what = test.toString()) => new Promise((resolve, reject) => {
    if (test(client)) return resolve();
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), 3000);
    waiting.add({ test, resolve: () => { clearTimeout(timer); resolve(); } });
  });
  /** Wait until the server has certainly dealt with everything sent so far. */
  client.settle = () => new Promise((resolve) => { ws.once('pong', resolve); ws.ping(); });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('unexpected-response', (_, res) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
    ws.once('error', reject);
  });
  return client;
}
