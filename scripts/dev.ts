import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const vite = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const serverArgs = [
  '--disable-warning=ExperimentalWarning',
  '--experimental-strip-types',
  join('src', 'index.ts'),
];

const services = [
  { name: 'world', args: serverArgs },
  { name: 'jaga', args: serverArgs },
  { name: 'dashboard', args: [vite] },
];
const children = new Set<ChildProcess>();
let stopping = false;

function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (child.connected) child.send('stop', () => {});
    else child.kill('SIGTERM');
  }
  setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 2000).unref();
}

process.once('SIGINT', () => stop(130));
process.once('SIGTERM', () => stop(143));

for (const { name, args } of services) {
  const child = spawn(process.execPath, args, {
    cwd: join(root, name),
    stdio: name === 'world' ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.add(child);

  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    process.stdout.write(`[${name}] ${line}\n`);
  });
  createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (line) => {
    process.stderr.write(`[${name}] ${line}\n`);
  });

  child.on('error', (error) => {
    console.error(`[${name}] ${error.message}`);
    stop(1);
  });
  child.on('close', (code, signal) => {
    children.delete(child);
    if (stopping) return;
    console.error(`[${name}] exited (${signal ?? code})`);
    stop(code || 1);
  });
}
