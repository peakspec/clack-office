// Slack wiring: one WebClient + Socket Mode client per bot, and the small client shape the router uses.
import { postFormatted } from './format.mjs';

/** { agent: { web, socket, userId } } for every agent with both tokens. Missing tokens are logged and skipped. */
export async function connectAgents(agents, tokens, { log = console, sockets = true } = {}) {
  const { WebClient } = await import('@slack/web-api');
  const { SocketModeClient } = sockets ? await import('@slack/socket-mode') : {};
  const conns = {};
  for (const agent of agents) {
    const t = tokens(agent);
    if (!t.bot || (sockets && !t.app)) { log.warn(`[clack] ${agent}: no Slack tokens in .env, skipped`); continue; }
    const web = new WebClient(t.bot);
    const auth = await web.auth.test();
    conns[agent] = { web, userId: auth.user_id, ...(sockets ? { socket: new SocketModeClient({ appToken: t.app }) } : {}) };
    log.log(`[clack] ${agent}: connected as ${auth.user_id}`);
  }
  return conns;
}

export function toClient(web) {
  return {
    post: (channel, text, thread_ts) => postFormatted(web, { channel, text, thread_ts, unfurl_links: false }),
    replies: async (channel, ts, limit, oldest) => (await web.conversations.replies({ channel, ts, limit, ...(oldest ? { oldest, inclusive: false } : {}) })).messages || [],
    react: (channel, ts, name) => web.reactions.add({ channel, timestamp: ts, name }).catch(() => null),
    unreact: (channel, ts, name) => web.reactions.remove({ channel, timestamp: ts, name }).catch(() => null),
    permalink: async (channel, ts) => (await web.chat.getPermalink({ channel, message_ts: ts })).permalink,
    message: async (channel, ts) => (await web.conversations.history({ channel, latest: ts, inclusive: true, limit: 1 })).messages?.[0],
  };
}

/** Channel name → id for every public/private channel the bot can see. */
export async function channelIds(web) {
  const out = {};
  let cursor;
  do {
    const r = await web.conversations.list({ types: 'public_channel,private_channel', exclude_archived: true, limit: 1000, cursor });
    for (const c of r.channels || []) out[c.name] = c.id;
    cursor = r.response_metadata?.next_cursor;
  } while (cursor);
  return out;
}
