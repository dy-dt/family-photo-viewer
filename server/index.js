// Command line: start the server and tell the host what to open.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOptions, USAGE } from './config.js';
import { foldersFile, readFolders } from './folders.js';
import { findInterfaces } from './network.js';
import { createApp } from './app.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NETWORK_CHECK_MS = 5000;

function fail(...lines) {
  console.error(`\n${lines.join('\n')}\n`);
  process.exit(1);
}

let options;
try {
  options = parseOptions(process.argv.slice(2), ROOT);
} catch (error) {
  fail(error.message, '', USAGE);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}
const { photosDir, dataDir, port, host } = options;
const mainFolder = photosDir ?? path.join(ROOT, 'photos');
const chosenFolders = () => (photosDir ? [photosDir] : readFolders(dataDir, mainFolder));
let folders = chosenFolders();

const isFolder = (folder) => fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory();
if (!folders.some(isFolder)) {
  fail(`The photo folder does not exist: ${folders.join(', ')}`,
    'To fix it: create that folder and copy your photos into it,',
    'or choose another folder or USB stick with: npm run folders');
}
if (host && host !== '127.0.0.1' && !findInterfaces().some((i) => i.address === host)) {
  fail(`${host} is not one of this laptop's home-network addresses.`,
    `To fix it: leave out --host, or use one of: ${findInterfaces().map((i) => i.address).join(', ') || '(none found)'}`);
}

let app;
try {
  app = await createApp({ folders, mainFolder, dataDir, port, host });
} catch (error) {
  fail(`Could not start: ${error.message}`, `To fix it: check that you can open ${folders.join(', ')} and ${dataDir}`);
}

const { photos, skipped } = app.library;
const listSkipped = () => skipped.map((s) => `  ${JSON.stringify(s.name)}: ${s.reason}`);
if (photos.length === 0) {
  fail(`No photos were found in ${folders.join(', ')}`,
    'To fix it: copy JPEG, PNG or WebP photos into that folder, then start again,',
    'or choose another folder or USB stick with: npm run folders',
    ...(skipped.length ? ['', 'Files that cannot be used:', ...listSkipped()] : []));
}

try {
  await app.start();
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    fail(`Port ${port} is already being used, perhaps by another copy of this app.`,
      'To fix it: close the other copy, or start with: npm start -- --port 8001');
  }
  if (error.code === 'EACCES') fail(`Port ${port} is not allowed.`, 'To fix it: use a number above 1023, such as 8000.');
  fail(`Could not start: ${error.message}`);
}

function printAddresses(addresses) {
  for (const address of addresses) {
    const url = `http://${address}:${port}`;
    console.log(`\n  Tablet:  ${url}/\n  TV:      ${url}/tv\n  Admin:   ${url}/admin`);
  }
}

console.log('\nFamily photo viewer is running.');
printAddresses(app.addresses());
if (app.addresses().length === 0) {
  console.log('\n  No home network found yet. Connect to Wi-Fi and the addresses will appear here.');
}
console.log(`\n  On this laptop: http://localhost:${port}/tv`);
console.log(`\n  Admin PIN: ${app.pin}`);
console.log(`  Photos:    ${photos.length} in ${folders.join(', ')}`);
if (skipped.length) console.log(`\n  Skipped ${skipped.length}:\n${listSkipped().map((l) => `  ${l}`).join('\n')}`);
console.log('\nPress Ctrl+C to stop.\n');

setInterval(async () => {
  const added = await app.refreshNetwork();
  if (added.length) {
    console.log('\nThis laptop has a new network address:');
    printAddresses(added);
  }
}, NETWORK_CHECK_MS);

// Edits made by "npm run folders" on this laptop.
async function checkFolders() {
  const next = chosenFolders();
  if (next.join('\n') !== folders.join('\n')) {
    folders = next;
    await app.setFolders(folders);
    console.log(`\nPhoto folders changed. Now showing ${app.library.photos.length} photos from:`);
    for (const folder of folders) console.log(`  ${folder}`);
  }
}
if (!photosDir) fs.watchFile(foldersFile(dataDir), { interval: 1000 }, checkFolders);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    process.exit(0);
  });
}
// One unexpected error must not take the photos off the TV while nobody is looking after it.
process.on('uncaughtException', (error) => console.error('Unexpected error, carrying on:', error));
process.on('unhandledRejection', (error) => console.error('Unexpected error, carrying on:', error));
