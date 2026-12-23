// Finds photos and makes small copies. Never writes to the photo folder.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import exifr from 'exifr';

const EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const TYPES = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const SMALL_SIZE = 1024;
const SCAN_CONCURRENCY = 8;
const SMALL_CONCURRENCY = 3;

sharp.cache(false);
sharp.concurrency(2);

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

async function captureTime(exif) {
  if (!exif) return null;
  try {
    // sharp returns the block with its "Exif\0\0" prefix, which exifr does not expect.
    const block = exif.subarray(0, 4).toString('latin1') === 'Exif' ? exif.subarray(6) : exif;
    const tags = await exifr.parse(block, ['DateTimeOriginal', 'CreateDate']);
    for (const date of [tags?.DateTimeOriginal, tags?.CreateDate]) {
      if (date instanceof Date && !Number.isNaN(date.getTime())) return date.getTime();
    }
  } catch { /* damaged EXIF: fall back to the file's own date */ }
  return null;
}

function skipReason(name) {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.heic' || ext === '.heif') return 'HEIC photos are not supported. Convert it to JPEG.';
  if (['.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2'].includes(ext)) {
    return 'RAW photos are not supported. Export it as JPEG.';
  }
  return 'Not a JPEG, PNG or WebP photo.';
}

export function comparePhotos(a, b) {
  return a.time - b.time
    || path.basename(a.relative).localeCompare(path.basename(b.relative), 'en', { numeric: true })
    || (a.relative < b.relative ? -1 : 1);
}

export class Library {
  photos = [];
  skipped = [];
  #byId = new Map();
  #undecodable = new Map(); // cache key -> reason
  #making = new Map(); // cache key -> promise
  #queue = [];
  #running = 0;
  #scanning = null;
  #closed = false;

  /** The main folder's photos keep short IDs; others include their folder, so names can repeat. */
  constructor({ folders, mainFolder = folders[0], cacheDir, onBadPhoto = () => {} }) {
    this.folders = folders;
    this.mainFolder = mainFolder;
    this.cacheDir = cacheDir;
    this.onBadPhoto = onBadPhoto;
  }

  get(id) {
    return this.#byId.get(id);
  }

  /** Re-read the folders. One that is unavailable, such as an unplugged USB stick, keeps its photos. */
  scan() {
    this.#scanning ??= this.#scan().finally(() => { this.#scanning = null; });
    return this.#scanning;
  }

  /** Use a different list of folders. */
  async setFolders(folders) {
    await this.#scanning?.catch(() => {}); // it started with the old list
    this.folders = folders;
    await this.scan();
  }

  async #scan() {
    const files = [];
    const skipped = [];
    const photos = [];
    for (const folder of this.folders) {
      const found = [];
      try {
        await this.#walk(folder, '', found, skipped);
        files.push(...found);
      } catch {
        skipped.push({ name: folder, reason: 'This folder is not available. If it is on a USB stick, plug it in.' });
        photos.push(...this.photos.filter((p) => p.folder === folder));
      }
    }

    const worker = async () => {
      for (let file = files.pop(); file !== undefined; file = files.pop()) {
        try {
          photos.push(await this.#inspect(file));
        } catch (error) {
          skipped.push({ name: this.#label(file), reason: error.friendly ?? 'Damaged or unreadable.' });
        }
      }
    };
    await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));

    this.skipped = skipped.sort((a, b) => a.name.localeCompare(b.name));
    this.#setPhotos(photos.sort(comparePhotos));
  }

  #label({ folder, relative }) {
    return folder === this.mainFolder ? relative : path.join(path.basename(folder), relative);
  }

  async #walk(folder, inside, files, skipped) {
    const entries = await fs.readdir(path.join(folder, inside), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const relative = path.join(inside, entry.name);
      const name = this.#label({ folder, relative });
      if (entry.isDirectory()) {
        try {
          await this.#walk(folder, relative, files, skipped);
        } catch {
          skipped.push({ name, reason: 'This folder could not be read.' });
        }
      } else if (entry.isSymbolicLink()) {
        skipped.push({ name, reason: 'Shortcuts (symbolic links) are not followed.' });
      } else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push({ folder, relative });
      } else {
        skipped.push({ name, reason: skipReason(entry.name) });
      }
    }
  }

  async #inspect({ folder, relative }) {
    const file = path.join(folder, relative);
    const stat = await fs.stat(file);
    const id = sha(folder === this.mainFolder ? relative : `${folder}\0${relative}`).slice(0, 20);
    const key = `${id}-${Math.floor(stat.mtimeMs)}-${stat.size}`;

    const undecodable = this.#undecodable.get(key);
    if (undecodable) throw Object.assign(new Error(), { friendly: undecodable });
    const known = this.#byId.get(id);
    if (known?.key === key) return known;

    const meta = await sharp(file).metadata();
    const type = TYPES[meta.format];
    if (!type) throw Object.assign(new Error(), { friendly: skipReason('') });
    const sideways = (meta.orientation ?? 1) >= 5;
    return {
      id,
      key,
      version: sha(key).slice(0, 10),
      folder,
      name: this.#label({ folder, relative }),
      relative,
      file,
      type,
      time: (await captureTime(meta.exif)) ?? stat.mtimeMs,
      width: sideways ? meta.height : meta.width,
      height: sideways ? meta.width : meta.height,
    };
  }

  #setPhotos(photos) {
    this.photos = photos;
    this.#byId = new Map(photos.map((photo) => [photo.id, photo]));
  }

  /** Go back to an earlier list, when a rescan found nothing. */
  restore({ photos, skipped }) {
    this.skipped = skipped;
    this.#setPhotos(photos);
  }

  /** Make every missing small copy in the background. */
  async makeAllSmall() {
    await Promise.all(this.photos.map((photo) => this.small(photo, false).catch(() => {})));
  }

  /** The small copy as a buffer. Requested copies jump ahead of background ones. */
  async small(photo, urgent = true) {
    const cached = path.join(this.cacheDir, `${photo.key}.jpg`);
    try {
      if (urgent) return await fs.readFile(cached);
      await fs.access(cached);
      return null;
    } catch { /* not made yet */ }

    let job = this.#making.get(photo.key);
    if (!job) {
      job = { photo, cached, ...Promise.withResolvers() };
      this.#making.set(photo.key, job);
      if (urgent) this.#queue.unshift(job);
      else this.#queue.push(job);
      this.#pump();
    } else if (urgent) {
      const waiting = this.#queue.indexOf(job);
      if (waiting > 0) this.#queue.unshift(...this.#queue.splice(waiting, 1));
    }
    return job.promise;
  }

  #pump() {
    while (!this.#closed && this.#running < SMALL_CONCURRENCY && this.#queue.length) {
      const job = this.#queue.shift();
      this.#running += 1;
      this.#makeSmall(job).then(job.resolve, job.reject).finally(() => {
        this.#running -= 1;
        this.#making.delete(job.photo.key);
        this.#pump();
      });
    }
  }

  async #makeSmall({ photo, cached }) {
    // Read separately, so a disk problem is not mistaken for a damaged photo.
    const original = await fs.readFile(photo.file);
    let small;
    try {
      small = await sharp(original, { failOn: 'error' })
        .rotate()
        .resize(SMALL_SIZE, SMALL_SIZE, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#000' })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch (error) {
      this.#dropBad(photo);
      throw error;
    }
    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
      const temp = `${cached}.${process.pid}.tmp`;
      await fs.writeFile(temp, small);
      await fs.rename(temp, cached);
    } catch (error) {
      console.warn(`Could not save a small copy: ${error.message}`);
    }
    return small;
  }

  #dropBad(photo) {
    const reason = 'Damaged: the picture could not be read.';
    this.#undecodable.set(photo.key, reason);
    if (this.#byId.get(photo.id)?.key !== photo.key) return;
    this.skipped = [...this.skipped, { name: photo.name, reason }];
    this.#setPhotos(this.photos.filter((p) => p !== photo));
    this.onBadPhoto(photo);
  }

  /** Finish the copies being made now and drop the rest. */
  async close() {
    this.#closed = true;
    const waiting = new Set(this.#queue.splice(0));
    await Promise.allSettled([...this.#making.values()].filter((j) => !waiting.has(j)).map((j) => j.promise));
  }
}
