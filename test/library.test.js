import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { Library } from '../server/library.js';
import { makeTestPhotos } from '../scripts/make-test-photos.js';
import { tempDir } from './helpers.js';

const plain = (width = 40, height = 30) => sharp({ create: { width, height, channels: 3, background: '#888' } });

async function open(t, folder, options = {}) {
  const library = new Library({ folders: [folder], cacheDir: path.join(await tempDir(t), 'cache'), ...options });
  await library.scan();
  return library;
}

test('sorts by capture date, then file date, then name', async (t) => {
  const dir = await tempDir(t);
  const add = async (name, taken, modified) => {
    const image = taken ? plain().withExif({ IFD2: { DateTimeOriginal: taken } }) : plain();
    await image.jpeg().toFile(path.join(dir, name));
    const date = new Date(modified);
    await fs.utimes(path.join(dir, name), date, date);
  };
  await add('z.jpg', '2026:01:01 12:00:00', '2026-09-09T12:00:00');
  await add('a.jpg', '2026:03:01 12:00:00', '2020-01-01T12:00:00');
  await add('no-exif.jpg', null, '2026-02-01T12:00:00');
  await add('img10.jpg', '2026:05:01 12:00:00', '2026-01-01');
  await add('img9.jpg', '2026:05:01 12:00:00', '2026-01-02');
  const library = await open(t, dir);
  assert.deepEqual(library.photos.map((p) => p.relative), ['z.jpg', 'no-exif.jpg', 'a.jpg', 'img9.jpg', 'img10.jpg']);
});

test('reads test photos upright, reports bad files and leaves the folder alone', async (t) => {
  const dir = await tempDir(t);
  await makeTestPhotos(dir, { large: false });
  await fs.writeFile(path.join(dir, '.hidden.jpg'), 'x');
  await fs.symlink('/etc/hostname', path.join(dir, 'link.jpg'));
  await fs.symlink(await tempDir(t), path.join(dir, 'link-folder'));
  await fs.mkdir(path.join(dir, 'album.jpg'));
  const listing = async () => {
    const names = (await fs.readdir(dir, { recursive: true })).sort();
    return Promise.all(names.map(async (n) => {
      const s = await fs.lstat(path.join(dir, n));
      return [n, s.mtimeMs, s.size];
    }));
  };
  const before = await listing();
  const library = await open(t, dir);
  assert.equal(library.photos.length, 27);
  assert.deepEqual(library.skipped.map((s) => s.name), ['broken.jpg', 'from-iphone.heic', 'link-folder', 'link.jpg']);
  await library.makeAllSmall();

  for (const photo of library.photos) {
    const small = await library.small(photo);
    const { data, info } = await sharp(small).raw().toBuffer({ resolveWithObject: true });
    assert.equal(Math.max(info.width, info.height), 1024, photo.relative);
    assert.ok(Math.abs(info.width / info.height - photo.width / photo.height) < 0.01, photo.relative);
    const pixel = (y) => [...data.subarray((y * info.width + 200) * info.channels).subarray(0, 3)];
    const [top, bottom] = [pixel(10), pixel(info.height - 10)];
    assert.ok(top[0] > 200 && top[2] < 60, `${photo.relative} top is red: ${top}`);
    assert.ok(bottom[2] > 200 && bottom[0] < 60, `${photo.relative} bottom is blue: ${bottom}`);
    const meta = await sharp(small).metadata();
    assert.ok(!meta.exif && !meta.orientation, 'metadata is stripped');
  }
  assert.deepEqual(await listing(), before);
});

test('an empty or missing folder gives an empty list', async (t) => {
  const dir = await tempDir(t);
  assert.deepEqual((await open(t, dir)).photos, []);
  const missing = await open(t, path.join(dir, 'nope'));
  assert.deepEqual([missing.photos.length, missing.skipped.length], [0, 1]);
});

test('a photo with a good header but damaged contents is dropped and stays dropped', async (t) => {
  const dir = await tempDir(t);
  const jpeg = await plain(400, 400).jpeg().toBuffer();
  await fs.writeFile(path.join(dir, 'bad.jpg'), jpeg.subarray(0, jpeg.length - 200)); // copy cut short
  await plain().jpeg().toFile(path.join(dir, 'good.jpg'));
  const dropped = [];
  const library = await open(t, dir, { onBadPhoto: (p) => dropped.push(p.relative) });
  await library.makeAllSmall();
  await library.scan();
  assert.deepEqual(library.photos.map((p) => p.relative), ['good.jpg']);
  assert.deepEqual(library.skipped.map((s) => s.name), ['bad.jpg']);
  assert.deepEqual(dropped, ['bad.jpg']);
});

test('simultaneous requests share one small copy; a changed file gets a new version', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'a.jpg');
  await plain().jpeg().toFile(file);
  const library = await open(t, dir);
  const [photo] = library.photos;
  const [a, b] = await Promise.all([library.small(photo), library.small(photo)]);
  assert.equal(a, b, 'same buffer means the work was done once');
  await plain(80, 20).jpeg().toFile(file);
  await library.scan();
  assert.equal(library.photos[0].id, photo.id);
  assert.notEqual(library.photos[0].version, photo.version);
});
