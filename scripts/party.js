// Runs the server and starts it again if it ever crashes. "npm run party" also keeps the laptop awake.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const server = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'server', 'index.js');
const RESTART_MS = 2000;
let child;
let stopping = false;
let started = false; // has it ever run properly?

function run() {
  const began = Date.now();
  child = spawn(process.execPath, [server, ...process.argv.slice(2)], { stdio: 'inherit' });
  child.on('exit', (code) => {
    started ||= Date.now() - began > 5000;
    // Stopped on purpose, or a mistake such as a missing folder, which the server has explained.
    if (stopping || code === 0 || !started) process.exit(code ?? 1);
    console.error('\nThe photo viewer stopped unexpectedly. Starting it again…');
    setTimeout(run, RESTART_MS);
  });
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopping = true;
    if (child.exitCode !== null || child.signalCode !== null) process.exit(0);
    child.kill('SIGTERM');
  });
}
run();
