// Decision markers in an agent's reply (the office charter, .clack/charter.md):
//   🔴 [category] line  → a real decision for the owner. `🔴! [..]` = urgent. Queued and posted to the decisions channel.
//                         A 🔴 without a known category tag is not a decision: the 🔴 is dropped and nobody is pinged.
//   🟠 line             → a reversible call the lead agent makes; the owner can veto.
//   [DIGEST] line       → removed from the reply, appended to today's digest file.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const DEFAULT_CATEGORIES = ['money', 'client', 'access', 'legal', 'irreversible'];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DIG = /^\s*\[DIGEST\]\s*(.+)$/gm;
const ORANGE = /^\s*🟠\s*(.+)$/gm;

export function parseReply(text = '', categories = DEFAULT_CATEGORIES) {
  const CRIT = new RegExp(`^[ \\t]*(?:(?:<@\\w+>|@owner)[ \\t]*)*🔴(!?)[ \\t]*\\[(${categories.map(esc).join('|')})\\][ \\t]*(.*)$`, 'gim');
  const digest = [...text.matchAll(DIG)].map((m) => m[1].trim()).filter(Boolean);
  const orange = [...text.matchAll(ORANGE)].map((m) => m[1].trim()).filter(Boolean);
  let body = text.replace(DIG, '').replace(/\n{3,}/g, '\n\n').trim();
  const decisions = [...body.matchAll(CRIT)].map((m) => ({ urgent: m[1] === '!', category: m[2].toLowerCase(), line: m[3].trim() }));
  const untagged = !decisions.length && /^[ \t]*(?:<@\w+>[ \t]*)*🔴/m.test(body);
  if (untagged) body = body.replace(/^([ \t]*(?:<@\w+>[ \t]*)*)🔴!?[ \t]*/gm, '$1');
  return { critical: decisions.length > 0, urgent: decisions.some((d) => d.urgent), decisions, untagged, digest, orange, body };
}

/** Not a decision → no ping: drop the owner's mention (raw ids or @owner). */
export function stripOwnerMention(body, ownerIds = []) {
  let s = body;
  for (const id of ownerIds) s = s.split(`<@${id}>`).join('');
  return s.replace(/(^|\s)@owner\b[,:]?/gi, '$1').replace(/ {2,}/g, ' ').trim();
}

export function ensureOwnerMention(body, ownerId) {
  if (!ownerId) return body;
  const tag = `<@${ownerId}>`;
  return body.includes(tag) ? body : `${tag} ${body}`;
}

export const queueFile = (stateDir) => path.join(stateDir, 'decisions', 'pending.jsonl');
export const itemId = (d) => createHash('sha256').update([d.at, d.agent, d.channel || '', d.threadTs || '', d.category, d.line].join('|')).digest('hex').slice(0, 12);

export function queueDecisions(stateDir, { agent, channel, threadTs, decisions }) {
  if (!decisions.length) return [];
  const f = queueFile(stateDir);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const at = new Date().toISOString();
  const rows = decisions.map((d) => { const row = { at, agent, channel, threadTs, ...d }; return { ...row, id: itemId(row) }; });
  fs.appendFileSync(f, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  return rows;
}

export function readQueue(stateDir) {
  const f = queueFile(stateDir);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

const day = (d, timeZone) => d.toLocaleDateString('sv-SE', { timeZone });
export const digestFile = (stateDir, { day: d = new Date(), timeZone = 'UTC' } = {}) => path.join(stateDir, 'digest', `${day(d, timeZone)}.md`);

export function appendDigest(stateDir, { agent, channel, lines }, { timeZone = 'UTC', now = new Date() } = {}) {
  if (!lines.length) return null;
  const f = digestFile(stateDir, { day: now, timeZone });
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const t = now.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  fs.appendFileSync(f, lines.map((l) => `- ${t} @${agent} #${channel}: ${l}\n`).join(''));
  return f;
}

export function readDigest(stateDir, opts) {
  const f = digestFile(stateDir, opts);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
}
