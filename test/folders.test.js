import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { checkFolder, cleanPath, findDrives, readFolders, saveFolders } from '../server/folders.js';
import { connect, startApp, tempDir } from './helpers.js';

async function folderWith(t, ...names) {
  const dir = await fs.realpath(await tempDir(t));
  for (const name of names) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await sharp({ create: { width: 40, height: 30, channels: 3, background: '#888' } }).jpeg().toFile(path.join(dir, name));
  }
  return dir;
}

test('remembers the list, and falls back to the default folder', async (t) => {
  const data = await tempDir(t);
  assert.deepEqual(readFolders(data, '/photos'), ['/photos']);
  saveFolders(data, ['/photos', '/run/media/user/STICK']);
  assert.deepEqual(readFolders(data, '/photos'), ['/photos', '/run/media/user/STICK']);
  await fs.writeFile(path.join(data, 'folders.json'), '{"folders":[7,"relative"]}');
  assert.deepEqual(readFolders(data, '/photos'), ['/photos']);
});

test('refuses folders that are missing, repeated, overlapping or too broad', async (t) => {
  const home = await folderWith(t, 'stick/a.jpg', 'stick/sub/b.jpg', 'other/c.jpg');
  const data = path.join(home, 'app', 'data');
  await fs.mkdir(data, { recursive: true });
  const stick = path.join(home, 'stick');
  const problem = (folder, current = [stick]) => checkFolder(folder, current, data).problem;
  assert.match(problem(path.join(home, 'nope')), /does not exist/);
  assert.match(problem(path.join(stick, 'a.jpg')), /is a file/);
  assert.match(problem(stick), /already on the list/);
  assert.match(problem(path.join(stick, 'sub')), /Already included/);
  assert.match(problem(stick, [path.join(stick, 'sub')]), /Remove that one first/);
  for (const broad of ['/', home, path.join(home, 'app')]) assert.match(problem(broad), /too broad/);
  assert.match(problem(data), /too broad|belongs/);
  assert.equal(checkFolder(path.join(home, 'other'), [stick], data).folder, path.join(home, 'other'));
});

test('understands folders dragged into the terminal, and finds drives', async (t) => {
  assert.equal(cleanPath(" '/run/media/user/MY STICK' "), '/run/media/user/MY STICK');
  assert.equal(cleanPath('/run/media/user/MY\\ STICK'), '/run/media/user/MY STICK');
  assert.equal(cleanPath('file:///run/media/user/MY%20STICK'), '/run/media/user/MY STICK');
  const media = await folderWith(t, 'STICK/a.jpg');
  assert.deepEqual(findDrives('x', [media, '/nope']), [path.join(media, 'STICK')]);
});

test('adds, survives unplugging, and removes a folder while running', async (t) => {
  const main = await folderWith(t, 'same.jpg');
  const stick = await folderWith(t, 'same.jpg', 'extra.jpg');
  const app = await startApp(t, main);
  const remote = await connect(t, app, 'remote');
  const admin = await connect(t, app, 'admin', { cookie: await app.cookie() });
  await remote.until((c) => c.state);
  const before = remote.state.current.id;

  await app.setFolders([main, stick]);
  await remote.until((c) => c.photos.length === 3);
  assert.equal(new Set(remote.photos.map((p) => p.id)).size, 3, 'the same name in two folders is two photos');
  await remote.settle();
  assert.equal(remote.state.current.id, before, 'adding a folder does not change the TV');
  assert.ok(admin.photos.some((p) => p.name === path.join(path.basename(stick), 'extra.jpg')));

  await fs.rename(stick, `${stick}-away`); // unplugged
  admin.send({ type: 'rescan' });
  await admin.until((c) => /^Finished/.test(c.status?.scan) && c.status.skipped.length === 1);
  assert.match(admin.status.skipped[0].reason, /plug it in/);
  assert.equal(app.library.photos.length, 3);
  await fs.rename(`${stick}-away`, stick);

  const onStick = app.library.photos.find((p) => p.folder === stick);
  remote.send({ type: 'show', id: onStick.id });
  await remote.until((c) => c.state.current.id === onStick.id);
  await app.setFolders([main]);
  await remote.until((c) => c.photos.length === 1 && c.state.current.id === before);
  assert.equal((await fetch(`${app.url}/photo/${onStick.id}/original`)).status, 404);
});

test('nobody can change the folders over the network, not even the admin', async (t) => {
  const main = await folderWith(t, 'a.jpg');
  const stick = await folderWith(t, 'b.jpg');
  const app = await startApp(t, main);
  const cookie = await app.cookie();
  const admin = await connect(t, app, 'admin', { cookie });
  for (const type of ['folders', 'setFolders', 'folder', 'add', 'photos']) {
    admin.send({ type, folders: [stick], folder: stick, path: stick });
  }
  admin.send({ type: 'rescan', folders: [stick], folder: stick });
  await admin.until((c) => /^Finished/.test(c.status?.scan));
  assert.deepEqual(app.library.folders, [main]);
  assert.equal(app.library.photos.length, 1);
  await assert.rejects(fs.access(path.join(app.dataDir, 'folders.json')));
  for (const method of ['POST', 'PUT']) {
    const res = await fetch(`${app.url}/api/folders`, { method, body: '[]', headers: { cookie, Origin: app.url } });
    assert.equal(res.status, 405);
  }
});
