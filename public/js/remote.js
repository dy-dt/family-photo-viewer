// The relatives' remote. The grid changes page only when someone presses or swipes.
import { connect } from './socket.js';
import { goFullScreen, photoUrl, setImage } from './shared.js';

const MAX_PER_PAGE = 6;
const SWIPE_PX = 45; // less than this is a tap, even with a shaky hand
const DOUBLE_PRESS_MS = 400; // many people double-click everything
const OFFLINE_MESSAGE_MS = 3000;
const TV_MESSAGE_MS = 6000; // long enough for the TV to reconnect by itself
const ANSWER_MS = 2500;

const $ = (selector) => document.querySelector(selector);
const controls = $('#controls');
const grid = $('#grid');
const message = $('#message');
const slideshowButton = $('#slideshow');

let photos = null;
let state = null;
let page = 0;
let perPage = MAX_PER_PAGE; // chosen by the host
let guess = null; // { id, follow }: shown straight away while waiting for the server
let guessTimer = 0;
let offline = false;
let tvMissing = false;
let offlineTimer = 0;
let tvTimer = 0;

const tiles = Array.from({ length: MAX_PER_PAGE }, () => {
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'tile';
  tile.dataset.action = 'show';
  const img = document.createElement('img');
  img.draggable = false;
  const label = document.createElement('span');
  label.textContent = 'ON TV';
  tile.append(img, label);
  grid.append(tile);
  return tile;
});

const indexOf = (id) => photos.findIndex((p) => p.id === id);
const lastPage = () => Math.max(0, Math.ceil(photos.length / perPage) - 1);
const currentId = () => guess?.id ?? state?.current?.id ?? null;

function goToPhoto(id) {
  const index = indexOf(id);
  if (index >= 0) page = Math.floor(index / perPage);
}

// ---- Drawing ----

function problem() {
  if (offline) return 'Reconnecting, please wait…';
  if (state?.remoteLocked) return 'The host is choosing photos right now.';
  if (tvMissing) return 'The TV is not connected. Please ask for help.';
  if (photos?.length === 0) return 'There are no photos to show right now.';
  return null;
}

function draw() {
  const text = problem();
  message.hidden = text === null;
  message.textContent = text ?? '';
  controls.classList.toggle('off', text !== null);
  if (!photos || !state) return;

  const now = currentId();
  const first = page * perPage;
  grid.dataset.count = perPage;
  tiles.forEach((tile, i) => {
    tile.hidden = i >= perPage;
    const photo = i < perPage ? photos[first + i] : undefined;
    const on = photo !== undefined && photo.id === now;
    tile.style.visibility = photo ? '' : 'hidden';
    tile.dataset.id = photo?.id ?? '';
    tile.classList.toggle('on', on);
    tile.setAttribute('aria-label', `Photo ${first + i + 1}${on ? ', on the TV' : ''}`);
    setImage(tile.firstChild, photo ? photoUrl(photo, 'small') : '');
  });
  $('[data-action=earlier]').classList.toggle('end', page === 0);
  $('[data-action=more]').classList.toggle('end', page === lastPage());

  const shown = photos[indexOf(now)];
  setImage($('#current img'), shown ? photoUrl(shown, 'small') : '');
  const running = state.mode === 'slideshow';
  slideshowButton.textContent = running ? 'STOP SLIDESHOW' : 'PLAY SLIDESHOW';
  slideshowButton.classList.toggle('on', running);
  preload();
}

const preloaded = new Map();
/** Have the pages either side ready, so changing page is instant. */
function preload() {
  const wanted = new Set([...photos.slice((page + 1) * perPage, (page + 2) * perPage),
    ...photos.slice(Math.max(0, page - 1) * perPage, page * perPage)].map((p) => photoUrl(p, 'small')));
  for (const url of preloaded.keys()) if (!wanted.has(url)) preloaded.delete(url);
  for (const url of wanted) {
    if (preloaded.has(url)) continue;
    const img = new Image();
    img.onerror = () => preloaded.delete(url);
    img.src = url;
    preloaded.set(url, img);
  }
}

// ---- Pressing ----

function dropGuess() {
  clearTimeout(guessTimer);
  const { follow } = guess ?? {};
  guess = null;
  if (follow && state?.current) goToPhoto(state.current.id);
}

function setGuess(id, follow) {
  clearTimeout(guessTimer);
  guess = { id, follow };
  if (follow) goToPhoto(id);
  guessTimer = setTimeout(() => { dropGuess(); draw(); }, ANSWER_MS);
}

/** Keep the photo on the TV in view if it was, or else the first photo of the page. */
function setPerPage(count) {
  if (count === perPage) return;
  const showing = photos?.slice(page * perPage, (page + 1) * perPage) ?? [];
  const keep = showing.find((p) => p.id === currentId()) ?? showing[0];
  perPage = count;
  if (keep) goToPhoto(keep.id);
}

function changePage(step) {
  page = Math.min(lastPage(), Math.max(0, page + step));
  draw();
}

function act(button) {
  if (problem() || !photos || !state) return;
  switch (button.dataset.action) {
    case 'earlier': return changePage(-1);
    case 'more': return changePage(1);
    case 'show':
      if (server.send({ type: 'show', id: button.dataset.id })) setGuess(button.dataset.id, false);
      break;
    case 'next':
    case 'prev': {
      const step = button.dataset.action === 'next' ? 1 : -1;
      const from = indexOf(currentId());
      if (from < 0 || !server.send({ type: button.dataset.action })) return;
      setGuess(photos[(from + step + photos.length) % photos.length].id, true);
      break;
    }
    case 'slideshow':
      server.send({ type: 'slideshow', on: state.mode !== 'slideshow' });
      break;
  }
  draw();
}

const presses = new Map(); // one entry per finger, as a thumb often rests on the edge
const lastPress = new WeakMap();

function press(button) {
  const now = performance.now();
  // The same button twice in quick succession is a double-click habit, not two requests.
  // Showing the same photo twice does no harm, so photos always respond.
  if (button.dataset.action !== 'show' && now - (lastPress.get(button) ?? -Infinity) < DOUBLE_PRESS_MS) return;
  lastPress.set(button, now);
  act(button);
}

function release(pointerId) {
  const held = presses.get(pointerId);
  presses.delete(pointerId);
  // Long enough to be seen even after a very quick tap.
  if (held?.button) setTimeout(() => held.button.classList.remove('pressed'), 150);
  return held;
}

addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const button = event.target.closest('button');
  presses.set(event.pointerId, {
    button, x: event.clientX, y: event.clientY, id: button?.dataset.id, inGrid: Boolean(event.target.closest('#left')),
  });
  if (button && !problem()) button.classList.add('pressed');
});
addEventListener('pointercancel', (event) => release(event.pointerId));
addEventListener('pointerup', (event) => {
  const held = release(event.pointerId);
  if (!held) return;
  goFullScreen();
  const [dx, dy] = [event.clientX - held.x, event.clientY - held.y];
  if (Math.hypot(dx, dy) < SWIPE_PX) {
    // If the picture under the finger changed meanwhile, it is not the one they meant.
    if (held.button && held.button.dataset.id === held.id) press(held.button);
  } else if (held.inGrid && Math.abs(dx) > Math.abs(dy) && !problem() && photos && state) {
    changePage(dx < 0 ? 1 : -1);
  }
});
// Keyboards and screen readers click without a pointer.
addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (event.detail === 0 && button) press(button);
});

// ---- Preventing accidents ----

for (const type of ['contextmenu', 'dragstart', 'selectstart', 'gesturestart', 'dblclick']) {
  document.addEventListener(type, (event) => event.preventDefault());
}
document.addEventListener('touchmove', (event) => event.preventDefault(), { passive: false });
document.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
history.pushState(null, '');
addEventListener('popstate', () => history.pushState(null, ''));

// ---- Server ----

function watchTv(connected) {
  clearTimeout(tvTimer);
  tvTimer = 0;
  if (connected) tvMissing = false;
  else if (!tvMissing) tvTimer = setTimeout(() => { tvMissing = true; draw(); }, TV_MESSAGE_MS);
}

const server = connect('remote', {
  onMessage(m) {
    if (m.type === 'reload') location.reload();
    if (m.type === 'photos') {
      // Stay where they were, even if photos before this page were hidden or added.
      const anchors = photos?.slice(page * perPage, (page + 1) * perPage).map((p) => p.id) ?? [];
      photos = m.photos;
      const anchor = anchors.find((id) => indexOf(id) >= 0);
      if (anchor) goToPhoto(anchor);
      page = Math.min(page, lastPage());
      if (guess && indexOf(guess.id) < 0) dropGuess();
      if (state) draw();
    }
    if (m.type === 'state') {
      const first = state === null;
      const tvWas = state?.connected.tv;
      state = m;
      setPerPage(m.photosPerPage);
      if (first && m.current) goToPhoto(m.current.id);
      if (guess && m.current?.id === guess.id) {
        clearTimeout(guessTimer);
        guess = null;
      }
      if (m.connected.tv !== tvWas) watchTv(m.connected.tv);
      draw();
    }
    if (m.type === 'rejected') {
      dropGuess();
      draw();
    }
  },
  onStatus(connected) {
    clearTimeout(offlineTimer);
    if (connected) {
      offline = false;
      draw();
    } else {
      dropGuess();
      clearTimeout(tvTimer);
      if (state) state.connected.tv = undefined; // unknown: wait for fresh news
      offlineTimer = setTimeout(() => { offline = true; draw(); }, OFFLINE_MESSAGE_MS);
    }
  },
});
// The page may open before the server answers at all.
offlineTimer = setTimeout(() => { offline = true; draw(); }, OFFLINE_MESSAGE_MS);
