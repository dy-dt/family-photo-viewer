// "npm run folders": choose which folders the photo viewer shows. Works only on this laptop.
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkFolder, cleanPath, countPhotos, findDrives, readFolders, saveFolders } from '../server/folders.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { values, positionals } = parseArgs({ options: { data: { type: 'string' } }, allowPositionals: true });
const dataDir = path.resolve(values.data ?? path.join(ROOT, 'data'));
let folders = readFolders(dataDir, path.join(ROOT, 'photos'));

const describe = (folder) => {
  const count = countPhotos(folder);
  if (count === null) return `${folder}  (not available: is the USB stick plugged in?)`;
  return `${folder}  (${count} photo${count === 1 ? '' : 's'})`;
};

function save(next, text) {
  folders = next;
  saveFolders(dataDir, folders);
  console.log(`\n✓ ${text}\n  If the photo viewer is running, it updates in a few seconds.`);
}

function add(text) {
  const { folder, problem } = checkFolder(text, folders, dataDir);
  if (problem) {
    console.log(`\n✗ Not added: ${text}\n  ${problem}`);
    return false;
  }
  if (countPhotos(folder) === 0) {
    console.log(`\n✗ Not added: ${folder}\n  It has no JPEG, PNG or WebP photos.`);
    return false;
  }
  save([...folders, folder], `Added ${describe(folder)}`);
  return true;
}

if (positionals.length) {
  const results = positionals.map((text) => add(cleanPath(text)));
  process.exit(results.every(Boolean) ? 0 : 1);
}

const input = readline.createInterface({ input: process.stdin, output: process.stdout });
input.on('close', () => process.exit(0));
for (;;) {
  const drives = findDrives().filter((drive) => !folders.includes(drive));
  console.log('\nShowing photos from:');
  folders.forEach((folder, i) => console.log(`  ${i + 1}. ${describe(folder)}`));
  console.log('\nUSB sticks you can add:');
  drives.forEach((drive, i) => console.log(`  ${String.fromCharCode(97 + i)}. ${describe(drive)}`));
  if (!drives.length) console.log('  (none found: plug one in, open it in Files, then press r)');
  console.log('\nType a letter to add that USB stick, or a number to remove that folder.');
  console.log('To add any other folder, drag it into this window. Press Enter alone to finish.');

  const answer = (await input.question('\n> ')).trim();
  if (answer === '') break;
  if (answer === 'r') continue;
  if (/^\d+$/.test(answer)) {
    const folder = folders[Number(answer) - 1];
    if (!folder) console.log('\n✗ There is no folder with that number.');
    else if (folders.length === 1) console.log('\n✗ That is the only folder. Add another one first.');
    else save(folders.filter((f) => f !== folder), `Removed ${folder}. The photos themselves were not touched.`);
  } else if (/^[a-z]$/.test(answer)) {
    const drive = drives[answer.charCodeAt(0) - 97];
    if (drive) add(drive);
    else console.log('\n✗ There is no USB stick with that letter.');
  } else {
    add(cleanPath(answer));
  }
}
input.close();
