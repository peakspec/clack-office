// clack init + build: the example office compiles into agents, manifests, routing, charter and crons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scaffold } from '../src/scaffold.mjs';
import { build, manifest } from '../src/build/build.mjs';
import { readOffice, parseStages, frontmatter, OfficeError } from '../src/build/office.mjs';
import { readRouting } from '../src/router/routing.mjs';
import { parseEnvFile, parseHumans, tokensFor } from '../src/config.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clack-build-'));
const fresh = () => { const dir = path.join(tmp(), 'office-demo'); scaffold(dir); return dir; };

test('scaffold: office/ with 3 folders, .env.example with a token pair per agent, .gitignore, package.json', () => {
  const dir = fresh();
  for (const d of ['product', 'process', 'people']) assert.ok(fs.statSync(path.join(dir, 'office', d)).isDirectory());
  const env = fs.readFileSync(path.join(dir, '.env.example'), 'utf8');
  for (const a of ['DESK', 'ACADEMIC', 'MARKETING', 'OPS']) assert.match(env, new RegExp(`^SLACK_BOT_TOKEN_${a}=$[\\s\\S]*^SLACK_APP_TOKEN_${a}=$`, 'm'));
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.env$/m);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts.start, 'clack start');
  assert.throws(() => scaffold(dir), /not empty/);
});

test('readOffice: lines, stages with owners, agents, lead, charter categories', () => {
  const o = readOffice(path.join(fresh(), 'office'));
  assert.equal(o.name, 'Kursus Pelangi');
  assert.equal(o.timezone, 'Asia/Jakarta');
  assert.deepEqual(o.lines.map((l) => [l.slug, l.dri, l.channel]), [['digital-products', 'marketing', 'line-digital-products'], ['english-course', 'academic', 'line-english-course']]);
  assert.deepEqual(o.processes.find((p) => p.line === 'english-course').stages.map((s) => s.owner), ['marketing', 'desk', 'academic', 'ops']);
  assert.deepEqual(o.agents.map((a) => a.name), ['academic', 'desk', 'marketing', 'ops']);
  assert.equal(o.lead, 'desk');
  assert.deepEqual(o.decisions.data.categories, ['money', 'client', 'access', 'legal', 'irreversible']);
});

test('build: every output is there and consistent', () => {
  const dir = fresh();
  const r = build({ projectDir: dir });
  const out = path.join(dir, '.clack');
  for (const a of ['academic', 'desk', 'marketing', 'ops']) {
    const md = fs.readFileSync(path.join(out, 'agents', a, 'agents', `${a}.md`), 'utf8');
    assert.match(md, new RegExp(`^---\\nname: ${a}\\ndescription: ".+"\\n---\\n\\n# `));
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'agents', a, '.claude-plugin', 'plugin.json'))).name, a);
    const m = JSON.parse(fs.readFileSync(path.join(out, 'slack', 'manifests', `${a}.json`)));
    assert.equal(m.settings.socket_mode_enabled, true);
    assert.equal(m.features.bot_user.display_name, a);
    assert.ok(m.oauth_config.scopes.bot.includes('chat:write'));
  }
  assert.match(fs.readFileSync(path.join(out, 'agents', 'desk', 'agents', 'desk.md'), 'utf8'), /lead agent/);
  const doc = readRouting(path.join(out, 'routing.yaml'));
  assert.equal(doc.lead, 'desk');
  assert.equal(doc.decisions_channel, 'office-decisions');
  assert.deepEqual(doc.channels.map((c) => [c.channel, c.dri]), [['line-digital-products', 'marketing'], ['line-english-course', 'academic'], ['office-hq', 'desk']]);
  assert.ok(doc.channels.every((c) => c.members.includes('desk')));
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'routing.yaml'), 'utf8'), /[&*]a\d/); // no YAML aliases
  assert.match(fs.readFileSync(path.join(out, 'charter.md'), 'utf8'), /🔴[\s\S]*\[money\] \[client\]/);
  const crons = fs.readFileSync(path.join(out, 'crons.txt'), 'utf8');
  assert.match(crons, /^CRON_TZ=Asia\/Jakarta$/m);
  assert.match(crons, /^30 8 \* \* 1-5 .*clack cadence standup/m);
  assert.match(crons, /^0 17 \* \* 1-5 .*clack cadence digest/m);
  assert.equal(r.files.length, 4 * 3 + 3);
});

test('manifest: only the lead listens to channel messages and reactions', () => {
  const office = { name: 'X' };
  const lead = manifest({ name: 'a', displayName: 'A', role: 'r', lead: true }, office).settings.event_subscriptions.bot_events;
  const other = manifest({ name: 'b', displayName: 'B', role: 'r' }, office).settings.event_subscriptions.bot_events;
  assert.ok(lead.includes('message.channels') && lead.includes('reaction_added'));
  assert.deepEqual(other, ['app_mention', 'message.im']);
});

test('build: rebuilding removes agents that were deleted from people/', () => {
  const dir = fresh();
  build({ projectDir: dir });
  fs.rmSync(path.join(dir, 'office', 'people', 'ops'), { recursive: true });
  // ops owns a stage: the office must be fixed first
  assert.throws(() => build({ projectDir: dir }), /names @ops, but people\/ has no such agent/);
  const proc = path.join(dir, 'office', 'process', 'english-course.md');
  fs.writeFileSync(proc, fs.readFileSync(proc, 'utf8').replace('Owner: @ops', 'Owner: @desk'));
  build({ projectDir: dir });
  assert.ok(!fs.existsSync(path.join(dir, '.clack', 'agents', 'ops')));
  assert.ok(!fs.existsSync(path.join(dir, '.clack', 'slack', 'manifests', 'ops.json')));
});

test('office errors are clear', () => {
  const dir = tmp();
  assert.throws(() => readOffice(path.join(dir, 'office')), OfficeError);
  for (const d of ['product', 'process', 'people']) fs.mkdirSync(path.join(dir, 'office', d), { recursive: true });
  assert.throws(() => readOffice(path.join(dir, 'office')), /no agents/);
  fs.mkdirSync(path.join(dir, 'office', 'people', 'x'));
  assert.throws(() => readOffice(path.join(dir, 'office')), /no SOUL\.md/);
  fs.writeFileSync(path.join(dir, 'office', 'people', 'x', 'SOUL.md'), '# X');
  const o = readOffice(path.join(dir, 'office'));
  assert.equal(o.lead, 'x');
  const r = build({ projectDir: dir });
  assert.match(fs.readFileSync(path.join(dir, '.clack', 'charter.md'), 'utf8'), /Lead agent decides/); // default charter
  assert.deepEqual(r.routing.channels.map((c) => c.channel), ['office-hq']);
});

test('parsers: frontmatter, stages, .env, humans, tokens', () => {
  assert.deepEqual(frontmatter('---\na: 1\n---\nbody').data, { a: 1 });
  assert.equal(frontmatter('no front').body, 'no front');
  assert.deepEqual(parseStages('## One\nOwner: @a\n## Two\ntext\nowner: B'), [{ stage: 'One', owner: 'a' }, { stage: 'Two', owner: 'b' }]);
  const f = path.join(tmp(), '.env');
  fs.writeFileSync(f, '# c\nA=1\nexport B="two"\nC=3 # note\n');
  assert.deepEqual(parseEnvFile(f), { A: '1', B: 'two', C: '3' });
  assert.deepEqual(parseHumans('U1:Ana, U2'), { ids: ['U1', 'U2'], names: { U1: 'Ana' } });
  assert.deepEqual(tokensFor('front-desk', { SLACK_BOT_TOKEN_FRONT_DESK: 'b', SLACK_APP_TOKEN_FRONT_DESK: 'a' }), { bot: 'b', app: 'a' });
});
