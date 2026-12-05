import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { INVESTIGATOR_TIMEOUT_MS } from '../../../../../shared/src/contracts.ts';

export interface CodexCommand {
  file: string;
  args?: readonly string[];
}

const windows = process.platform === 'win32';
const executable = windows ? 'codex.exe' : 'codex';

function npmExecutable(wrapper: string): string | undefined {
  if (process.arch !== 'x64' && process.arch !== 'arm64') return;
  const cpu = process.arch === 'x64' ? 'x86_64' : 'aarch64';
  const platform = windows ? 'pc-windows-msvc' : process.platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl';
  const target = cpu + '-' + platform;
  const codexRequire = createRequire(wrapper);
  let packageDir: string;
  try {
    packageDir = dirname(codexRequire.resolve('@openai/codex-' + process.platform + '-' + process.arch + '/package.json'));
  } catch {
    packageDir = dirname(dirname(wrapper));
  }
  const binary = join(packageDir, 'vendor', target, 'bin', executable);
  return existsSync(binary) ? binary : undefined;
}

export function findCodex(): CodexCommand {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, executable);
    if (existsSync(candidate)) {
      const file = realpathSync(candidate);
      if (basename(file) !== 'codex.js') return { file };
      const binary = npmExecutable(file);
      if (binary) return { file: binary };
    }
    if (windows) {
      const wrapper = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (!existsSync(wrapper)) continue;
      const binary = npmExecutable(realpathSync(wrapper));
      if (binary) return { file: binary };
    }
  }
  throw new Error('The Codex executable was not found on PATH.');
}

function progressDetail(line: string): string | undefined {
  let event: { type?: string; item?: { type?: string; text?: string } } | null;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (event?.type === 'turn.started') return 'Reviewing the shop evidence.';
  if (event?.type === 'item.started' && event.item?.type === 'command_execution') return 'Checking the shop evidence.';
  if (event?.type !== 'item.completed' || event.item?.type !== 'agent_message') return;
  const text = typeof event.item.text === 'string' ? event.item.text.trim() : '';
  if (text && !text.startsWith('{')) return text.split(/\r?\n/, 1)[0].slice(0, 240);
}

export async function runCodex(
  command: CodexCommand,
  args: string[],
  cwd: string,
  notify: (detail: string) => void,
): Promise<string | undefined> {
  const cliArgs = [...(command.args ?? []), ...args];
  const encodedLength = [command.file, ...cliArgs]
    .reduce((size, arg) => size + arg.length + (arg.match(/["\\]/g)?.length ?? 0) + 3, 1);
  if (windows && encodedLength >= 32_767) return 'The investigation prompt exceeds the Windows command-line limit.';

  return new Promise((resolve) => {
    let timedOut = false;
    let processFailure: string | undefined;
    const child = spawn(command.file, cliArgs, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      const detail = progressDetail(line);
      if (!detail) return;
      try {
        notify(detail);
      } catch {
        // A downstream event subscriber cannot interrupt the investigator.
      }
    });
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      lines.close();
      child.stdout.destroy();
      child.stderr.destroy();
    }, INVESTIGATOR_TIMEOUT_MS);
    child.on('error', () => { processFailure = 'Could not run the Codex investigator.'; });
    child.once('close', (code) => {
      clearTimeout(timeout);
      lines.close();
      if (timedOut) resolve('Codex ran for more than 60 seconds.');
      else if (processFailure) resolve(processFailure);
      else resolve(code === 0 ? undefined : 'Codex exited before completing the investigation.');
    });
  });
}
