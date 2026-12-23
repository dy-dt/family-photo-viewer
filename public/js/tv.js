// The TV: one photo on black. Small copy first if needed, then the original.
import { connect } from './socket.js';
import { goFullScreen, photoUrl } from './shared.js';

const FADE_MS = 400;
const FADE_LIMIT_MS = 3000; // if the computer cannot animate at all, just show the photo
const DECODE_LIMIT_MS = 4000;
const RETRY_MS = [3000, 6000, 12_000, 30_000];

let wanted = null; // the photo the server says to show
let neighbours = [];
let shown = null; // { key, size, layer, img } for the top layer
let retries = 0;
let retryTimer = 0;

const keyOf = (photo) => (photo ? `${photo.id}:${photo.v}` : 'black');

// ---- Loading. Only the current photo and its neighbours are kept in memory. ----

const loads = new Map(); // url -> { img, ready, failed }

function load(photo, size) {
  const url = photoUrl(photo, size);
  let entry = loads.get(url);
  if (!entry) {
    const img = new Image();
    img.decoding = 'sync'; // so it never appears half drawn
    img.src = url;
    entry = { img, ready: false, failed: false };
    // Decoding can stall while the page is not being drawn. Once the file has arrived, stop waiting.
    const arrived = new Promise((resolve) => {
      img.addEventListener('load', () => setTimeout(resolve, DECODE_LIMIT_MS), { once: true });
    });
    entry.done = Promise.race([img.decode(), arrived]).then(
      () => { entry.ready = true; },
      () => { entry.failed = true; },
    );
    loads.set(url, entry);
  }
  return entry;
}

function forget(url) {
  const entry = loads.get(url);
  loads.delete(url);
  // Also cancels the download, so the photo wanted now gets the whole connection.
  if (entry && !entry.img.isConnected) entry.img.removeAttribute('src');
}

function tidy() {
  const keep = new Set([wanted, ...neighbours].filter(Boolean)
    .flatMap((photo) => [photoUrl(photo, 'small'), photoUrl(photo, 'original')]));
  for (const url of [...loads.keys()]) if (!keep.has(url)) forget(url);
}

// ---- Showing ----

/** Exact size and place, so swapping the small copy for the original does not move anything. */
function fit(img, width, height) {
  const scale = Math.min(innerWidth / width, innerHeight / height);
  const [w, h] = [width * scale, height * scale];
  Object.assign(img.style, {
    width: `${w}px`, height: `${h}px`, left: `${(innerWidth - w) / 2}px`, top: `${(innerHeight - h) / 2}px`,
  });
}

function place(photo, loaded, size) {
  const key = keyOf(photo);
  const upgrade = shown?.key === key;
  const layer = document.createElement('div');
  layer.className = 'layer';
  // If this picture is still visible in a layer underneath (A, B, then A again), leave it there.
  const img = loaded?.isConnected ? loaded.cloneNode() : loaded;
  if (img) {
    // The original's own idea of its size wins, in case its rotation is read differently.
    const dims = size === 'original' ? [loaded.naturalWidth, loaded.naturalHeight] : [photo.w, photo.h];
    fit(img, ...dims);
    img.dims = dims;
    layer.append(img);
  }
  document.body.append(layer);
  const fade = upgrade ? null
    : layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-in-out' });
  // Whatever is underneath stays until this layer truly covers it. A slow computer can take
  // longer than FADE_MS, and removing it on a timer would let black show through.
  const settle = () => {
    fade?.finish();
    while (layer.isConnected && document.body.firstChild !== layer) document.body.firstChild.remove();
    tidy();
  };
  const faded = fade ? fade.finished.then(settle, () => {}) : Promise.resolve().then(settle);
  if (fade) setTimeout(() => { if (fade.playState !== 'finished') settle(); }, FADE_LIMIT_MS);
  shown = { key, size, layer, img, faded };
}

function report() {
  if (wanted && shown?.key === keyOf(wanted)) server.send({ type: 'displayed', id: wanted.id });
}

async function show() {
  const photo = wanted;
  const key = keyOf(photo);
  const current = () => keyOf(wanted) === key;
  tidy();
  if (!photo) {
    if (shown && shown.key !== 'black') place(null, null, 'original');
    return;
  }

  const original = load(photo, 'original');
  if (!original.ready) {
    const small = load(photo, 'small');
    small.done.then(() => {
      if (current() && small.ready && shown?.key !== key && !original.ready) place(photo, small.img, 'small');
      if (small.failed) forget(photoUrl(photo, 'small'));
      if (current() && original.failed) report();
    });
    await original.done;
  }
  if (current() && shown?.key === key && shown.size === 'small') {
    await shown.faded; // or the swap would look like a sudden cut
  }
  if (!current()) return;

  if (original.ready) {
    if (shown?.key !== key || shown.size !== 'original') place(photo, original.img, 'original');
    report();
    for (const next of neighbours) {
      if (!current()) return;
      load(next, 'small');
      await load(next, 'original').done;
    }
  } else {
    report(); // the small copy stays up
    forget(photoUrl(photo, 'original'));
    if (retries < RETRY_MS.length) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { if (current()) show(); }, RETRY_MS[retries]);
      retries += 1;
    }
  }
}

const isComplete = () => shown?.key === keyOf(wanted) && shown.size === 'original';

const server = connect('tv', {
  onMessage(message) {
    if (message.type === 'reload') location.reload();
    if (message.type !== 'state') return;
    const changed = keyOf(message.current) !== keyOf(wanted) || !shown;
    const before = neighbours.map(keyOf).join();
    wanted = message.current;
    neighbours = [message.next, message.prev].filter((p) => p && keyOf(p) !== keyOf(wanted));
    if (changed) {
      retries = 0;
      clearTimeout(retryTimer);
      show();
    } else if (isComplete() && neighbours.map(keyOf).join() !== before) {
      show(); // only fetches the new neighbours
    }
  },
  onStatus(connected) {
    if (!connected) return;
    // A restarted server does not know what is on screen, and a failed download can now succeed.
    setTimeout(() => {
      if (isComplete()) report();
      else if (wanted) { retries = 0; show(); }
    }, 0);
  },
});

addEventListener('resize', () => {
  for (const img of document.querySelectorAll('img')) if (img.dims) fit(img, ...img.dims);
});
addEventListener('click', goFullScreen);
addEventListener('contextmenu', (event) => event.preventDefault());
