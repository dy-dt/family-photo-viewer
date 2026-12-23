// The /ws endpoint: checks who is connecting, what they may send, and keeps everyone up to date.
import { WebSocketServer } from 'ws';

const HEARTBEAT_MS = 10_000;
const MAX_MISSED_BEATS = 2; // a short Wi-Fi dropout should not count as gone
const MAX_MESSAGE_BYTES = 1024;
export const NOT_SIGNED_IN = 4401;

const isId = (v) => typeof v === 'string' && /^[0-9a-f]{20}$/.test(v);
const isBool = (v) => typeof v === 'boolean';

const REMOTE = {
  show: (m) => isId(m.id),
  next: () => true,
  prev: () => true,
  slideshow: (m) => isBool(m.on),
};
const ADMIN = {
  ...REMOTE,
  lock: (m) => isBool(m.on),
  hide: (m) => isId(m.id) && isBool(m.on),
  interval: (m) => Number.isInteger(m.seconds),
  perPage: (m) => Number.isInteger(m.count),
  rescan: () => true,
  reload: (m) => m.role === 'tv' || m.role === 'remote',
};
const ALLOWED = { tv: { displayed: (m) => isId(m.id) }, remote: REMOTE, admin: ADMIN };

/** Returns the message, or null if it is malformed or this role may not send it. */
export function parseMessage(role, text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) return null;
  const allowed = ALLOWED[role];
  if (!Object.hasOwn(allowed, message.type) || !allowed[message.type](message)) return null;
  return message;
}

export class Sockets {
  #wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  #heartbeat;

  constructor({ state, library, auth, rescan }) {
    this.state = state;
    this.library = library;
    this.auth = auth;
    this.rescan = rescan;
    this.#heartbeat = setInterval(() => this.#beat(), HEARTBEAT_MS);
  }

  /** The caller has already checked the client's address, Host and Origin. */
  accept(request, socket, head, role) {
    if (!Object.hasOwn(ALLOWED, role)) return false;
    this.#wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => {}); // oversized or invalid frames: ws closes the connection itself
      if (role === 'admin' && !this.auth.isAdmin(request)) {
        ws.close(NOT_SIGNED_IN, 'PIN needed');
        return;
      }
      ws.role = role;
      ws.missed = 0;
      ws.on('pong', () => { ws.missed = 0; });
      ws.on('message', (data, isBinary) => {
        ws.missed = 0;
        const message = isBinary ? null : parseMessage(role, data.toString());
        if (message) this.#handle(ws, message);
      });
      ws.on('close', () => {
        if (role === 'tv' && !this.#connected('tv')) this.state.tvGone();
        this.sendState();
      });
      this.#send(ws, this.#photosFor(role));
      if (role === 'admin') this.#send(ws, this.#status());
      this.sendState();
    });
    return true;
  }

  #handle(ws, message) {
    const { state } = this;
    if (ws.role === 'remote' && state.remoteLocked) {
      this.#send(ws, { type: 'rejected' });
      return;
    }
    let ok = true;
    switch (message.type) {
      case 'show': ok = state.show(message.id); break;
      case 'next': ok = state.step(1); break;
      case 'prev': ok = state.step(-1); break;
      case 'slideshow': state.setSlideshow(message.on); break;
      case 'displayed': state.displayed(message.id); break;
      case 'lock': state.setLocked(message.on); break;
      case 'hide': state.setHidden(message.id, message.on); break;
      case 'interval': ok = state.setInterval(message.seconds); break;
      case 'perPage': ok = state.setPhotosPerPage(message.count); break;
      case 'rescan': this.rescan(); break;
      case 'reload': this.#broadcast(message.role, { type: 'reload' }); break;
    }
    if (!ok) this.#send(ws, { type: 'rejected' });
  }

  #connected(role) {
    return [...this.#wss.clients].some((ws) => ws.role === role && ws.readyState === ws.OPEN);
  }

  #send(ws, message) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  }

  #broadcast(role, message) {
    const text = JSON.stringify(message);
    for (const ws of this.#wss.clients) {
      if (ws.role && (role === null || ws.role === role) && ws.readyState === ws.OPEN) ws.send(text);
    }
  }

  #describe(id) {
    const photo = id && this.library.get(id);
    return photo ? { id, v: photo.version, w: photo.width, h: photo.height } : null;
  }

  sendState() {
    const { state } = this;
    this.#broadcast(null, {
      type: 'state',
      current: this.#describe(state.currentId),
      next: this.#describe(state.neighbour(1)),
      prev: this.#describe(state.neighbour(-1)),
      mode: state.mode,
      intervalSeconds: state.intervalSeconds,
      photosPerPage: state.photosPerPage,
      remoteLocked: state.remoteLocked,
      connected: { tv: this.#connected('tv'), remote: this.#connected('remote'), admin: this.#connected('admin') },
    });
  }

  #photosFor(role) {
    const { state, library } = this;
    const photos = role === 'admin'
      ? library.photos.map((p) => ({
        ...this.#describe(p.id), name: p.name, hidden: state.hiddenIds.has(p.id),
      }))
      : state.visible().map((p) => this.#describe(p.id));
    return { type: 'photos', photos };
  }

  sendPhotos() {
    for (const role of ['tv', 'remote', 'admin']) this.#broadcast(role, this.#photosFor(role));
    this.sendStatus();
  }

  #status() {
    const { photos, skipped } = this.library;
    return { type: 'status', count: photos.length, skipped, scan: this.scanText ?? '' };
  }

  sendStatus() {
    this.#broadcast('admin', this.#status());
  }

  #beat() {
    for (const ws of this.#wss.clients) {
      if (!ws.role) continue;
      if (ws.missed >= MAX_MISSED_BEATS) {
        ws.terminate(); // unplugged or out of range
        continue;
      }
      ws.missed += 1;
      ws.ping();
    }
    this.#broadcast(null, { type: 'heartbeat' });
  }

  close() {
    clearInterval(this.#heartbeat);
    for (const ws of this.#wss.clients) ws.terminate();
  }
}
