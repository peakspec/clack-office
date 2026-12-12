// .clack/routing.yaml → lookup by Slack channel id. Rows name channels; ids come from the row or from Slack at start.
import fs from 'node:fs';
import YAML from 'yaml';

/** Parse routing.yaml. Returns the whole document ({ office, lead, owner_label, decisions_channel, agents, channels }). */
export function readRouting(file) {
  const doc = YAML.parse(fs.readFileSync(file, 'utf8')) || {};
  return { agents: [], channels: [], ...doc };
}

/** Rows keyed by channel id. idsByName: { "line-english": "C123" } from Slack; a row's own channel_id wins. */
export function indexRouting(doc, idsByName = {}) {
  const byId = new Map();
  for (const row of doc.channels || []) {
    const id = row.channel_id || idsByName[row.channel];
    if (id) byId.set(id, { ...row, channel_id: id });
  }
  return byId;
}

/**
 * Which agent handles this event? Returns { agent, reason } or null.
 *   kind: 'mention' (app_mention on receiverAgent's socket), 'dm' (message.im to receiverAgent),
 *         'channel' (plain channel message, seen on the lead agent's socket only)
 */
export function resolveAgent({ kind, receiverAgent, row, mentionsBot, lead }) {
  if (kind === 'mention') return { agent: receiverAgent, reason: 'mention' };
  if (kind === 'dm') return { agent: receiverAgent, reason: 'dm' };
  if (kind === 'channel') {
    if (mentionsBot) return null; // the mentioned bot gets it via app_mention
    if (!row) return null;        // channel not in routing.yaml: stay silent
    return { agent: row.dri || lead, reason: 'dri' };
  }
  return null;
}
