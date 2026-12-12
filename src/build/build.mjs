// `clack build`: office/ (3 folders) → .clack/ (agents, Slack manifests, routing, charter, crons).
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { readOffice } from './office.mjs';
import { DEFAULT_CATEGORIES } from '../router/autonomy.mjs';

export const HQ_CHANNEL = 'office-hq';
export const DECISIONS_CHANNEL = 'office-decisions';

const BOT_SCOPES = ['app_mentions:read', 'channels:history', 'channels:read', 'chat:write', 'groups:history', 'groups:read', 'im:history', 'im:read', 'im:write', 'reactions:read', 'reactions:write', 'users:read'];
export const REQUIRED_SCOPES = BOT_SCOPES;

/** Slack app manifest for one bot. Only the lead listens to every channel message (to route unmentioned ones). */
export function manifest(agent, office) {
  const events = ['app_mention', 'message.im', ...(agent.lead ? ['message.channels', 'message.groups', 'reaction_added'] : [])];
  return {
    display_information: {
      name: agent.displayName.slice(0, 35),
      description: `${agent.role || 'AI agent'} at ${office.name} (CLACK office)`.slice(0, 139),
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: agent.name, always_online: true },
    },
    oauth_config: { scopes: { bot: BOT_SCOPES } },
    settings: {
      event_subscriptions: { bot_events: events },
      interactivity: { is_enabled: false },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

/** Channel → DRI rows: one per business line, plus the office HQ and the decisions channel. */
export function routingDoc(office, categories) {
  const all = office.agents.map((a) => a.name);
  const channels = office.lines.map((l) => {
    const proc = office.processes.find((p) => p.line === l.slug);
    const stages = (proc?.stages || []).filter((s) => s.owner);
    const dri = l.dri || stages[0]?.owner || office.lead;
    const extra = office.agents.filter((a) => a.channels.includes(l.channel)).map((a) => a.name);
    const members = [...new Set([office.lead, dri, ...stages.map((s) => s.owner), ...extra])];
    return { channel: l.channel, line: l.name, dri, members, ...(stages.length ? { stages: stages.map(({ stage, owner }) => ({ stage, owner })) } : {}) };
  });
  channels.push({ channel: HQ_CHANNEL, dri: office.lead, members: all });
  // Agents may list extra channels in profile.md; unknown ones become channels with that agent as DRI.
  for (const a of office.agents) for (const c of a.channels) if (!channels.some((r) => r.channel === c)) channels.push({ channel: c, dri: a.name, members: [...new Set([office.lead, a.name])] });
  return {
    office: office.name,
    lead: office.lead,
    owner_label: office.ownerLabel,
    timezone: office.timezone,
    decisions_channel: DECISIONS_CHANNEL,
    categories,
    agents: office.agents.map((a) => ({ name: a.name, display_name: a.displayName, role: a.role, ...(a.lead ? { lead: true } : {}) })),
    channels,
    // Members of the decisions channel: every bot (each one posts its own 🔴 there).
    decisions_members: all,
  };
}

const DEFAULT_CHARTER = `# Decision levels

🔴 **Owner decides.** Money outside the budget, messages to customers outside templates, access and passwords, contracts and legal, anything that can't be undone.
One line: \`🔴 [category] <options + recommendation + what happens if nobody answers>\`, then wait. Deadline < 4 h: \`🔴! [category] …\`.

🟠 **Lead agent decides.** Reversible choices that are not money or legal. One line: \`🟠 <options + recommendation>\`.

🟡 **Do it, then report** with one line \`[DIGEST] <what + link>\`.

⚪ **Just do it.** Research, drafts, notes.
`;

export function charter(office) {
  const categories = [].concat(office.decisions?.data?.categories || DEFAULT_CATEGORIES).map((c) => String(c).toLowerCase());
  const body = office.decisions?.body?.trim() || DEFAULT_CHARTER.trim();
  return { categories, text: `${body}\n\nDecision categories for 🔴: ${categories.map((c) => `[${c}]`).join(' ')}\n` };
}

/** One Claude Code plugin per agent: SOUL.md becomes the agent prompt; profile.md adds role and channels. */
export function agentFiles(agent, office, rows) {
  const owns = rows.filter((r) => r.dri === agent.name).map((r) => `#${r.channel}`);
  const stages = rows.flatMap((r) => (r.stages || []).filter((s) => s.owner === agent.name).map((s) => `${s.stage} (#${r.channel})`));
  const description = `${agent.displayName}: ${agent.role || 'AI agent'} at ${office.name}.`.replace(/\s+/g, ' ');
  const md = [
    '---', `name: ${agent.name}`, `description: ${JSON.stringify(description)}`, '---', '',
    agent.soul.trim(), '',
    '## Your place in the office', '',
    `- Role: ${agent.role || 'agent'}${agent.lead ? ' (lead agent: you take unrouted requests and decide 🟠 calls)' : ''}`,
    owns.length ? `- You are DRI of: ${owns.join(', ')}` : null,
    stages.length ? `- Process stages you own: ${stages.join('; ')}` : null,
    agent.profile ? `- Profile: ${agent.profile.replace(/\n+/g, ' ')}` : null,
    '- Company knowledge (read what you need, cite the file): `office/product/`, `office/process/`, `office/people/`.',
  ].filter((l) => l !== null).join('\n') + '\n';
  return {
    [`.claude-plugin/plugin.json`]: JSON.stringify({ name: agent.name, displayName: agent.displayName, version: '0.1.0', description }, null, 2) + '\n',
    [`agents/${agent.name}.md`]: md,
  };
}

/** crontab lines for the standup and the daily digest, in the office time zone. */
export function crons(office, projectDir) {
  const at = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return `${m || 0} ${h}`; };
  const cd = `cd ${JSON.stringify(projectDir)}`;
  return [
    '# CLACK crons. Install with: crontab -e (paste), or your scheduler of choice.',
    `CRON_TZ=${office.timezone}`,
    ...(office.standup ? [`${at(office.standup)} * * 1-5 ${cd} && npx clack cadence standup >> .clack/state/cron.log 2>&1`] : []),
    ...(office.digest ? [`${at(office.digest)} * * 1-5 ${cd} && npx clack cadence digest >> .clack/state/cron.log 2>&1`] : []),
    '',
  ].join('\n');
}

/** Build everything into outDir. Returns a summary. Old generated agents/manifests are removed first. */
export function build({ projectDir = process.cwd(), officeDir = path.join(projectDir, 'office'), outDir = path.join(projectDir, '.clack') } = {}) {
  const office = readOffice(officeDir);
  const { categories, text: charterText } = charter(office);
  const doc = routingDoc(office, categories);
  for (const sub of ['agents', 'slack']) fs.rmSync(path.join(outDir, sub), { recursive: true, force: true });
  const write = (rel, content) => { const f = path.join(outDir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); return rel; };
  const files = [];
  for (const a of office.agents) {
    for (const [rel, content] of Object.entries(agentFiles(a, office, doc.channels))) files.push(write(path.join('agents', a.name, rel), content));
    files.push(write(path.join('slack', 'manifests', `${a.name}.json`), JSON.stringify(manifest(a, office), null, 2) + '\n'));
  }
  files.push(write('routing.yaml', `# Generated by clack build from office/. Edit office/, not this file.\n${YAML.stringify(doc, { aliasDuplicateObjects: false })}`));
  files.push(write('charter.md', charterText));
  files.push(write('crons.txt', crons(office, path.resolve(projectDir))));
  return { office, routing: doc, files, outDir };
}
