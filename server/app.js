// Puts the parts together and serves HTTP. Used by index.js and by the tests.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { loadPin, readJson, writeJson } from './config.js';
import { findInterfaces, isClientAllowed, isHostAllowed, isOriginAllowed } from './network.js';
import { Library } from './library.js';
import { State } from './state.js';
import { Auth } from './auth.js';
import { Sockets } from './sockets.js';

const PUBLIC = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'public');
const PAGES = { '/': 'remote.html', '/tv': 'tv.html', '/admin': 'admin.html' };
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const LONG_CACHE = 'private, max-age=31536000, immutable';
const MAX_LOGIN_BYTES = 200;

/** Exact URL -> file. Anything not listed does not exist, so paths cannot escape public/. */
function staticFiles() {
  const files = new Map(Object.entries(PAGES).map(([url, file]) => [url, path.join(PUBLIC, file)]));
  for (const folder of ['css', 'js']) {
    for (const name of fs.readdirSync(path.join(PUBLIC, folder))) {
      files.set(`/${folder}/${name}`, path.join(PUBLIC, folder, name));
    }
  }
  return files;
}

export async function createApp({
  folders, mainFolder, dataDir, port, host = null, interfaces = findInterfaces,
  clientAllowed = isClientAllowed, clock, log = console,
}) {
  const pin = loadPin(dataDir);
  const stateFile = path.join(dataDir, 'state.json');
  const sessionFile = path.join(dataDir, 'sessions.json');
  const save = (file) => (value) => {
    try {
      writeJson(file, value);
    } catch (error) {
      log.warn(`Could not save ${file}: ${error.message}`);
    }
  };

  let sockets;
  const library = new Library({
    folders,
    mainFolder,
    cacheDir: path.join(dataDir, 'cache'),
    onBadPhoto: (photo) => {
      log.warn(`Skipped ${photo.name}: damaged, the picture could not be read.`);
      state.setPhotos(library.photos);
    },
  });
  await library.scan();

  const state = new State({
    photos: library.photos,
    saved: readJson(stateFile),
    save: save(stateFile),
    clock,
    onChange: ({ photosChanged }) => {
      if (photosChanged) sockets?.sendPhotos();
      sockets?.sendState();
    },
  });
  const auth = new Auth({ pin, sessions: readJson(sessionFile) ?? [], save: save(sessionFile) });

  async function rescan() {
    const say = (text) => {
      sockets.scanText = text;
      sockets.sendStatus();
    };
    say('Looking for photos…');
    try {
      const before = { photos: library.photos, skipped: library.skipped };
      await library.scan();
      if (library.photos.length === 0 && before.photos.length > 0) {
        library.restore(before);
        say('No photos were found, so the old list was kept. Is the photo folder still there?');
        return;
      }
      state.setPhotos(library.photos);
      say(`Finished. ${library.photos.length} photos found.`);
      library.makeAllSmall();
    } catch (error) {
      log.warn(`Rescan failed: ${error.message}`);
      say('The photo folder could not be read, so the old list was kept.');
    }
  }
  /** Called only by index.js when the host changes the list on this laptop. */
  async function setFolders(list) {
    await library.setFolders(list);
    state.setPhotos(library.photos);
    sockets.scanText = `The photo folders were changed on the laptop. ${library.photos.length} photos found.`;
    sockets.sendStatus();
    library.makeAllSmall();
  }

  sockets = new Sockets({ state, library, auth, rescan });

  const files = staticFiles();
  const servers = new Map(); // address -> http.Server
  let boundPort = port;
  let current = interfaces();

  function refuse(res, status, text, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(text);
  }

  const allowed = (req) => clientAllowed(req.socket.remoteAddress, current)
    && isHostAllowed(req.headers.host, current, boundPort);

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!allowed(req)) return refuse(res, 403, 'Only devices on the home network can use this.');
    // "ws://host" is spelled out because older Safari does not count it as 'self'.
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; "
      + `img-src 'self'; connect-src 'self' ws://${req.headers.host}; `
      + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

    const [pathname, query = ''] = req.url.split('?');
    if (pathname === '/api/login') {
      if (req.method !== 'POST') return refuse(res, 405, 'Use POST.', { Allow: 'POST' });
      return login(req, res);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(res, 405, 'Use GET.', { Allow: 'GET, HEAD' });

    const photo = /^\/photo\/([0-9a-f]{20})\/(small|original)$/.exec(pathname);
    if (photo) return sendPhoto(req, res, photo[1], photo[2], new URLSearchParams(query).get('v'));

    const file = files.get(pathname);
    if (!file) return refuse(res, 404, 'Not found.');
    const body = await fs.promises.readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function sendPhoto(req, res, id, size, version) {
    const photo = library.get(id);
    const hidden = state.hiddenIds.has(id);
    if (!photo || (hidden && !(size === 'small' && auth.isAdmin(req)))) return refuse(res, 404, 'Not found.');
    const cache = !hidden && version === photo.version ? LONG_CACHE : 'no-store';

    if (size === 'small') {
      const body = await library.small(photo);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': body.length, 'Cache-Control': cache });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    const handle = await open(photo.file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size: bytes } = await handle.stat();
      res.writeHead(200, { 'Content-Type': photo.type, 'Content-Length': bytes, 'Cache-Control': cache });
      if (req.method === 'HEAD' || bytes === 0) res.end();
      else await pipeline(handle.createReadStream({ end: bytes - 1, autoClose: false }), res);
    } finally {
      await handle.close();
    }
  }

  async function login(req, res) {
    if (!isOriginAllowed(req.headers.origin, req.headers.host)) return refuse(res, 403, 'Not allowed.');
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > MAX_LOGIN_BYTES) return refuse(res, 413, 'Too long.', { Connection: 'close' });
    }
    let given;
    try {
      given = JSON.parse(text)?.pin;
    } catch { /* handled below */ }
    if (typeof given !== 'string') return refuse(res, 400, 'Send a PIN.');

    const result = auth.login(given, req.socket.remoteAddress);
    if (result.token) {
      res.writeHead(204, { 'Set-Cookie': auth.cookie(result.token), 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (result.lockedSeconds) {
      const minutes = Math.ceil(result.lockedSeconds / 60);
      return refuse(res, 429, `Too many wrong PINs. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        { 'Retry-After': result.lockedSeconds });
    }
    return refuse(res, 401, `Wrong PIN. ${result.left} ${result.left === 1 ? 'try' : 'tries'} left.`);
  }

  function onRequest(req, res) {
    handle(req, res).catch((error) => {
      const clientLeft = error.code === 'ERR_STREAM_PREMATURE_CLOSE' || error.code === 'ECONNRESET';
      if (!clientLeft) log.warn(`Problem with ${req.url.split('?')[0]}: ${error.message}`);
      if (res.headersSent) res.destroy();
      else refuse(res, error.code === 'ENOENT' ? 404 : 500, 'That could not be loaded.');
    });
  }

  function onUpgrade(req, socket, head) {
    socket.on('error', () => {});
    const deny = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!allowed(req) || !isOriginAllowed(req.headers.origin, req.headers.host)) return deny('403 Forbidden');
    const [pathname, query = ''] = req.url.split('?');
    const role = new URLSearchParams(query).get('role');
    if (pathname !== '/ws' || !sockets.accept(req, socket, head, role)) deny('400 Bad Request');
  }

  async function listen(address) {
    const server = http.createServer(onRequest);
    server.on('upgrade', onUpgrade);
    servers.set(address, server);
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: address, port: boundPort }, resolve);
      });
      server.removeAllListeners('error');
      server.on('error', (error) => log.warn(`Network problem on ${address}: ${error.message}`));
      boundPort = server.address().port;
    } catch (error) {
      servers.delete(address);
      throw error;
    }
  }

  const wanted = () => {
    current = interfaces();
    const chosen = host ? current.filter((i) => i.address === host) : current;
    return chosen.map((i) => i.address);
  };

  return {
    pin, library, state, sockets, auth, setFolders,
    get port() { return boundPort; },
    addresses: () => [...servers.keys()].filter((a) => a !== '127.0.0.1'),
    async start() {
      await listen('127.0.0.1');
      for (const address of wanted()) await listen(address);
      library.makeAllSmall();
    },
    /** Picks up new addresses, e.g. when Wi-Fi reconnects. Returns those added. */
    async refreshNetwork() {
      const added = [];
      for (const address of wanted()) {
        if (servers.has(address)) continue;
        try {
          await listen(address);
          added.push(address);
        } catch { /* not usable yet: tried again next time */ }
      }
      return added;
    },
    async close() {
      state.stop();
      sockets.close();
      await Promise.all([...servers.values()].map((server) => new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      })));
      await library.close();
    },
  };
}
