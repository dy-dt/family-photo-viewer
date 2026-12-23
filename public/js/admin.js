// The host's panel. The PIN is checked by the server; this page only shows what it is told.
import { connect } from './socket.js';
import { photoUrl, setImage } from './shared.js';

const NOT_SIGNED_IN = 4401;
const PAGE_SIZES = [1, 2, 4, 6];
const $ = (id) => document.getElementById(id);

let state = null;
let photos = [];
let offlineTimer = 0;
const cards = new Map(); // photo id -> card

const server = connect('admin', {
  onMessage(m) {
    $('login').hidden = true;
    $('panel').hidden = false;
    if (m.type === 'photos') { photos = m.photos; drawPhotos(); }
    if (m.type === 'state') { state = m; drawState(); }
    if (m.type === 'status') drawStatus(m);
  },
  onStatus(connected) {
    clearTimeout(offlineTimer);
    if (connected) $('offline').hidden = true;
    else offlineTimer = setTimeout(() => { $('offline').hidden = !$('login').hidden; }, 1500);
  },
  onClosed(code) {
    if (code !== NOT_SIGNED_IN) return true;
    $('panel').hidden = true;
    $('offline').hidden = true;
    $('login').hidden = false;
    $('pin').focus();
    return false; // wait for the PIN instead of retrying
  },
});

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = $('login-error');
  error.textContent = '';
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: $('pin').value.trim() }),
    });
    $('pin').value = '';
    if (response.ok) server.reconnect();
    else error.textContent = await response.text();
  } catch {
    error.textContent = 'The laptop did not answer. Check the Wi-Fi and try again.';
  }
});

// ---- Buttons ----

const press = (id, message) => $(id).addEventListener('click', () => server.send(message()));
press('lock', () => ({ type: 'lock', on: !state.remoteLocked }));
press('prev', () => ({ type: 'prev' }));
press('next', () => ({ type: 'next' }));
press('slideshow', () => ({ type: 'slideshow', on: state.mode !== 'slideshow' }));
press('hide', () => ({ type: 'hide', id: state.current?.id, on: true }));
press('rescan', () => ({ type: 'rescan' }));
press('reload-tv', () => ({ type: 'reload', role: 'tv' }));
press('reload-tablet', () => ({ type: 'reload', role: 'remote' }));
$('speed').addEventListener('input', () => drawSpeed(Number($('speed').value)));
$('speed').addEventListener('change', () => server.send({ type: 'interval', seconds: Number($('speed').value) }));

const chosenPerPage = () => PAGE_SIZES[Number($('per-page').value)];
$('per-page').addEventListener('input', () => drawPerPage(chosenPerPage()));
$('per-page').addEventListener('change', () => server.send({ type: 'perPage', count: chosenPerPage() }));

// ---- Drawing ----

function drawSpeed(seconds) {
  $('speed-text').textContent = `Each photo stays for ${seconds} seconds`;
}

function drawPerPage(count) {
  const text = count === 1 ? '1 photo, as large as possible' : `${count} photos${count === 6 ? '' : ', larger'}`;
  $('per-page-text').textContent = text;
  $('per-page').setAttribute('aria-valuetext', text);
}

function setStatus(id, good, text) {
  $(id).className = good ? 'good' : 'bad';
  $(id).textContent = text;
}

function drawState() {
  const { current, remoteLocked, connected } = state;
  $('lock').textContent = remoteLocked ? 'Give back control' : 'Take control';
  $('lock').classList.toggle('on', remoteLocked);
  $('lock-note').textContent = remoteLocked
    ? 'You have control. The tablet is paused.'
    : 'The tablet is in control. You can still use the buttons below.';
  setImage($('current').firstChild, current ? photoUrl(current, 'small') : '');
  drawName();
  $('hide').disabled = !current;
  $('slideshow').textContent = state.mode === 'slideshow' ? 'Stop slideshow' : 'Start slideshow';
  if (document.activeElement !== $('speed') || Number($('speed').value) === state.intervalSeconds) {
    $('speed').value = state.intervalSeconds;
    drawSpeed(state.intervalSeconds);
  }
  if (document.activeElement !== $('per-page') || chosenPerPage() === state.photosPerPage) {
    $('per-page').value = PAGE_SIZES.indexOf(state.photosPerPage);
    drawPerPage(state.photosPerPage);
  }
  setStatus('tv-status', connected.tv, connected.tv ? 'TV connected' : 'TV not connected');
  setStatus('tablet-status', connected.remote, connected.remote ? 'Tablet connected' : 'Tablet not connected');
  for (const [id, card] of cards) card.root.classList.toggle('on', id === current?.id);
}

function drawName() {
  const photo = photos.find((p) => p.id === state?.current?.id);
  $('current-name').textContent = photo?.name ?? 'All photos are hidden, so the TV is black.';
}

function drawStatus({ count, skipped, scan }) {
  $('count').dataset.count = count;
  drawCount();
  $('scan').textContent = scan;
  $('skipped').hidden = skipped.length === 0;
  $('skipped').querySelector('summary').textContent = `${skipped.length} skipped file${skipped.length === 1 ? '' : 's'}`;
  $('skipped').querySelector('ul').replaceChildren(...skipped.map(({ name, reason }) => {
    const item = document.createElement('li');
    item.textContent = `${name}: ${reason}`;
    return item;
  }));
}

function drawCount() {
  const hidden = photos.filter((p) => p.hidden).length;
  $('count').textContent = `${$('count').dataset.count ?? photos.length} photos${hidden ? `, ${hidden} hidden` : ''}`;
}

function makeCard(id) {
  const make = (tag, className, ...children) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...children);
    return element;
  };
  const img = make('img');
  img.alt = '';
  img.loading = 'lazy';
  const name = make('p');
  const show = make('button', '', 'Show');
  const hide = make('button');
  show.type = hide.type = 'button';
  const root = make('div', 'photo', make('div', 'thumb', img), name, make('div', 'row', show, hide));
  const card = { root, img, name, show, hide, hidden: false };
  show.addEventListener('click', () => server.send({ type: 'show', id }));
  hide.addEventListener('click', () => server.send({ type: 'hide', id, on: !card.hidden }));
  return card;
}

function drawPhotos() {
  const wanted = new Set(photos.map((p) => p.id));
  for (const [id, card] of cards) {
    if (!wanted.has(id)) {
      card.root.remove();
      cards.delete(id);
    }
  }
  photos.forEach((photo, index) => {
    let card = cards.get(photo.id);
    if (!card) {
      card = makeCard(photo.id);
      cards.set(photo.id, card);
    }
    card.hidden = photo.hidden;
    card.name.textContent = photo.name;
    card.show.disabled = photo.hidden;
    card.hide.textContent = photo.hidden ? 'Unhide' : 'Hide';
    card.root.classList.toggle('hidden', photo.hidden);
    setImage(card.img, photoUrl(photo, 'small'));
    // Only move cards that are out of place, so the list does not jump while scrolling.
    const place = $('all').children[index];
    if (place !== card.root) $('all').insertBefore(card.root, place ?? null);
  });
  drawCount();
  drawName();
}
