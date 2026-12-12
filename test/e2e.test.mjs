// E2E: scaffold the example office, build it, boot the real router + real runner (spawning a fake `claude`) against a
// fake Slack, and get bot replies in a thread. Also: doctor and the create-clack-office bin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scaffold } from '../src/scaffold.mjs';
import { build } from '../src/build/build.mjs';
import { bootOffice } from '../src/office-runtime.mjs';
import { doctor } from '../src/doctor.mjs';
import { readDigest } from '../src/router/autonomy.mjs';
import { createFakeSlack } from './fake-slack.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const FAKE_CLAUDE = path.join(ROOT, 'test/fixtures/fake-claude.mjs');
const OWNER = 'UOWNER1';
const BOTS = { academic: 'UACADEMIC', desk: 'UDESK', marketing: 'UMARKETING', ops: 'UOPS' };
const IDS = { 'line-english-course': 'CENGLISH', 'line-digital-products': 'CDIGITAL', 'office-hq': 'CHQ', 'office-decisions': 'CDECIDE' };

function project() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clack-e2e-')), 'pelangi');
  scaffold(dir);
  build({ projectDir: dir });
  return dir;
}

test('E2E: example office → router → fake claude → reply in the Slack thread, then a resumed turn', async () => {
  const dir = project();
  const log = path.join(dir, 'claude-runs.jsonl');
  const slack = createFakeSlack(BOTS);
  process.env.FAKE_CLAUDE_LOG = log; // the runner hands claude the process env only (never .env, so Slack tokens stay out)
  const env = { CLACK_HUMANS: `${OWNER}:Owner`, CLACK_CLAUDE_BIN: FAKE_CLAUDE };
  const { router, cfg } = await bootOffice({ projectDir: dir, env, log: { log() {}, warn() {} }, deps: { conns: Object.fromEntries(Object.entries(BOTS).map(([a, id]) => [a, { userId: id }])), clients: slack.clients, idsByName: IDS } });
  assert.equal(cfg.decisionsChannelId, 'CDECIDE');

  // An unmentioned message in #line-english-course goes to its DRI (@academic) and is answered in the thread.
  const root = slack.human(OWNER, 'CENGLISH', 'Can we start a Business English class in March?');
  const r1 = await router.onMessage('desk', 'channel', root);
  assert.equal(r1.ran, 'academic');
  assert.equal(r1.ok, true);
  const reply = slack.messages.find((m) => m.as === 'academic');
  assert.equal(reply.thread_ts, root.ts);
  assert.match(reply.text, /^<@UACADEMIC> here \(new [0-9a-f-]{36}, plugin ok\)\. You said: Owner: Can we start a Business English class in March\?$/);
  assert.match(readDigest(cfg.stateDir, { timeZone: cfg.timeZone }), /@academic #line-english-course: answered a test message/);
  assert.equal(slack.live('white_check_mark')[0].ts, root.ts);

  // The second message in the thread resumes the same Claude session, in the project folder.
  await router.onMessage('academic', 'mention', slack.human(OWNER, 'CENGLISH', '<@UACADEMIC> and the price?', { thread_ts: root.ts }));
  const runs = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(runs.length, 2);
  const sid = runs[0].argv[runs[0].argv.indexOf('--session-id') + 1];
  assert.equal(runs[1].argv[runs[1].argv.indexOf('--resume') + 1], sid);
  assert.equal(fs.realpathSync(runs[0].cwd), fs.realpathSync(dir));
  assert.match(runs[0].argv[runs[0].argv.indexOf('--append-system-prompt') + 1], /You are @academic, Curriculum and tutor support, in the Slack office of Kursus Pelangi/);
  assert.match(slack.messages.filter((m) => m.as === 'academic')[1].text, /resume .* You said: Owner: and the price\?/);
});

test('E2E: boot refuses to start without a build or without humans', async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clack-e2e-')), 'x');
  scaffold(dir);
  await assert.rejects(bootOffice({ projectDir: dir, env: {}, deps: { conns: {} } }), /clack build/);
  build({ projectDir: dir });
  await assert.rejects(bootOffice({ projectDir: dir, env: {}, deps: { conns: {} } }), /CLACK_HUMANS/);
});

test('doctor: reports missing tokens, then all good with a fake Slack', async () => {
  const dir = project();
  const which = async (bin) => (bin === 'claude' ? '9.9.9 (Claude Code)' : null);
  const first = await doctor({ projectDir: dir, env: {}, deps: { which, nodeVersion: '22.1.0' } });
  assert.ok(first.find((c) => /CLACK_HUMANS is empty/.test(c.label)));
  assert.ok(first.find((c) => /@desk: tokens missing/.test(c.label)).hint.includes('SLACK_BOT_TOKEN_DESK'));
  const env = { CLACK_HUMANS: OWNER };
  for (const a of Object.keys(BOTS)) Object.assign(env, { [`SLACK_BOT_TOKEN_${a.toUpperCase()}`]: `xoxb${'0'.repeat(8)}`, [`SLACK_APP_TOKEN_${a.toUpperCase()}`]: `xapp${'0'.repeat(8)}` });
  const { REQUIRED_SCOPES } = await import('../src/build/build.mjs');
  const webFor = () => ({ auth: { test: async () => ({ user_id: 'U1', response_metadata: { scopes: REQUIRED_SCOPES } }) }, conversations: { list: async () => ({ channels: Object.entries(IDS).map(([name, id]) => ({ name, id })) }) } });
  const ok = await doctor({ projectDir: dir, env, deps: { which, webFor, nodeVersion: '22.1.0' } });
  assert.deepEqual(ok.filter((c) => !c.ok), []);
  const fewer = () => ({ auth: { test: async () => ({ user_id: 'U1', response_metadata: { scopes: ['chat:write'] } }) }, conversations: { list: async () => ({ channels: [] }) } });
  const bad = await doctor({ projectDir: dir, env, deps: { which: async () => null, webFor: fewer, nodeVersion: '18.0.0' } });
  assert.ok(bad.find((c) => /too old/.test(c.label)));
  assert.ok(bad.find((c) => /not found/.test(c.label) && /claude/.test(c.label)));
  assert.ok(bad.find((c) => /missing scopes app_mentions:read/.test(c.label)));
  assert.ok(bad.find((c) => /#office-decisions not found/.test(c.label)));
});

test('CLI: clack init + build via the bin; create-clack-office bin with clack-office installed next to it', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clack-cli-'));
  execFileSync(process.execPath, [path.join(ROOT, 'bin/clack.mjs'), 'init', 'one'], { cwd: base });
  const out = execFileSync(process.execPath, [path.join(ROOT, 'bin/clack.mjs'), 'build'], { cwd: path.join(base, 'one'), encoding: 'utf8' });
  assert.match(out, /Built Kursus Pelangi/);
  assert.match(execFileSync(process.execPath, [path.join(ROOT, 'bin/clack.mjs'), '--help'], { encoding: 'utf8' }), /clack build/);
  // create-clack-office resolves `clack-office/scaffold` from its own node_modules, as after `npm install`.
  const pkg = path.join(base, 'cco');
  fs.cpSync(path.join(ROOT, 'packages/create-clack-office'), pkg, { recursive: true });
  fs.mkdirSync(path.join(pkg, 'node_modules'));
  fs.symlinkSync(ROOT, path.join(pkg, 'node_modules', 'clack-office'));
  execFileSync(process.execPath, [path.join(pkg, 'bin/create-clack-office.mjs'), 'two'], { cwd: base });
  assert.ok(fs.existsSync(path.join(base, 'two', 'office', 'people', 'desk', 'SOUL.md')));
});
