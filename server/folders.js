// The list of photo folders, kept in data/folders.json. Only scripts/folders.js, run on this
// laptop, writes it. The server only reads it, and no page or network message can change it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from './config.js';

const PHOTO = /\.(jpe?g|png|webp)$/i;

export const foldersFile = (dataDir) => path.join(dataDir, 'folders.json');

/** Full paths. Until the host chooses, it is just the project's own photos folder. */
export function readFolders(dataDir, defaultDir) {
  const saved = readJson(foldersFile(dataDir))?.folders;
  const valid = Array.isArray(saved) ? saved.filter((f) => typeof f === 'string' && path.isAbsolute(f)) : [];
  return valid.length ? [...new Set(valid)] : [defaultDir];
}

export function saveFolders(dataDir, folders) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeJson(foldersFile(dataDir), { folders });
}

const contains = (outer, inner) => {
  const steps = path.relative(outer, inner);
  return steps === '' || (steps !== '..' && !steps.startsWith(`..${path.sep}`));
};

/** Returns { folder } to add, or { problem } in plain words. */
export function checkFolder(text, current, dataDir) {
  let folder;
  try {
    folder = fs.realpathSync(text);
    if (!fs.statSync(folder).isDirectory()) return { problem: 'That is a file, not a folder.' };
    fs.readdirSync(folder);
  } catch (error) {
    return { problem: error.code === 'EACCES' ? 'That folder cannot be opened.' : 'That folder does not exist.' };
  }
  if (contains(folder, path.resolve(dataDir))) {
    return { problem: 'That folder is too broad: it contains this app. Choose the folder that holds the photos.' };
  }
  if (contains(path.resolve(dataDir), folder)) return { problem: 'That folder belongs to this app.' };
  for (const other of current) {
    if (other === folder) return { problem: 'It is already on the list.' };
    if (contains(other, folder)) return { problem: `Already included, as part of ${other}` };
    if (contains(folder, other)) return { problem: `It contains ${other}, which is already on the list. Remove that one first.` };
  }
  return { folder };
}

/** A quick count by file name, so the host can see it is the right folder. Null if unavailable. */
export function countPhotos(folder) {
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return null;
  }
  return entries.filter((e) => !e.name.startsWith('.')).reduce((sum, entry) => {
    if (entry.isDirectory()) return sum + (countPhotos(path.join(folder, entry.name)) ?? 0);
    return sum + (entry.isFile() && PHOTO.test(entry.name) ? 1 : 0);
  }, 0);
}

/** USB sticks and cards appear here when the desktop opens them. */
export function findDrives(user = os.userInfo().username, places = [`/run/media/${user}`, `/media/${user}`]) {
  return places.flatMap((place) => {
    try {
      return fs.readdirSync(place, { withFileTypes: true })
        .filter((e) => e.isDirectory()).map((e) => path.join(place, e.name));
    } catch {
      return [];
    }
  });
}

/** Folders dropped onto a terminal arrive quoted, escaped or as file:// links. */
export function cleanPath(text) {
  let result = text.trim();
  if (result.startsWith('file://')) return decodeURIComponent(result.slice(7));
  const quoted = /^(['"])(.*)\1$/.exec(result);
  if (quoted) result = quoted[2].replaceAll("'\\''", "'");
  else if (!fs.existsSync(result)) result = result.replace(/\\(.)/g, '$1');
  return result.replace(/^~(?=\/|$)/, os.homedir());
}
