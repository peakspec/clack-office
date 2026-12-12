// Gate + anti-loop rules. Pure functions over small state objects, so they are easy to test.

/** Who sent it: 'self' (this bot), 'bot' (another office bot), 'human' (allowlisted), 'other' (dropped). */
export function classifySender(ev, { botUserIds, selfUserId, allowedHumans }) {
  const uid = ev.user || ev.bot_profile?.user_id;
  if (uid && uid === selfUserId) return 'self';
  const bots = Object.values(botUserIds);
  if (ev.bot_id || ev.subtype === 'bot_message') return uid && bots.includes(uid) ? 'bot' : 'other';
  if (uid && bots.includes(uid)) return 'bot';
  if (uid && allowedHumans.includes(uid)) return 'human';
  return 'other';
}

/**
 * Hop = depth of the bot chain, not the number of bots. A human message is depth 0; a bot reply written in a run
 * triggered by a depth-d message is depth d+1; every mention inside one message shares that message's depth.
 * A bot message at depth >= maxHops triggers no run. state: Map threadKey -> { escalated }.
 * Returns 'run' | 'escalate' (post one "paused" note) | 'drop'.
 */
export function hopDecision(state, threadKey, sender, depth, maxHops) {
  const h = state.get(threadKey) || { escalated: false };
  if (sender === 'human') { state.set(threadKey, { escalated: false }); return 'run'; }
  if (sender !== 'bot') return 'drop';
  if (depth >= maxHops) {
    if (h.escalated) return 'drop';
    state.set(threadKey, { ...h, escalated: true });
    return 'escalate';
  }
  return 'run';
}

/** Slack mention tokens in a message text. */
export function mentionedUserIds(text = '') {
  return [...text.matchAll(/<@([A-Z0-9]+)>/g)].map((m) => m[1]);
}

/** Agents write "@academic" / "@owner"; turn known names into real Slack mentions. */
export function linkMentions(text, nameToId) {
  return text.replace(/(^|[\s(])@([a-z][a-z0-9_-]*)\b/gi, (all, pre, name) => {
    const id = nameToId[name.toLowerCase()];
    return id ? `${pre}<@${id}>` : all;
  });
}
