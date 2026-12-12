// Offline router tests: fake Slack clients + a fake runner. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRouter } from '../src/router/router.mjs';
import { createQueue } from '../src/router/queue.mjs';
import { createSessionStore } from '../src/router/sessions.mjs';
import { resolveAgent, indexRouting } from '../src/router/routing.mjs';
import { linkMentions, hopDecision, classifySender } from '../src/router/rules.mjs';
import { parseReply, readDigest, readQueue } from '../src/router/autonomy.mjs';
import { buildArgs, parseStream } from '../src/router/runner.mjs';
import { toMrkdwn } from '../src/router/format.mjs';
import { createFakeSlack } from './fake-slack.mjs';

const OWNER = 'UOWNER', HELPER = 'UHELPER', STRANGER = 'USTRANGER';
const BOTS = { desk: 'UDESK', tutor: 'UTUTOR', sales: 'USALES', ops: 'UOPS' };
const COURSE = 'CCOURSE1', SHOP = 'CSHOP01', DECISIONS = 'CDECIDE1';
const OFFICE = {
  name: 'Test Co', lead: 'desk', owner_label: 'Owner',
  agents: [{ name: 'desk', role: 'front desk' }, { name: 'tutor', role: 'tutor' }, { name: 'sales', role: 'sales' }, { name: 'ops', role: 'ops' }],
  charter: '# Charter\nLevels: 🔴 🟠 🟡 ⚪',
  channels: [
    { channel: 'line-course', dri: 'tutor', members: ['desk', 'tutor'], line: 'Online course', stages: [{ stage: 'Enrol', owner: 'sales' }] },
    { channel: 'line-shop', dri: 'sales', members: ['desk', 'sales'] },
  ],
};

function setup({ runDelay = 0, reply, runResult = null, cfgExtra = {} } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clack-test-'));
  const cfg = { stateDir, maxBotHops: 3, threadContextMessages: 20, humans: [OWNER, HELPER], humanNames: { [HELPER]: 'Ana' }, owner: OWNER, decisionsChannelId: DECISIONS, timeZone: 'UTC', autoContinueMax: 2, depthWaitMs: 200, ...cfgExtra };
  const slack = createFakeSlack(BOTS);
  const runs = [];
  let active = 0, peak = 0;
  const run = async (opts) => {
    active++; peak = Math.max(peak, active); runs.push(opts);
    await new Promise((r) => setTimeout(r, runDelay));
    active--;
    if (runResult) return runResult(opts, runs.length);
    return { ok: true, text: reply ? reply(opts) : opts.agent === 'tutor' ? 'ok, @sales can you check' : 'on it' };
  };
  const routing = indexRouting(OFFICE, { 'line-course': COURSE, 'line-shop': SHOP });
  const router = createRouter({ cfg, office: OFFICE, routing, botUserIds: BOTS, clients: slack.clients, sessions: createSessionStore(stateDir), queue: createQueue(2), run, log: { log() {}, warn() {} } });
  const posts = () => slack.messages.filter((m) => m.as);
  return { router, slack, posts, runs, peak: () => peak, stateDir };
}

test('indexRouting: rows keyed by id from Slack names; a row\'s own channel_id wins; unknown names are skipped', () => {
  const r = indexRouting({ channels: [{ channel: 'a', dri: 'x' }, { channel: 'b', channel_id: 'CFIXED', dri: 'y' }, { channel: 'c' }] }, { a: 'CA', b: 'CB' });
  assert.equal(r.get('CA').dri, 'x');
  assert.equal(r.get('CFIXED').dri, 'y');
  assert.equal(r.size, 2);
});

test('resolveAgent: mention / dm / unmentioned → dri (else lead) / mentioned elsewhere → none', () => {
  const row = { dri: 'tutor' };
  assert.deepEqual(resolveAgent({ kind: 'mention', receiverAgent: 'sales', row }), { agent: 'sales', reason: 'mention' });
  assert.deepEqual(resolveAgent({ kind: 'dm', receiverAgent: 'desk' }), { agent: 'desk', reason: 'dm' });
  assert.deepEqual(resolveAgent({ kind: 'channel', receiverAgent: 'desk', row }), { agent: 'tutor', reason: 'dri' });
  assert.deepEqual(resolveAgent({ kind: 'channel', receiverAgent: 'desk', row: {}, lead: 'desk' }), { agent: 'desk', reason: 'dri' });
  assert.equal(resolveAgent({ kind: 'channel', receiverAgent: 'desk', row, mentionsBot: true }), null);
  assert.equal(resolveAgent({ kind: 'channel', receiverAgent: 'desk', row: undefined }), null);
});

test('mention from a human runs that agent and replies in the thread as that bot, @names linked', async () => {
  const { router, slack, posts, runs } = setup();
  const ev = slack.human(OWNER, COURSE, '<@UTUTOR> draft 3 lesson posts');
  const r = await router.onMessage('tutor', 'mention', ev);
  assert.equal(r.ran, 'tutor');
  assert.match(runs[0].prompt, /^Owner: draft 3 lesson posts$/);
  assert.match(runs[0].systemPrompt, /You are @tutor, tutor,/);
  assert.match(runs[0].systemPrompt, /business line: Online course/);
  assert.match(runs[0].systemPrompt, /Enrol → @sales/);
  assert.match(runs[0].systemPrompt, /=== Office charter ===/);
  const p = posts()[0];
  assert.equal(p.as, 'tutor');
  assert.equal(p.thread_ts, ev.ts);
  assert.match(p.text, /<@USALES>/);
});

test('👀 on the trigger while running, swapped for ✅ after the reply', async () => {
  const { router, slack } = setup();
  const ev = slack.human(HELPER, COURSE, '<@UTUTOR> hi');
  await router.onMessage('tutor', 'mention', ev);
  assert.equal(slack.live('eyes').length, 0);
  assert.equal(slack.live('white_check_mark')[0].ts, ev.ts);
  assert.equal(slack.reactions.find((x) => x.name === 'eyes').ts, ev.ts);
});

test('unmentioned human message goes to the channel DRI; a bot mention is left to app_mention; unknown channel is silent', async () => {
  const { router, slack, runs } = setup();
  assert.equal((await router.onMessage('desk', 'channel', slack.human(OWNER, SHOP, 'new order came in'))).ran, 'sales');
  assert.equal((await router.onMessage('desk', 'channel', slack.human(OWNER, SHOP, '<@UTUTOR> help'))).skipped, 'no-route');
  assert.equal((await router.onMessage('desk', 'channel', slack.human(OWNER, 'CRANDOM', 'hello'))).skipped, 'no-route');
  assert.equal(runs.length, 1);
});

test('DM goes to the bot that got it', async () => {
  const { router, slack, runs } = setup();
  const r = await router.onMessage('desk', 'dm', slack.human(OWNER, 'DOWNER1', 'status?', { channel_type: 'im' }));
  assert.equal(r.ran, 'desk');
  assert.match(runs[0].systemPrompt, /Channel: DM/);
});

test('bots never answer themselves; strangers are dropped; bot channel chatter is not a trigger', async () => {
  const { router, runs } = setup();
  assert.equal((await router.onMessage('tutor', 'mention', { channel: COURSE, user: 'UTUTOR', bot_id: 'B1', ts: '1', text: '<@UTUTOR> hi' })).skipped, 'self');
  assert.equal((await router.onMessage('tutor', 'mention', { channel: COURSE, user: STRANGER, ts: '2', text: '<@UTUTOR> hi' })).skipped, 'not-allowed');
  assert.equal((await router.onMessage('desk', 'channel', { channel: COURSE, user: 'USALES', bot_id: 'B2', ts: '3', text: 'report' })).skipped, 'bot-unmentioned');
  assert.equal((await router.onMessage('desk', 'channel', { channel: COURSE, user: OWNER, subtype: 'channel_join', ts: '4', text: 'joined' })).skipped, 'subtype');
  assert.equal(runs.length, 0);
});

test('1 thread × 1 agent = 1 session: the second message in the thread resumes it', async () => {
  const { router, slack, runs } = setup();
  const a = slack.human(OWNER, COURSE, '<@UTUTOR> a');
  await router.onMessage('tutor', 'mention', a);
  await router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> b', { thread_ts: a.ts }));
  assert.equal(runs[0].isNew, true);
  assert.equal(runs[1].isNew, false);
  assert.equal(runs[0].sessionId, runs[1].sessionId);
  await router.onMessage('sales', 'mention', slack.human(OWNER, COURSE, '<@USALES> c', { thread_ts: a.ts }));
  assert.notEqual(runs[2].sessionId, runs[0].sessionId); // other agent, own session
});

test('new session gets the thread so far; resumed session gets only what is new since its last turn', async () => {
  const { router, slack, runs } = setup();
  const root = slack.human(OWNER, COURSE, 'we need a media kit');
  await router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> check this', { thread_ts: root.ts }));
  assert.match(runs[0].prompt, /^Thread so far:\nOwner: we need a media kit/);
  await slack.clients.sales.post(COURSE, 'IG 12,400 followers', root.ts);
  await slack.clients.ops.post(COURSE, 'WA group 1,675 members', root.ts);
  await router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> go on', { thread_ts: root.ts }));
  const p = runs[1].prompt;
  assert.match(p, /New in the thread since your last turn/);
  assert.match(p, /@sales: IG 12,400/);
  assert.match(p, /@ops: WA group 1,675/);
  assert.doesNotMatch(p, /@tutor:/);
  assert.equal((p.match(/go on/g) || []).length, 1);
});

test('hop = chain depth: 3 bot hops run, the next pauses once with an owner ping, then silence; a human resets', async () => {
  const { router, slack, posts, runs } = setup();
  const root = slack.human(OWNER, COURSE, '<@UTUTOR> start');
  await router.onMessage('tutor', 'mention', root);
  const hand = async (to) => router.onMessage(to, 'mention', { ...slack.eventFor(posts().at(-1)), text: `<@${BOTS[to]}> go` });
  assert.equal((await hand('sales')).depth, 1);
  assert.equal((await hand('ops')).depth, 2);
  assert.equal((await hand('sales')).escalated, true);
  assert.match(posts().at(-1).text, /^🔴! \[irreversible\] <@UOWNER> 3 bot-to-bot hand-offs/);
  assert.equal((await hand('tutor')).skipped, 'hops');
  assert.equal(runs.length, 3);
  await router.onMessage('ops', 'mention', slack.human(OWNER, COURSE, '<@UOPS> carry on', { thread_ts: root.ts }));
  assert.equal(runs.length, 4);
  assert.equal((await hand('tutor')).ran, 'tutor');
});

test('hop: one message mentioning 2 bots = 1 hop for both (fan-out does not eat the budget)', async () => {
  const { router, slack, posts } = setup();
  await router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> split the work'));
  const fan = posts().at(-1);
  const res = await Promise.all(['sales', 'ops'].map((a) => router.onMessage(a, 'mention', { ...slack.eventFor(fan), text: `<@USALES> <@UOPS> go` })));
  assert.deepEqual(res.map((r) => [r.ran, r.depth]), [['sales', 1], ['ops', 1]]);
});

test('queue: at most 2 runs at once, the rest wait', async () => {
  const { router, slack, runs, peak } = setup({ runDelay: 30 });
  await Promise.all([1, 2, 3, 4, 5].map(() => router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> x'))));
  assert.equal(runs.length, 5);
  assert.equal(peak(), 2);
});

test('messages that arrive during a run are held and sent together as the next turn of the same session', async () => {
  const { router, slack, runs } = setup({ runDelay: 40 });
  const root = slack.human(OWNER, COURSE, '<@UTUTOR> one');
  const first = router.onMessage('tutor', 'mention', root);
  await new Promise((r) => setTimeout(r, 5));
  const h1 = router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> two', { thread_ts: root.ts }));
  const h2 = router.onMessage('tutor', 'mention', slack.human(HELPER, COURSE, '<@UTUTOR> three', { thread_ts: root.ts }));
  await Promise.all([first, h1, h2]);
  assert.equal(runs.length, 2);
  assert.match(runs[1].prompt, /Owner: two\n\nAna: three$/);
  assert.equal(runs[1].isNew, false);
});

test('decisions: tagged 🔴 → decisions channel + queue; owner pinged only when urgent or talking; untagged 🔴 pings nobody', async () => {
  // bot-to-bot turn, tagged, not urgent → no ping in the thread, one line in the decisions channel
  const a = setup({ reply: () => '<@UOWNER> 🔴 [client] send the proposal to the school now? Rec: send. If no answer: wait' });
  await a.router.onMessage('sales', 'mention', { channel: COURSE, user: 'UTUTOR', bot_id: 'B1', ts: '400.0', text: '<@USALES> check' });
  const [thread, decision] = a.posts();
  assert.doesNotMatch(thread.text, /UOWNER/);
  assert.match(thread.text, /logged in the decisions channel/);
  assert.equal(decision.channel, DECISIONS);
  assert.match(decision.text, /^🔴 \[client\] send the proposal[\s\S]*from @sales · <https:\/\/example\.slack\.com\/archives\/CCOURSE1\/p4000\|thread>/);
  assert.equal(readQueue(a.stateDir)[0].category, 'client');
  // urgent → ping now, in the thread and in the decisions channel
  const b = setup({ reply: () => '🔴! [money] discount code closes in 1 h, extend? Rec: no' });
  await b.router.onMessage('sales', 'mention', { channel: COURSE, user: 'UTUTOR', bot_id: 'B1', ts: '401.0', text: '<@USALES> x' });
  assert.match(b.posts()[0].text, /^<@UOWNER> 🔴! \[money\]/);
  assert.match(b.posts()[1].text, /^<@UOWNER> 🔴! \[money\]/);
  // the owner is talking → mention in the thread
  const c = setup({ reply: () => '🔴 [legal] sign the venue contract?' });
  await c.router.onMessage('sales', 'mention', c.slack.human(OWNER, COURSE, '<@USALES> venue?'));
  assert.match(c.posts()[0].text, /^<@UOWNER> 🔴 \[legal\]/);
  // untagged 🔴 + FYI mention → no ping, no 🔴, a note in the digest, nothing in the decisions channel
  const d = setup({ reply: () => '<@UOWNER> 🔴 deck is done: https://x\n@owner link above' });
  await d.router.onMessage('sales', 'mention', { channel: COURSE, user: 'UTUTOR', bot_id: 'B1', ts: '402.0', text: '<@USALES> x' });
  assert.equal(d.posts().length, 1);
  assert.doesNotMatch(d.posts()[0].text, /UOWNER|🔴|@owner/i);
  assert.match(readDigest(d.stateDir), /without a category tag/);
});

test('[DIGEST] lines go to the digest file, not the thread; 🟠 goes over to the lead agent', async () => {
  const a = setup({ reply: () => 'moved 2 posts to Thursday\n[DIGEST] rescheduled 2 course posts to Thursday' });
  await a.router.onMessage('tutor', 'mention', a.slack.human(OWNER, COURSE, '<@UTUTOR> schedule?'));
  assert.doesNotMatch(a.posts()[0].text, /DIGEST/);
  assert.match(readDigest(a.stateDir), /@tutor #line-course: rescheduled 2 course posts/);
  const b = setup({ reply: () => '[DIGEST] answered 3 comments' });
  await b.router.onMessage('tutor', 'mention', b.slack.human(OWNER, COURSE, '<@UTUTOR> comments'));
  assert.equal(b.posts()[0].text, '✓ logged in the daily digest');
  const c = setup({ reply: () => 'two drafts ready\n🟠 carousel B (clearer) or A?' });
  await c.router.onMessage('tutor', 'mention', c.slack.human(OWNER, COURSE, '<@UTUTOR> drafts'));
  assert.match(c.posts()[0].text, /🟠 over to <@UDESK> to decide/);
});

test('✅ from a human on a bot message resumes that agent in the same thread; strangers and other emoji are ignored', async () => {
  const { router, slack, runs } = setup();
  const root = slack.human(OWNER, COURSE, '<@UTUTOR> draft');
  await router.onMessage('tutor', 'mention', root);
  const botMsg = slack.messages.find((m) => m.as === 'tutor');
  const r = await router.onReaction({ user: OWNER, reaction: 'white_check_mark', item_user: 'UTUTOR', item: { type: 'message', channel: COURSE, ts: botMsg.ts } });
  assert.equal(r.ran, 'tutor');
  assert.match(runs[1].prompt, /APPROVED \(✅\) on your message/);
  assert.equal(runs[1].sessionId, runs[0].sessionId);
  assert.equal((await router.onReaction({ user: STRANGER, reaction: 'x', item_user: 'UTUTOR', item: { type: 'message', channel: COURSE, ts: '1' } })).skipped, 'not-allowed');
  assert.equal((await router.onReaction({ user: OWNER, reaction: 'tada', item_user: 'UTUTOR', item: { type: 'message', channel: COURSE, ts: '1' } })).skipped, 'reaction');
});

test('timeout: partial posted, same session continued automatically, at most autoContinueMax times', async () => {
  const { router, slack, posts, runs } = setup({ runResult: (o, n) => (n < 3 ? { ok: false, timedOut: true, text: `part ${n}\n\n(run hit the time limit of 30 min. x)` } : { ok: true, text: 'done' }) });
  await router.onMessage('tutor', 'mention', slack.human(OWNER, COURSE, '<@UTUTOR> long job'));
  assert.equal(runs.length, 3);
  assert.equal(runs[1].isNew, false);
  assert.match(runs[1].prompt, /^Continue where you stopped/);
  assert.deepEqual(posts().map((p) => p.text), ['part 1\n\n_(run hit the time limit, continuing automatically 1/2)_', 'part 2\n\n_(run hit the time limit, continuing automatically 2/2)_', 'done']);
});

test('cron post: one run, a new top-level post in every named channel', async () => {
  const { router, posts, runs } = setup();
  await router.post('desk', ['#line-course', '#line-shop'], 'standup in 3 lines');
  assert.equal(runs.length, 1);
  assert.deepEqual(posts().map((p) => [p.channel, p.thread_ts]), [[COURSE, undefined], [SHOP, undefined]]);
  await assert.rejects(router.post('desk', '#nope', 'x'), /unknown channel/);
});

test('rules: hop state, sender classes, mention linking', () => {
  const s = new Map();
  assert.equal(hopDecision(s, 't', 'other', 0, 3), 'drop');
  assert.equal(hopDecision(s, 't', 'bot', 3, 3), 'escalate');
  assert.equal(hopDecision(s, 't', 'bot', 4, 3), 'drop');
  assert.equal(hopDecision(s, 't', 'human', 0, 3), 'run');
  assert.equal(hopDecision(s, 't', 'bot', 3, 3), 'escalate');
  const ctx = { botUserIds: BOTS, selfUserId: 'UDESK', allowedHumans: [OWNER] };
  assert.equal(classifySender({ user: 'USALES', bot_id: 'B' }, ctx), 'bot');
  assert.equal(classifySender({ user: 'UZAPIER', bot_id: 'B' }, ctx), 'other');
  assert.equal(classifySender({ user: OWNER }, ctx), 'human');
  assert.equal(linkMentions('cc @owner and @unknown (@sales)', { owner: 'U1', sales: 'U2' }), 'cc <@U1> and @unknown (<@U2>)');
});

test('parseReply: categories, urgency, custom categories', () => {
  assert.equal(parseReply('🔴 [Legal] sign?').decisions[0].category, 'legal');
  assert.equal(parseReply('🔴! [money] now').urgent, true);
  assert.equal(parseReply('🔴 [hiring] x').critical, false);
  assert.equal(parseReply('🔴 [hiring] x', ['hiring']).critical, true);
  assert.equal(parseReply('fine').critical, false);
});

test('runner: plugin dir per agent, session id vs resume, permission mode, prompt not in argv', () => {
  const cfg = { agentsDir: '/o/.clack/agents', model: '', effort: '', maxTurns: 40 };
  const a = buildArgs({ agent: 'tutor', sessionId: 'S', isNew: true, systemPrompt: 'sys', prompt: 'secret prompt' }, cfg);
  assert.deepEqual(a.slice(a.indexOf('--plugin-dir'), a.indexOf('--plugin-dir') + 4), ['--plugin-dir', '/o/.clack/agents/tutor', '--agent', 'tutor:tutor']);
  assert.ok(a.includes('--session-id'));
  assert.ok(!a.includes('--model'));
  assert.deepEqual(a.slice(a.indexOf('--permission-mode'), a.indexOf('--permission-mode') + 2), ['--permission-mode', 'acceptEdits']);
  assert.ok(!a.includes('secret prompt'));
  const b = buildArgs({ agent: 'tutor', sessionId: 'S', isNew: false, systemPrompt: 's' }, { ...cfg, model: 'claude-sonnet-5-5', skipPermissions: true });
  assert.ok(b.includes('--resume') && b.includes('--dangerously-skip-permissions'));
  assert.deepEqual(b.slice(b.indexOf('--model'), b.indexOf('--model') + 2), ['--model', 'claude-sonnet-5-5']);
});

test('parseStream: final result, long earlier answer kept, partial for timeouts', () => {
  const long = 'x'.repeat(900);
  const out = [{ type: 'system', session_id: 'S1' }, { type: 'assistant', message: { content: [{ type: 'text', text: long }] } }, { type: 'result', result: 'updated it' }].map((j) => JSON.stringify(j)).join('\n');
  const r = parseStream(out);
  assert.equal(r.sessionId, 'S1');
  assert.equal(r.text, `${long}\n\nupdated it`);
  assert.equal(parseStream('{"type":"assistant","message":{"content":[{"type":"text","text":"half"}]}}').partial, 'half');
});

test('format: markdown slips become Slack mrkdwn, code blocks untouched', () => {
  assert.equal(toMrkdwn('# Title\n**bold** [site](https://a.b)\n- item\n```\n**raw**\n```'), '*Title*\n*bold* <https://a.b|site>\n• item\n```\n**raw**\n```');
});
