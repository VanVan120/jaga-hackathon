import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { makePrompt } from '../../brain/workers/investigator/evidence.ts';
import { parseAnswer } from '../../brain/workers/investigator/answer.ts';
import recorded from '../../brain/workers/investigator/recorded-answer.json';

let dir: string;
beforeEach(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), 'evidence-view-'))); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function frames() {
  const prompt = await makePrompt(dir);
  return JSON.parse(prompt.slice(prompt.indexOf('\n\n['), prompt.lastIndexOf('\n\n'))) as
    {name: string; contents: string; truncated: boolean}[];
}

const t = (seconds: number) => new Date(Date.UTC(2026, 11, 5, 5, 0, seconds)).toISOString();
const sample = (journey: string, sec: number, ok: boolean) => ({
  journey, env: 'prod', t: t(sec), ok, duration_ms: 25, ...(ok ? {} : {error: 'HTTP 500 from /api/' + journey}),
});
async function journeys() {
  const good = (journey: string) => Array.from({length: 30}, (_, i) => sample(journey, i, true));
  await writeFile(join(dir, 'journeys.json'), JSON.stringify({menu: good('menu'), cart: good('cart'),
    checkout: [...good('checkout'), ...[32, 34, 36].map(i => sample('checkout', i, false))]}, null, 2));
}

it('keeps a valid answer with only recognized evidence requests after structural validation', () => {
  const parse = (need_more_evidence: unknown) => parseAnswer(JSON.stringify({...recorded, need_more_evidence}));
  expect(parse(['status', 'logs'])).toEqual(recorded);
  expect(parse(['status', 'config_diff.txt'])?.need_more_evidence).toEqual(['config_diff.txt']);
  expect(parse(['errors.txt', 'status', 'README.md', 'errors.txt'])?.need_more_evidence)
    .toEqual(['errors.txt', 'README.md', 'errors.txt']);
  expect(parse(['status', null])).toBeNull();
});

it('leads with current failing journey, complete newest failure samples and last healthy checkout', async () => {
  await journeys();
  await writeFile(join(dir, 'README.md'), 'File guide');
  const [first] = await frames();
  expect(first.name).toBe('journeys.json');
  expect(first.contents).toMatch(/^Failing journeys.*checkout/i);
  for (const sec of [36, 34, 32, 29]) expect(first.contents).toContain(t(sec));
  expect(first.contents.indexOf(t(36))).toBeLessThan(first.contents.indexOf(t(34)));
  expect(first.contents).toContain('HTTP 500 from /api/checkout');
  expect(first.contents).toContain('"duration_ms":25');
});

it('separates the triggering window from older changes before healthy checkout and labels repairs', async () => {
  await journeys();
  await writeFile(join(dir, 'changes.json'), JSON.stringify([
    {t:t(8), type:'config', actor:'developer', detail:{version:2}},
    {t:t(10), type:'config', actor:'jaga', detail:{version:1}},
    {t:t(31), type:'release', actor:'developer', detail:{release:3, previous_release:1}},
  ]));
  const view = (await frames()).find(f => f.name === 'changes.json')!.contents;
  expect(view).toMatch(/shortly before.*first error[\s\S]*previous_release[\s\S]*older changes[\s\S]*earlier repair/i);
  expect(view.indexOf(t(31))).toBeLessThan(view.indexOf(t(10)));
});

it('shows actual changed lines in a whole-file diff and current config before long history', async () => {
  const common = Array.from({length:150}, (_, i) => 'line ' + i);
  await writeFile(join(dir, 'release_diff.patch'), ['--- a/shop','+++ b/shop','@@ -1,150 +1,151 @@',
    ...common.map(s => '-' + s), ...common.map(s => '+' + s), '+checkout.applyDiscount()'].join('\n'));
  const changes = Array.from({length:35}, (_, i) => ({t:t(i), type:'config', actor:'developer', detail:{version:i+1}}));
  await writeFile(join(dir, 'config_diff.txt'), 'Recorded config changes\n'+JSON.stringify(changes,null,2)+'\nCurrent masked config\n'+
    JSON.stringify({version:36,values:{PAYMENT_URL:'http://payment', PAYMENT_SECRET:'never-print'}},null,2));
  const view = await frames();
  expect(view.find(f => f.name==='release_diff.patch')?.contents).toContain('+checkout.applyDiscount()');
  const config = view.find(f => f.name==='config_diff.txt')!.contents;
  expect(config).toContain('http://payment');
  expect(config).not.toContain('never-print');
  expect(config.indexOf('http://payment')).toBeLessThan(config.indexOf(t(34)));
});

it('gives evidence-based provider mitigation and explains repaired history and refresh requests', async () => {
  const prompt = await makePrompt(dir);
  expect(prompt).toMatch(/payment_provider[\s\S]*set_flag[\s\S]*pay_at_pickup[\s\S]*true/);
  expect(prompt).toMatch(/reverted[\s\S]*healthy/i);
  expect(prompt).toMatch(/already supplied/i);
});

it('shows only changes in the inclusive 60 seconds before first current failure, newest first, and dependencies down', async () => {
  await journeys();
  await writeFile(join(dir, 'dependencies.json'), JSON.stringify({payment_provider:{status:'down'},database:{status:'up'}}));
  const times = [-29, -28, -20, 32, 33];
  await writeFile(join(dir, 'changes.json'), JSON.stringify(times.map(sec =>
    ({t:t(sec),type:'config',actor:'developer',detail:{version:sec+50}}))));
  const digest = (await makePrompt(dir)).split('You are the on-call')[0];
  expect(digest).toContain('payment_provider');
  expect(digest).not.toContain(t(-29));
  expect(digest).not.toContain(t(33));
  for (const sec of [-28,-20,32]) expect(digest).toContain(t(sec));
  expect(digest.indexOf(t(-20))).toBeLessThan(digest.indexOf(t(-28)));
});


it('masks single-quoted and double-quoted secret assignments in patch and log text', async () => {
  const lines = [
    "+const options = {'PAYMENT_SECRET': 'planted-F'};",
    '+const options = {"PAYMENT_TOKEN": "planted-G"};',
    "+credentials['PAYMENT_SECRET'] = 'planted-H';",
    "+const credentials = {['PAYMENT_SECRET']: 'planted-I'};",
  ];
  await writeFile(join(dir,'release_diff.patch'), lines.join('\n'));
  await writeFile(join(dir,'errors.txt'), lines.join('\n'));
  const view = await frames();
  for (const name of ['errors.txt', 'release_diff.patch']) {
    const contents = view.find(row => row.name === name)!.contents;
    expect(contents).not.toContain('planted-');
    expect(contents).toContain('***');
  }
});

it('masks secret assignments inside JSON-escaped grouped error messages', async () => {
  const messages = [
    'settings["PAYMENT_SECRET"] = "planted-escaped-A"',
    '{["PAYMENT_SECRET"]:"planted-escaped-B"}',
    '{"PAYMENT_SECRET":"planted-escaped-C"}',
  ];
  const grouped = messages.map(message => 'first_seen=' + t(35) + ' count=1 /api/checkout ' + JSON.stringify(message));
  await writeFile(join(dir, 'errors.txt'), grouped.join('\n'));
  const contents = (await frames()).find(frame => frame.name === 'errors.txt')!.contents;
  expect(contents).not.toContain('planted-escaped');
  expect(contents.split('\n')).toEqual(['***', '***', '***']);
});

it('keeps newest full samples across journeys and newest complete grouped log entries', async () => {
  const checkout = Array.from({length: 40}, (_,i) => sample('checkout', i, false));
  const menu = sample('menu', 80, true);
  const cart = sample('cart', 79, true);
  await writeFile(join(dir, 'journeys.json'), JSON.stringify({checkout, menu:[menu], cart:[cart]}));
  await writeFile(join(dir, 'errors.txt'), 'first_seen='+t(2)+' count=1 old'+'x'.repeat(4000)+'\nfirst_seen='+t(35)+' count=1 newest');
  const view = await frames();
  const journey = view.find(f => f.name === 'journeys.json')!.contents;
  for (const row of [menu, cart, checkout.at(-1)]) expect(journey).toContain(JSON.stringify(row));
  expect(journey.indexOf(JSON.stringify(menu))).toBeLessThan(journey.indexOf(JSON.stringify(cart)));
  expect(view.find(f => f.name === 'errors.txt')!.contents).toEqual('first_seen='+t(35)+' count=1 newest');
});

it('uses current checkout failure and full error in the digest before the file frames', async () => {
  await journeys();
  const digest = (await makePrompt(dir)).split('You are the on-call')[0];
  expect(digest).toMatch(/^Incident digest/);
  expect(digest).toContain(t(32));
  expect(digest).toContain('HTTP 500 from /api/checkout');
});

it('includes all three opening checkout failures alongside interleaved passing journeys', async () => {
  const times = [31, 33, 35];
  const menu = times.map(sec => sample('menu', sec, true));
  const cart = times.map(sec => sample('cart', sec, true));
  const checkout = times.map(sec => sample('checkout', sec + 2, false));
  await writeFile(join(dir, 'journeys.json'), JSON.stringify({menu, cart, checkout: [sample('checkout', 29, true), ...checkout]}));
  const contents = (await frames()).find(f => f.name === 'journeys.json')!.contents;
  for (const row of checkout) expect(contents).toContain(JSON.stringify(row));
});

it('preserves grouped errors in collection order, ranked by latest occurrence', async () => {
  const recurring = 'first_seen=' + t(1) + ' count=3 /api/checkout "recurring error"';
  const oneOff = 'first_seen=' + t(4) + ' count=1 /api/cart "older last occurrence"';
  await writeFile(join(dir,'errors.txt'), [recurring, oneOff].join('\n'));
  expect((await frames()).find(f => f.name === 'errors.txt')!.contents).toEqual([recurring, oneOff].join('\n'));
});

it('masks contained secret keys with punctuation, whitespace and Unicode escapes', async () => {
  const messages = [
    '{"PAYMENT_SECRET v2":"planted-space"}',
    'settings["PAYMENT_SECRET@v2"] = "planted-punctuation"',
    String.raw`{"PAYMENT_SECR\u0045T":"planted-unicode"}`,
  ];
  await writeFile(join(dir, 'release_diff.patch'), messages.map(m => '+' + m).join('\n'));
  await writeFile(join(dir, 'errors.txt'), messages.map(m =>
    'first_seen=' + t(1) + ' count=1 /api/checkout ' + JSON.stringify(m)).join('\n'));
  const prompt = await makePrompt(dir);
  expect(prompt).not.toContain('planted-');
});
