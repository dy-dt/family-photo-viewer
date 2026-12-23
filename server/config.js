// Command-line options, the admin PIN, and small JSON files in data/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';

export const USAGE = `Usage: npm start -- [options]
  --photos <dir>   Folder holding the photos (default: ./photos)
  --port <n>       Port to use (default: 8000)
  --host <ip>      Listen on only this one of the laptop's home-network addresses
  --data <dir>     Folder for the PIN, saved state and small copies (default: ./data)`;

export function parseOptions(argv, root) {
  const { values } = parseArgs({
    args: argv,
    options: {
      photos: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      data: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const port = values.port === undefined ? 8000 : Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`"${values.port}" is not a valid port. Use a number from 1024 to 65535.`);
  }
  return {
    help: values.help ?? false,
    photosDir: values.photos ? path.resolve(values.photos) : path.join(root, 'photos'),
    dataDir: values.data ? path.resolve(values.data) : path.join(root, 'data'),
    port,
    host: values.host ?? null,
  };
}

/** Write through a temporary file, so a crash never leaves a half-written one. */
export function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/** Returns null if the file is missing or damaged. */
export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`Ignoring unreadable file ${file}: ${error.message}`);
    return null;
  }
}

export function loadPin(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'config.json');
  const config = readJson(file);
  if (typeof config?.pin === 'string' && /^\d{6}$/.test(config.pin)) {
    fs.chmodSync(file, 0o600);
    return config.pin;
  }
  const pin = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  writeJson(file, { ...config, pin });
  return pin;
}
