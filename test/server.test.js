import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { makeTestPhotos } from '../scripts/make-test-photos.js';
import { connect, FakeClock, startApp, tempDir } from './helpers.js';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let photosDir;
test.before(async (t) => {
  photosDir = await fs.mkdtemp('/tmp/photo-viewer-server-');
  await makeTestPhotos(photosDir, { large: false });
});
test.after(() => fs.rm(photosDir, { recursive: true, force: true }));

/** Sends the path exactly as written; fetch would tidy up "..". */
function raw(app, target, headers = '') {
  return new Promise((resolve, reject) => {
    const socket = net.connect(app.port, '127.0.0.1');
    let text = '';
    socket.on('data', (d) => { text += d.toString('latin1'); });
    socket.on('end', () => resolve(Number(text.split(' ')[1])));
    socket.on('error', reject);
    socket.write(`GET ${target} HTTP/1.1\r\nHost: ${app.host}\r\nConnection: close\r\n${headers}\r\n`);
  });
}

test('originals are byte-identical and small copies are served', async (t) => {
  const app = await startApp(t, photosDir);
  for (const photo of app.library.photos) {
    const original = await fetch(`${app.url}/photo/${photo.id}/original?v=${photo.version}`);
    assert.match(original.headers.get('cache-control'), /immutable/);
    assert.equal(sha(Buffer.from(await original.arrayBuffer())), sha(await fs.readFile(photo.file)));
    const small = await fetch(`${app.url}/photo/${photo.id}/small?v=${photo.version}`);
    assert.equal(small.headers.get('content-type'), 'image/jpeg');
    assert.ok((await small.arrayBuffer()).byteLength > 1000);
  }
  const stale = await fetch(`${app.url}/photo/${app.library.photos[0].id}/original?v=old`);
  assert.equal(stale.headers.get('cache-control'), 'no-store');
});

test('security headers, and only known addresses and methods', async (t) => {
  const app = await startApp(t, photosDir);
  for (const page of ['/', '/tv', '/admin']) {
    const res = await fetch(app.url + page);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.equal((await fetch(app.url, { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(`${app.url}/api/login`)).status, 405);
});

test('path traversal is rejected', async (t) => {
  const app = await startApp(t, photosDir);
  const { id } = app.library.photos[0];
  for (const target of [
    '/../package.json', '/js/../../package.json', '/js/..%2f..%2fpackage.json', '/js/%2e%2e/%2e%2e/package.json',
    '/css/', '/js', '//etc/passwd', '/etc/passwd', '/data/config.json', '/remote.html/../../server/app.js',
    '/photo/../../etc/passwd/original', `/photo/${id}/../../config.json`, '/photo/broken.jpg/original',
    `/photo/${id}/original/..`, '/photo/%2e%2e%2f/small', '/js/..\\..\\package.json', '/js/socket.js%00',
  ]) assert.equal(await raw(app, target), 404, target);
});

test('wrong Host, Origin or network is refused for HTTP and WebSockets', async (t) => {
  const app = await startApp(t, photosDir);
  const status = async (options) => connect(t, app, 'tv', options).then(() => 101, (e) => e.status);
  assert.equal(await status({}), 101);
  assert.equal(await status({ origin: 'http://evil.com' }), 403);
  assert.equal(await status({ origin: null }), 403);
  assert.equal(await status({ headers: { Host: 'evil.com' }, origin: 'http://evil.com' }), 403);
  assert.equal((await app.login(app.pin, { Origin: 'http://evil.com' })).status, 403);
  await assert.rejects(connect(t, app, 'boss'), { status: 400 });

  const outside = await startApp(t, photosDir, { clientAllowed: () => false });
  assert.equal((await fetch(outside.url, { headers: { 'X-Forwarded-For': '127.0.0.1' } })).status, 403);
  await assert.rejects(connect(t, outside, 'tv'), { status: 403 });
});

test('PIN is private, needed for admin, and locks out after five mistakes', async (t) => {
  const app = await startApp(t, photosDir);
  assert.match(app.pin, /^\d{6}$/);
  assert.equal((await fs.stat(path.join(app.dataDir, 'config.json'))).mode & 0o777, 0o600);

  for (const cookie of [undefined, 'photo_admin=wrong']) {
    const stranger = await connect(t, app, 'admin', { cookie });
    stranger.send({ type: 'lock', on: true });
    await stranger.until((c) => c.closeCode === 4401);
    assert.equal(stranger.messages.length, 0);
  }
  assert.equal(app.state.remoteLocked, false);

  const good = await app.login();
  assert.equal(good.status, 204);
  assert.match(good.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const wrong = app.pin === '000000' ? '111111' : '000000';
  const statuses = [];
  for (let i = 0; i < 6; i += 1) statuses.push((await app.login(wrong)).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 429, 429]);
  assert.equal((await app.login()).status, 429);
});

test('only admins can send admin commands, and bad messages are harmless', async (t) => {
  const app = await startApp(t, photosDir);
  const remote = await connect(t, app, 'remote');
  const tv = await connect(t, app, 'tv');
  await remote.until((c) => c.state?.connected.tv);
  const [first, second] = app.library.photos;
  for (const client of [remote, tv]) {
    for (const m of [
      { type: 'lock', on: true }, { type: 'hide', id: second.id, on: true }, { type: 'interval', seconds: 20 }, { type: 'perPage', count: 1 },
      { type: 'rescan' }, { type: 'reload', role: 'tv' }, { type: 'constructor' }, { type: '__proto__' },
      { type: 'show', id: '../../etc/passwd' }, { type: 'show', id: { a: 1 } }, { type: 'slideshow', on: 'yes' },
      '{', 'null', '[]', '7', '""', '',
    ]) client.send(m);
  }
  tv.send({ type: 'next' });
  await remote.settle();
  await tv.settle();
  assert.deepEqual([app.state.photosPerPage, app.state.remoteLocked, app.state.hiddenIds.size, app.state.intervalSeconds, app.state.mode, app.state.currentId],
    [6, false, 0, 10, 'manual', first.id]);
  assert.equal(tv.messages.some((m) => m.type === 'reload'), false);

  remote.send('x'.repeat(5000));
  await remote.until((c) => c.closeCode === 1009);
  const again = await connect(t, app, 'remote');
  again.send({ type: 'next' });
  await again.until((c) => c.state?.current.id === second.id);
});

test('remote commands are rejected on the server while the host has control', async (t) => {
  const app = await startApp(t, photosDir);
  const admin = await connect(t, app, 'admin', { cookie: await app.cookie() });
  const remote = await connect(t, app, 'remote');
  const [first, second, third] = app.library.photos;
  admin.send({ type: 'lock', on: true });
  await remote.until((c) => c.state?.remoteLocked);
  for (const m of [{ type: 'show', id: third.id }, { type: 'next' }, { type: 'prev' }, { type: 'slideshow', on: true }]) remote.send(m);
  await remote.settle();
  assert.deepEqual([app.state.currentId, app.state.mode], [first.id, 'manual']);
  assert.equal(remote.messages.filter((m) => m.type === 'rejected').length, 4);
  admin.send({ type: 'show', id: second.id });
  await remote.until((c) => c.state.current.id === second.id);
  admin.send({ type: 'lock', on: false });
  await remote.until((c) => !c.state.remoteLocked);
  assert.deepEqual([app.state.currentId, app.state.mode], [second.id, 'manual']);
  remote.send({ type: 'show', id: third.id });
  await remote.until((c) => c.state.current.id === third.id);
});

test('hidden photos are unavailable to everyone but the admin', async (t) => {
  const app = await startApp(t, photosDir);
  const cookie = await app.cookie();
  const admin = await connect(t, app, 'admin', { cookie });
  const remote = await connect(t, app, 'remote');
  const [first, second, third] = app.library.photos;
  admin.send({ type: 'hide', id: second.id, on: true });
  await remote.until((c) => c.photos?.length === app.library.photos.length - 1);
  await admin.until((c) => c.photos.find((p) => p.id === second.id).hidden);
  assert.equal(JSON.stringify([remote.photos, remote.state]).includes(second.id), false);
  assert.equal(remote.photos.some((p) => 'name' in p), false);
  assert.equal(remote.state.next.id, third.id);

  const get = async (size, headers) => fetch(`${app.url}/photo/${second.id}/${size}?v=${second.version}`, { headers });
  assert.equal((await get('small')).status, 404);
  assert.equal((await get('original')).status, 404);
  assert.equal((await get('original', { cookie })).status, 404);
  const allowed = await get('small', { cookie });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('cache-control'), 'no-store');

  remote.send({ type: 'show', id: second.id });
  await remote.settle();
  assert.equal(app.state.currentId, first.id);
  admin.send({ type: 'hide', id: second.id, on: false });
  await remote.until((c) => c.photos.length === app.library.photos.length);
});

test('rescan finds new photos, keeps the list if the folder empties, and reload reaches its page', async (t) => {
  const dir = await tempDir(t);
  await makeTestPhotos(dir, { large: false });
  const app = await startApp(t, dir);
  const admin = await connect(t, app, 'admin', { cookie: await app.cookie() });
  const tv = await connect(t, app, 'tv');
  const remote = await connect(t, app, 'remote');
  await fs.copyFile(path.join(dir, 'photo-01.jpg'), path.join(dir, 'extra.jpg'));
  admin.send({ type: 'rescan' });
  await remote.until((c) => c.photos?.length === 28);
  await admin.until((c) => /^Finished. 28/.test(c.status?.scan));
  assert.deepEqual(admin.status.skipped.map((s) => s.name), ['broken.jpg', 'from-iphone.heic']);

  await fs.rename(dir, `${dir}-away`);
  await fs.mkdir(dir);
  admin.send({ type: 'rescan' });
  await admin.until((c) => /old list was kept/.test(c.status.scan));
  assert.equal(app.library.photos.length, 28);
  await fs.rm(`${dir}-away`, { recursive: true });

  admin.send({ type: 'reload', role: 'tv' });
  await tv.until((c) => c.messages.some((m) => m.type === 'reload'));
  await remote.settle();
  assert.equal(remote.messages.some((m) => m.type === 'reload'), false);
});

test('a restart restores the photo but not the slideshow, and the host stays signed in', async (t) => {
  const dataDir = await tempDir(t);
  const app = await startApp(t, photosDir, { dataDir });
  const cookie = await app.cookie();
  const remote = await connect(t, app, 'remote');
  const third = app.library.photos[2];
  remote.send({ type: 'show', id: third.id });
  remote.send({ type: 'slideshow', on: true });
  await remote.until((c) => c.state?.mode === 'slideshow');
  await app.stop();

  const clock = new FakeClock();
  const again = await startApp(t, photosDir, { dataDir, clock });
  const tv = await connect(t, again, 'tv');
  const admin = await connect(t, again, 'admin', { cookie });
  tv.send({ type: 'displayed', id: third.id });
  await tv.settle();
  clock.advance(24 * 3_600_000);
  await admin.until((c) => c.state);
  assert.deepEqual([admin.state.mode, admin.state.current.id], ['manual', third.id]);
});
