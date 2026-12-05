import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opsDir = args[args.indexOf('-C') + 1];
const output = args[args.indexOf('-o') + 1];
const calls = join(opsDir, 'test-invocations.jsonl');
appendFileSync(calls, JSON.stringify(args) + '\n');
const attempt = readFileSync(calls, 'utf8').trim().split('\n').length;
const response = JSON.parse(readFileSync(join(opsDir, 'test-responses.json'), 'utf8'))[attempt - 1];

process.stdin.resume();
process.stdin.on('end', () => {
  writeFileSync(join(opsDir, 'test-stdin-ended-' + attempt), String(process.pid));
  const progress = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Checking the shop data.' } });
  process.stdout.write(progress.slice(0, 32));
  process.stdout.write(progress.slice(32) + '\n');
  if (!response.wait) return finish();
  const watchdog = setTimeout(() => process.exit(2), 10_000);
  const interval = setInterval(() => {
    if (existsSync(join(opsDir, 'test-release-' + attempt))) {
      clearTimeout(watchdog);
      clearInterval(interval);
      finish();
    }
  }, 10);
});

function finish() {
  if (response.raw !== undefined) writeFileSync(output, response.raw);
  else if (response.answer !== undefined) writeFileSync(output, JSON.stringify(response.answer));
  process.stdout.write(JSON.stringify({ type: 'turn.completed' }) + '\n');
}
