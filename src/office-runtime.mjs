// Boot the router (for `clack start`, `clack cadence`, `clack post`). Slack and Claude are injectable for tests.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, tokensFor } from './config.mjs';
import { createRouter } from './router/router.mjs';
import { createQueue } from './router/queue.mjs';
import { createSessionStore } from './router/sessions.mjs';
import { indexRouting } from './router/routing.mjs';
import { runAgent } from './router/runner.mjs';
import { connectAgents, toClient, channelIds } from './router/slack.mjs';
import { readDigest } from './router/autonomy.mjs';

export class SetupError extends Error {}

/**
 * deps (tests): { conns: { agent: { web, userId, socket? } } | null, clients?, idsByName?, run? }
 * Returns { cfg, office, router, queue, conns }.
 */
export async function bootOffice({ projectDir = process.cwd(), env = process.env, log = console, sockets = true, deps = {} } = {}) {
  const { cfg, office, env: fullEnv } = loadConfig({ projectDir, env });
  if (!office) throw new SetupError('no .clack/routing.yaml yet: run `npx clack build` first');
  if (!cfg.humans.length) throw new SetupError('CLACK_HUMANS is empty in .env: add the Slack user ids allowed to talk to the bots');
  const conns = deps.conns || await connectAgents(office.agents.map((a) => a.name), (a) => tokensFor(a, fullEnv), { log, sockets });
  if (!Object.keys(conns).length) throw new SetupError('no bot has tokens in .env (SLACK_BOT_TOKEN_<AGENT> + SLACK_APP_TOKEN_<AGENT>)');
  const lead = conns[office.lead] ? office.lead : Object.keys(conns)[0];
  const idsByName = deps.idsByName || await channelIds(conns[lead].web);
  const routing = indexRouting(office, idsByName);
  for (const row of office.channels) if (!idsByName[row.channel] && !row.channel_id) log.warn(`[clack] #${row.channel} not found in Slack (create it and /invite the bots)`);
  cfg.decisionsChannelId = idsByName[office.decisions_channel] || null;
  if (!cfg.decisionsChannelId) log.warn(`[clack] #${office.decisions_channel} not found: 🔴 decisions stay in their threads`);
  const botUserIds = Object.fromEntries(Object.entries(conns).map(([a, c]) => [a, c.userId]));
  const clients = deps.clients || Object.fromEntries(Object.entries(conns).map(([a, c]) => [a, toClient(c.web)]));
  const queue = createQueue(cfg.maxConcurrent);
  const router = createRouter({ cfg, office, routing, botUserIds, clients, sessions: createSessionStore(cfg.stateDir), queue, run: deps.run || runAgent, log });
  return { cfg, office, router, queue, conns, lead };
}

/** `clack start`: subscribe every bot's socket to the router. Resolves once all sockets are connected. */
export async function startOffice(opts = {}) {
  const log = opts.log || console;
  const { cfg, office, router, queue, conns, lead } = await bootOffice(opts);
  const fire = (p) => p.then((r) => r && log.log('[clack]', JSON.stringify(r))).catch((e) => log.error('[clack] error', e.message));
  let draining = false;
  for (const [agent, { socket }] of Object.entries(conns)) {
    socket.on('app_mention', async ({ event, ack }) => { await ack(); if (!draining) fire(router.onMessage(agent, 'mention', event)); });
    socket.on('message', async ({ event, ack }) => {
      await ack();
      // Only the lead subscribes to channel messages (its manifest); everyone gets their own DMs.
      const kind = event.channel_type === 'im' ? 'dm' : agent === lead ? 'channel' : null;
      if (kind && !draining) fire(router.onMessage(agent, kind, event));
    });
    if (agent === lead) socket.on('reaction_added', async ({ event, ack }) => { await ack(); if (!draining) fire(router.onReaction(event)); });
    await socket.start();
  }
  log.log(`[clack] ${office.office}: listening · agents=${Object.keys(conns).join(',')} lead=${lead} maxHops=${cfg.maxBotHops}`);
  // Graceful stop: no new events, let running turns finish and post, then exit.
  const stop = async () => {
    if (draining) return;
    draining = true;
    log.log(`[clack] draining: running=${queue.running} waiting=${queue.waiting}`);
    while (queue.running || queue.waiting) await new Promise((r) => setTimeout(r, 1000));
    await Promise.all(Object.values(conns).map(({ socket }) => socket.disconnect().catch(() => null)));
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return { router, stop };
}

export const CADENCE = {
  standup: () => 'Write this morning\'s standup for the office: for each agent, one line on what they focus on today (from open threads and the process files). Max 6 lines. Flag anything blocked.',
  digest: (digest) => `Write today's digest for the owner from these logged lines (group by agent, keep links, max 10 lines). If there are none, say it was a quiet day.\n\n${digest || '(no digest lines today)'}`,
};

/** `clack cadence standup|digest`: the lead agent posts once in the office HQ channel. */
export async function cadence(kind, opts = {}) {
  if (!CADENCE[kind]) throw new SetupError(`unknown cadence "${kind}" (standup | digest)`);
  const { cfg, router, lead } = await bootOffice({ ...opts, sockets: false });
  const prompt = CADENCE[kind](kind === 'digest' ? readDigest(cfg.stateDir, { timeZone: cfg.timeZone }) : '');
  return router.post(lead, '#office-hq', prompt);
}

export async function postOnce(agent, channel, prompt, opts = {}) {
  const { router } = await bootOffice({ ...opts, sockets: false });
  return router.post(agent, channel, prompt);
}

export const isBuilt = (projectDir) => fs.existsSync(path.join(projectDir, '.clack', 'routing.yaml'));
