import test from 'node:test';
import assert from 'node:assert/strict';
import { State } from '../server/state.js';
import { FakeClock } from './helpers.js';

const HOUR = 3_600_000;
const photos = ['a', 'b', 'c', 'd'].map((id) => ({ id }));

function make(options = {}) {
  const clock = new FakeClock();
  const saves = [];
  const state = new State({ photos, clock, save: (s) => saves.push(s), ...options });
  return { state, clock, saves };
}

test('starts in manual, unlocked, on the first photo, and never moves by itself', () => {
  const { state, clock } = make();
  assert.deepEqual([state.mode, state.remoteLocked, state.currentId], ['manual', false, 'a']);
  assert.equal(clock.pending, 0);
  clock.advance(24 * HOUR);
  assert.deepEqual([state.mode, state.currentId], ['manual', 'a']);
});

test('restores the saved photo, speed and hidden photos, but never a slideshow', () => {
  const { state, clock } = make({
    saved: { currentId: 'c', intervalSeconds: 20, hiddenIds: ['b'], mode: 'slideshow', remoteLocked: true },
  });
  assert.deepEqual([state.currentId, state.intervalSeconds, state.mode, state.remoteLocked], ['c', 20, 'manual', false]);
  assert.equal(state.isVisible('b'), false);
  clock.advance(HOUR);
  assert.equal(state.currentId, 'c');
});

test('damaged saved state falls back to defaults', () => {
  for (const saved of [null, {}, { currentId: 7, intervalSeconds: 'x', hiddenIds: 'y' }, { currentId: 'gone', intervalSeconds: 9999 }]) {
    const { state } = make({ saved });
    assert.deepEqual([state.currentId, state.intervalSeconds, state.hiddenIds.size], ['a', 10, 0]);
  }
});

test('TV reports and reconnections never start the slideshow or change the photo', () => {
  const { state, clock } = make();
  state.displayed('a');
  state.tvGone();
  state.displayed('a');
  clock.advance(HOUR);
  assert.deepEqual([state.mode, state.currentId, clock.pending], ['manual', 'a', 0]);
});

test('locking and unlocking change neither photo nor mode', () => {
  const { state, clock } = make();
  state.setLocked(true);
  state.setLocked(false);
  clock.advance(HOUR);
  assert.deepEqual([state.mode, state.currentId], ['manual', 'a']);
  state.displayed('a');
  state.setSlideshow(true);
  clock.advance(6000);
  state.setLocked(true);
  state.setLocked(false);
  assert.equal(state.mode, 'slideshow');
  clock.advance(4000);
  assert.equal(state.currentId, 'b', 'locking does not restart the countdown');
});

test('slideshow runs until stopped, and stopping keeps the photo', () => {
  const { state, clock } = make();
  state.displayed('a');
  state.setSlideshow(true);
  assert.equal(state.currentId, 'a');
  for (const next of ['b', 'c', 'd', 'a', 'b']) {
    clock.advance(10_000);
    assert.equal(state.currentId, next);
    state.displayed(next);
  }
  state.setSlideshow(false);
  clock.advance(HOUR);
  assert.deepEqual([state.mode, state.currentId], ['manual', 'b']);
});

test('tapping a photo, Next and Back all stop the slideshow', () => {
  for (const [act, expected] of [[(s) => s.show('c'), 'c'], [(s) => s.step(1), 'b'], [(s) => s.step(-1), 'd'], [(s) => s.show('a'), 'a']]) {
    const { state, clock } = make();
    state.setSlideshow(true);
    act(state);
    clock.advance(HOUR);
    assert.deepEqual([state.mode, state.currentId], ['manual', expected]);
  }
});

test('interval counts from the TV report, or from 5 seconds without one', () => {
  const { state, clock } = make();
  state.setSlideshow(true);
  clock.advance(14_999);
  assert.equal(state.currentId, 'a');
  clock.advance(1);
  assert.equal(state.currentId, 'b');
  clock.advance(4000);
  state.displayed('a'); // late report about an earlier photo
  state.displayed('b');
  clock.advance(5000);
  state.displayed('b'); // a repeated report must not extend it
  clock.advance(4999);
  assert.equal(state.currentId, 'b');
  clock.advance(1);
  assert.equal(state.currentId, 'c');
});

test('order wraps at both ends and skips hidden photos', () => {
  const { state } = make();
  state.setHidden('d', true);
  state.step(-1);
  assert.equal(state.currentId, 'c');
  state.step(1);
  assert.equal(state.currentId, 'a');
});

test('hiding the current photo moves on; hiding all gives nothing', () => {
  const { state, clock } = make();
  state.show('c');
  state.setHidden('c', true);
  assert.equal(state.currentId, 'd');
  state.setHidden('d', true);
  assert.equal(state.currentId, 'a');
  state.setHidden('a', true);
  state.setHidden('b', true);
  assert.equal(state.currentId, null);
  assert.equal(state.step(1), false);
  state.setSlideshow(true);
  clock.advance(HOUR);
  assert.equal(state.currentId, null);
  state.setHidden('b', false);
  assert.equal(state.currentId, 'b');
});

test('hidden and unknown photos cannot be shown', () => {
  const { state } = make();
  state.setHidden('b', true);
  assert.equal(state.show('b'), false);
  assert.equal(state.show('zzz'), false);
  assert.equal(state.currentId, 'a');
});

test('a rescan keeps the current photo, or moves to the next if it has gone', () => {
  const { state } = make();
  state.show('b');
  state.setPhotos([{ id: 'new' }, ...photos]);
  assert.equal(state.currentId, 'b');
  state.setPhotos(photos.filter((p) => p.id !== 'b'));
  assert.equal(state.currentId, 'c');
});

test('speed is limited to 5 to 60 whole seconds', () => {
  const { state } = make();
  for (const bad of [4, 61, 7.5, NaN, '10', null]) assert.equal(state.setInterval(bad), false);
  assert.equal(state.setInterval(5), true);
  assert.equal(state.intervalSeconds, 5);
});

test('saves only when something worth keeping changes', () => {
  const { state, saves } = make();
  state.setLocked(true);
  state.setSlideshow(true);
  assert.equal(saves.length, 0);
  state.show('b');
  assert.deepEqual(saves.at(-1), { currentId: 'b', intervalSeconds: 10, photosPerPage: 6, hiddenIds: [] });
});

test('photos per page is limited, saved, and leaves the TV and slideshow alone', () => {
  const { state, clock, saves } = make({ saved: { photosPerPage: 5 } });
  assert.equal(state.photosPerPage, 6);
  for (const bad of [0, 3, 7, '4', null]) assert.equal(state.setPhotosPerPage(bad), false);
  state.displayed('a');
  state.setSlideshow(true);
  clock.advance(6000);
  assert.equal(state.setPhotosPerPage(2), true);
  assert.equal(saves.at(-1).photosPerPage, 2);
  assert.deepEqual([state.currentId, state.mode], ['a', 'slideshow']);
  clock.advance(4000);
  assert.equal(state.currentId, 'b', 'the countdown was not restarted');
  assert.equal(make({ saved: saves.at(-1) }).state.photosPerPage, 2);
});
