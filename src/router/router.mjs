// Core: Slack event → which agent → queued headless Claude Code run → reply in the thread as that bot.
// No Slack SDK here: the caller injects `clients` (one small client per bot), so tests use a fake Slack.
import { resolveAgent } from './routing.mjs';
import { classifySender, hopDecision, mentionedUserIds, linkMentions } from './rules.mjs';
import { threadLog } from './sessions.mjs';
import { parseReply, ensureOwnerMention, stripOwnerMention, appendDigest, queueDecisions, DEFAULT_CATEGORIES } from './autonomy.mjs';

const TIMEOUT_NOTE = /\n*\(run hit the time limit[^)]*\)\s*$/;

/**
 * cfg:     { stateDir, maxBotHops, threadContextMessages, humans[], humanNames{uid:name}, owner, decisionsChannelId,
 *            autoContinueMax, runTimeoutMs, timeZone, workdir }
 * office:  { name, lead, owner_label, agents: [{ name, role }], categories[], charter }   (from .clack/routing.yaml)
 * routing: Map channelId → row { channel, channel_id, dri, members[], line?, stages?, workdir? }
 * botUserIds: { agent: slackUserId };  clients: { agent: { post, replies, react, unreact, permalink, message } }
 * run(opts, cfg) → { ok, text, timedOut? }
 */
export function createRouter({ cfg, office, routing, botUserIds, clients, sessions, queue, run, log = console }) {
  const hops = new Map();          // threadKey -> { escalated }
  const depths = new Map();        // "<channel>:<ts>" of a bot message -> chain depth (see rules.hopDecision)
  const threadDepth = new Map();   // threadKey -> deepest bot message seen (fallback if a ts isn't recorded yet)
  const humans = cfg.humans || [];
  const owner = cfg.owner || humans[0] || null;
  const ownerLabel = office.owner_label || 'Owner';
  const lead = office.lead || Object.keys(botUserIds)[0];
  const categories = office.categories?.length ? office.categories : DEFAULT_CATEGORIES;
  const humanLabel = (uid) => cfg.humanNames?.[uid] || (uid && uid === owner ? ownerLabel : uid);
  const nameToId = { ...botUserIds, ...(owner ? { owner } : {}) };
  const agentByBotId = Object.fromEntries(Object.entries(botUserIds).map(([a, id]) => [id, a]));
  const say = (agent, channel, text, threadTs) => clients[agent].post(channel, text, threadTs);

  const recordDepth = (channel, threadTs, ts, d) => {
    if (!ts) return;
    depths.set(`${channel}:${ts}`, d);
    const k = `${channel}:${threadTs || ts}`;
    threadDepth.set(k, Math.max(threadDepth.get(k) || 0, d));
  };
  async function depthOf(channel, threadTs, ts) {
    // A bot's own message event can arrive before chat.postMessage returns its ts: wait briefly.
    for (let i = 0; i < (cfg.depthWaitMs ?? 3000) / 100; i++) {
      if (depths.has(`${channel}:${ts}`)) return depths.get(`${channel}:${ts}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    return threadDepth.get(`${channel}:${threadTs}`) ?? 1;
  }

  function systemPrompt(agent, row, channelName) {
    const me = office.agents?.find((a) => a.name === agent);
    const team = (office.agents || []).filter((a) => a.name !== agent).map((a) => `@${a.name} (${a.role || 'agent'})`).join(', ');
    const stages = (row?.stages || []).map((s) => `${s.stage} → @${s.owner}`).join('; ');
    return [
      `You are @${agent}${me?.role ? `, ${me.role},` : ''} in the Slack office of ${office.office || office.name || 'this company'}. ${ownerLabel} is the human owner.`,
      row ? `Channel #${row.channel}${row.line ? ` (business line: ${row.line})` : ''}. DRI of this channel: @${row.dri || lead}.` : `Channel: ${channelName || 'DM'}.`,
      stages ? `Process stages here and their owners: ${stages}.` : '',
      'Your reply is posted straight into the Slack thread: keep it short, use Slack mrkdwn.',
      team ? `Teammates: ${team}. Need one of them? Write @name. One agent mention per message, unless you deliberately split work in parallel (then say who does what). Do not mention back the agent that just handed off to you unless asked. A bot-to-bot chain stops after ${cfg.maxBotHops} hand-offs.` : '',
      `Decisions (charter): a real decision for ${ownerLabel} (${categories.join(', ')}) → one line "🔴 [category] <options + your recommendation + what happens if nobody answers>", and wait. Urgent (deadline < 4 h) → "🔴! [category] …". A 🔴 without a category tag is not a decision. A reversible call that is not money or legal → one line "🟠 <options + recommendation>"; @${lead} decides. Something you already did that ${ownerLabel} should know → "[DIGEST] <what + link>" (it goes to the daily digest, not the thread). Never mention @owner for an FYI.`,
      office.charter ? `=== Office charter ===\n${office.charter.trim()}\n=== end charter ===` : '',
    ].filter(Boolean).join('\n');
  }

  // New session: the whole thread so far. Resumed session: only what was posted since this agent's last turn
  // (lastSeenTs), minus its own messages, so a resumed agent never answers from a stale picture of the thread.
  const fmt = (m) => `${agentByBotId[m.user] ? '@' + agentByBotId[m.user] : humanLabel(m.user)}: ${m.text}`;
  async function threadContext(agent, channel, threadTs, isNewSession, tsList, session) {
    const skip = new Set(tsList); // the message(s) this turn answers are already in the prompt
    if (skip.size === 1 && skip.has(threadTs)) return null;
    try {
      if (isNewSession) {
        // replies() is oldest-first: keep the root + the latest messages so long threads keep their tail.
        const msgs = (await clients[agent].replies(channel, threadTs, 200)).filter((m) => !skip.has(m.ts));
        const n = cfg.threadContextMessages;
        const keep = msgs.length > n ? [msgs[0], ...msgs.slice(-(n - 1))] : msgs;
        return keep.length ? { label: 'Thread so far', text: keep.map(fmt).join('\n') } : null;
      }
      const since = session?.lastSeenTs || (session?.created ? String(Date.parse(session.created) / 1000) : null);
      if (!since) return null;
      const own = botUserIds[agent];
      const msgs = await clients[agent].replies(channel, threadTs, 200, since);
      const fresh = msgs.filter((m) => Number(m.ts) > Number(since) && !skip.has(m.ts) && m.user !== own);
      return fresh.length ? { label: 'New in the thread since your last turn', text: fresh.slice(-cfg.threadContextMessages).map(fmt).join('\n') } : null;
    } catch { return null; }
  }

  // Charter levels: a tagged 🔴 is queued and posted to the decisions channel. Urgent (🔴!) or the owner is in the thread
  // → mention the owner now; otherwise the owner's mention is removed. 🟠 → over to the lead agent. [DIGEST] → digest file.
  function planAutonomy(agent, text, { fromOwner = false } = {}) {
    const { critical, urgent, decisions, untagged, digest, orange, body } = parseReply(text || '', categories);
    const digestLines = untagged ? [...digest, '(🔴 without a category tag: not counted as a decision, nobody pinged)'] : digest;
    let reply = body || (digest.length ? '✓ logged in the daily digest' : '(empty reply)');
    reply = linkMentions(reply, nameToId);
    if (critical && (urgent || fromOwner)) reply = ensureOwnerMention(reply, owner);
    else reply = stripOwnerMention(reply, [owner].filter(Boolean));
    if (critical && cfg.decisionsChannelId) reply += `\n_(logged in the decisions channel for ${ownerLabel})_`;
    if (orange.length && agent !== lead && botUserIds[lead]) reply += `\n_🟠 over to <@${botUserIds[lead]}> to decide._`;
    return { critical, urgent, decisions, digest, digestLines, orange, reply };
  }

  async function applyAutonomy(agent, row, channel, threadTs, plan) {
    appendDigest(cfg.stateDir, { agent, channel: row?.channel || channel, lines: plan.digestLines }, { timeZone: cfg.timeZone });
    if (!plan.critical) return;
    const queued = queueDecisions(cfg.stateDir, { agent, channel, threadTs, decisions: plan.decisions });
    if (!cfg.decisionsChannelId) return;
    const link = await clients[agent].permalink?.(channel, threadTs).catch(() => null);
    for (const d of queued) {
      const ping = d.urgent && owner ? `<@${owner}> ` : '';
      const text = `${ping}🔴${d.urgent ? '!' : ''} [${d.category}] ${d.line}\n_from @${agent}${link ? ` · <${link}|thread>` : ` · <#${channel}>`}_`;
      await (clients[agent] || clients[lead]).post(cfg.decisionsChannelId, text).catch((e) => log.warn?.(`[clack] decisions post failed: ${e.message}`));
    }
  }

  // 👀 on the triggering message now, swapped for ✅ once the reply is posted. One run at a time per session (thread +
  // agent): messages that arrive while a run is going are held and sent together as the next turn.
  const inflight = new Map(); // session key -> held jobs
  async function dispatch(job) {
    const key = sessions.key(job.channel, job.threadTs, job.agent);
    const held = inflight.get(key);
    if (held) {
      held.push(job);
      threadLog(cfg.stateDir, job.channel, job.threadTs, `HOLD -> ${job.agent} ${job.senderLabel}: ${job.text.slice(0, 300)}`);
      if (job.seen) await clients[job.agent].react?.(job.channel, job.ts, 'eyes');
      return { ok: true, held: true };
    }
    inflight.set(key, []);
    try {
      let res = await runTurn(key, [job]);
      for (let next = inflight.get(key); next.length; next = inflight.get(key)) {
        inflight.set(key, []);
        res = await runTurn(key, next);
      }
      return res;
    } finally {
      inflight.delete(key);
    }
  }

  // A timed-out run posts its partial answer and resumes the same session with "continue", up to autoContinueMax times.
  async function runContinuing(opts, { agent, channel, threadTs }) {
    const maxC = cfg.autoContinueMax ?? 2;
    let res = await run(opts, cfg);
    for (let n = 1; res.timedOut && n <= maxC; n++) {
      threadLog(cfg.stateDir, channel, threadTs, `AUTO-CONTINUE ${agent} ${n}/${maxC}`);
      const partial = String(res.text || '').replace(TIMEOUT_NOTE, '').trim();
      await say(agent, channel, `${partial ? partial + '\n\n' : ''}_(run hit the time limit, continuing automatically ${n}/${maxC})_`, threadTs);
      res = await run({ ...opts, isNew: false, prompt: 'Continue where you stopped (the previous run hit the time limit). Same task, don\'t redo finished work.' }, cfg);
    }
    return res;
  }

  async function runTurn(key, jobs) {
    const { agent, channel, threadTs, row, channelName } = jobs[0];
    const last = jobs[jobs.length - 1];
    const depth = Math.max(...jobs.map((j) => j.depth || 0));
    const { sessionId, isNew } = sessions.open(key, { agent, channel, threadTs });
    const ctx = await threadContext(agent, channel, threadTs, isNew, jobs.map((j) => j.ts), isNew ? null : sessions.get(key));
    const prompt = (ctx ? `${ctx.label}:\n${ctx.text}\n\n` : '') + jobs.map((j) => `${j.senderLabel}: ${j.text}`).join('\n\n');
    sessions.touch(key, { lastSeenTs: last.ts });
    threadLog(cfg.stateDir, channel, threadTs, `IN  -> ${agent} (${isNew ? 'new' : 'resume'} ${sessionId})${jobs.length > 1 ? ` [${jobs.length} merged]` : ''} ${jobs.map((j) => `${j.senderLabel}: ${j.text}`).join(' | ').slice(0, 500)}`);
    if (jobs.length === 1 && jobs[0].seen) await clients[agent].react?.(channel, jobs[0].ts, 'eyes'); // held ones got 👀 on arrival
    return queue.push(async () => {
      const runOpts = { agent, sessionId, isNew, workdir: row?.workdir, systemPrompt: systemPrompt(agent, row, channelName), prompt };
      const res = await runContinuing(runOpts, { agent, channel, threadTs });
      const plan = planAutonomy(agent, res.text, { fromOwner: jobs.some((j) => j.fromOwner) });
      threadLog(cfg.stateDir, channel, threadTs, `OUT <- ${agent} ok=${res.ok} critical=${plan.critical} digest=${plan.digest.length} ${plan.reply.slice(0, 500)}`);
      const posted = await say(agent, channel, plan.reply, threadTs);
      recordDepth(channel, threadTs, posted?.ts, depth + 1);
      await applyAutonomy(agent, row, channel, threadTs, plan);
      for (const j of jobs.filter((x) => x.seen)) { await clients[agent].unreact?.(channel, j.ts, 'eyes'); await clients[agent].react?.(channel, j.ts, 'white_check_mark'); }
      return { ...res, critical: plan.critical, digest: plan.digest, reply: plan.reply };
    });
  }

  /** kind: 'mention' | 'dm' | 'channel';  receiverAgent: whose socket got the event. */
  async function onMessage(receiverAgent, kind, ev) {
    if (ev.subtype && !['bot_message', 'thread_broadcast', 'file_share'].includes(ev.subtype)) return { skipped: 'subtype' };
    const sender = classifySender(ev, { botUserIds, selfUserId: botUserIds[receiverAgent], allowedHumans: humans });
    if (sender === 'self') return { skipped: 'self' };
    if (sender === 'other') return { skipped: 'not-allowed' };
    if (kind === 'channel' && sender === 'bot') return { skipped: 'bot-unmentioned' }; // bot → bot only via mention
    const threadTs = ev.thread_ts || ev.ts;
    const botIds = Object.values(botUserIds);
    const mentionsBot = mentionedUserIds(ev.text).some((id) => botIds.includes(id));
    const row = routing.get(ev.channel);
    const target = resolveAgent({ kind, receiverAgent, row, mentionsBot, lead });
    if (!target) return { skipped: 'no-route' };
    if (!clients[target.agent]) return { skipped: `no-token:${target.agent}` };
    const threadKey = `${ev.channel}:${threadTs}`;
    const depth = sender === 'bot' ? await depthOf(ev.channel, threadTs, ev.ts) : 0;
    const hop = hopDecision(hops, threadKey, sender, depth, cfg.maxBotHops);
    if (hop === 'drop') return { skipped: 'hops' };
    if (hop === 'escalate') {
      const ping = owner ? `<@${owner}> ` : '';
      await say(target.agent, ev.channel, `🔴! [irreversible] ${ping}${cfg.maxBotHops} bot-to-bot hand-offs in this thread, the bots are paused. Reply here to continue.`, threadTs);
      threadLog(cfg.stateDir, ev.channel, threadTs, `HOP limit -> paused (${cfg.maxBotHops})`);
      return { escalated: true };
    }
    const fromUser = ev.user || ev.bot_profile?.user_id;
    const senderLabel = sender === 'bot' ? `@${agentByBotId[fromUser] || 'bot'}` : humanLabel(fromUser);
    const text = (ev.text || '').replace(new RegExp(`<@${botUserIds[target.agent]}>`, 'g'), '').trim();
    const res = await dispatch({ agent: target.agent, channel: ev.channel, threadTs, ts: ev.ts, text, senderLabel, row, fromOwner: sender === 'human' && fromUser === owner, channelName: ev.channel_type === 'im' ? 'DM' : ev.channel, seen: sender === 'human', depth });
    return { ran: target.agent, reason: target.reason, ok: res.ok, depth };
  }

  /** ✅/❌ from an allowlisted human on a bot's message → back to that agent's thread session. */
  async function onReaction(ev) {
    if (!humans.includes(ev.user)) return { skipped: 'not-allowed' };
    const verdict = { white_check_mark: 'APPROVED (✅)', heavy_check_mark: 'APPROVED (✅)', x: 'REJECTED (❌)' }[ev.reaction];
    if (!verdict) return { skipped: 'reaction' };
    const agent = agentByBotId[ev.item_user];
    if (!agent || !clients[agent] || ev.item?.type !== 'message') return { skipped: 'not-bot-msg' };
    const msg = await clients[agent].message?.(ev.item.channel, ev.item.ts).catch(() => null);
    const threadTs = msg?.thread_ts || ev.item.ts;
    hops.set(`${ev.item.channel}:${threadTs}`, { escalated: false });
    const res = await dispatch({ agent, channel: ev.item.channel, threadTs, ts: ev.item.ts, text: `${verdict} on your message: "${(msg?.text || '').slice(0, 300)}"`, senderLabel: humanLabel(ev.user), fromOwner: ev.user === owner, row: routing.get(ev.item.channel) });
    return { ran: agent, reason: 'reaction', ok: res.ok };
  }

  /** Rows for cron posts: "#name" or a raw channel id. */
  function cronRows(channelNames) {
    return [].concat(channelNames).map((n) => {
      if (/^[CDG][A-Z0-9]{6,}$/.test(n)) return routing.get(n) || { channel: n, channel_id: n };
      const row = [...routing.values()].find((r) => r.channel === n.replace(/^#/, ''));
      if (!row) throw new Error(`unknown channel ${n}`);
      return row;
    });
  }

  /** Cron entry (standup, digest): the agent runs once, the same reply goes to every channel as a new top-level post. */
  async function post(agent, channelNames, prompt, threadTs) {
    const rows = cronRows(channelNames);
    if (!clients[agent]) throw new Error(`no token for ${agent}`);
    const row = rows[0];
    const key = sessions.key(row.channel_id, `cron-${Date.now()}`, agent);
    const { sessionId } = sessions.open(key, { agent, channel: row.channel_id, cron: true });
    return queue.push(async () => {
      const res = await run({ agent, sessionId, isNew: true, workdir: row.workdir, systemPrompt: systemPrompt(agent, row), prompt }, cfg);
      const plan = planAutonomy(agent, res.text);
      const posts = [];
      for (const r of rows) {
        const posted = await say(agent, r.channel_id, plan.reply, threadTs);
        recordDepth(r.channel_id, threadTs || null, posted?.ts, 1);
        posts.push({ channel: r.channel_id, ts: posted?.ts || null });
      }
      await applyAutonomy(agent, row, row.channel_id, posts[0]?.ts || threadTs, plan);
      return { ...res, critical: plan.critical, reply: plan.reply, posts };
    });
  }

  return { onMessage, onReaction, post, systemPrompt, cronRows, hops };
}
