// A fake Slack workspace for tests: per-bot clients with the same shape the router gets in production
// (post, replies, react, unreact, permalink, message), all writing to one in-memory message list.
export function createFakeSlack(botUserIds) {
  const messages = []; // { channel, ts, thread_ts?, user, text, as? }
  const reactions = []; // { channel, ts, name, by, removed? }
  let clock = 1000;
  const nextTs = () => `${clock++}.000100`;
  const client = (agent) => ({
    async post(channel, text, thread_ts) {
      const m = { channel, ts: nextTs(), user: botUserIds[agent], as: agent, text, ...(thread_ts ? { thread_ts } : {}) };
      messages.push(m);
      return { ok: true, ts: m.ts };
    },
    async replies(channel, ts, limit = 200, oldest) {
      return messages.filter((m) => m.channel === channel && (m.ts === ts || m.thread_ts === ts) && (!oldest || Number(m.ts) > Number(oldest))).slice(0, limit);
    },
    async react(channel, ts, name) { reactions.push({ channel, ts, name, by: agent }); },
    async unreact(channel, ts, name) { const r = reactions.find((x) => x.channel === channel && x.ts === ts && x.name === name && x.by === agent && !x.removed); if (r) r.removed = true; },
    async permalink(channel, ts) { return `https://example.slack.com/archives/${channel}/p${String(ts).replace('.', '')}`; },
    async message(channel, ts) { return messages.find((m) => m.channel === channel && m.ts === ts); },
  });
  const clients = Object.fromEntries(Object.keys(botUserIds).map((a) => [a, client(a)]));
  return {
    clients, messages, reactions,
    /** A human writes in Slack: returns the event the socket would deliver. */
    human(user, channel, text, { thread_ts, channel_type = 'channel' } = {}) {
      const m = { channel, ts: nextTs(), user, text, channel_type, ...(thread_ts ? { thread_ts } : {}) };
      messages.push(m);
      return { type: 'message', ...m };
    },
    /** The event Slack delivers for a message a bot posted (used to drive bot → bot hand-offs). */
    eventFor(m) { return { type: 'message', channel: m.channel, ts: m.ts, thread_ts: m.thread_ts, user: m.user, bot_id: `B${m.as}`, text: m.text }; },
    live(reactionName) { return reactions.filter((r) => r.name === reactionName && !r.removed); },
  };
}
