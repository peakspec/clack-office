// `clack doctor`: is this machine ready to run the office? Every check returns { ok, label, hint? }.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { loadConfig, tokensFor, envKey } from './config.mjs';
import { REQUIRED_SCOPES } from './build/build.mjs';

const pass = (label) => ({ ok: true, label });
const fail = (label, hint) => ({ ok: false, label, hint });
const defaultWhich = (bin) => new Promise((resolve) => execFile(bin, ['--version'], { timeout: 15000 }, (e, out) => resolve(e ? null : String(out).trim())));

/** deps (tests): { which(bin) → version|null, webFor(token) → WebClient-like, nodeVersion } */
export async function doctor({ projectDir = process.cwd(), env = process.env, offline = false, deps = {} } = {}) {
  const { cfg, office, env: fullEnv } = loadConfig({ projectDir, env });
  const which = deps.which || defaultWhich;
  const checks = [];
  const major = Number((deps.nodeVersion || process.versions.node).split('.')[0]);
  checks.push(major >= 20 ? pass(`Node ${deps.nodeVersion || process.versions.node}`) : fail(`Node ${major} is too old`, 'install Node 20 or newer'));
  const claude = await which(cfg.claudeBin);
  checks.push(claude ? pass(`claude on PATH (${claude})`) : fail(`\`${cfg.claudeBin}\` not found`, 'install Claude Code (https://docs.claude.com/claude-code) and log in, or set CLACK_CLAUDE_BIN'));
  if (!office) { checks.push(fail('.clack/ not built', 'run `npx clack build`')); return checks; }
  const officeDir = path.join(projectDir, 'office');
  const newest = (d) => { let t = 0; if (!fs.existsSync(d)) return t; for (const e of fs.readdirSync(d, { withFileTypes: true, recursive: true })) if (e.isFile()) t = Math.max(t, fs.statSync(path.join(e.parentPath || e.path, e.name)).mtimeMs); return t; };
  checks.push(newest(officeDir) > fs.statSync(cfg.routingFile).mtimeMs ? fail('.clack/ is older than office/', 'run `npx clack build` again') : pass(`.clack/ built (${office.agents.length} agents, ${office.channels.length} channels)`));
  checks.push(cfg.humans.length ? pass(`${cfg.humans.length} human(s) allowed, owner ${cfg.owner}`) : fail('CLACK_HUMANS is empty', 'add your Slack member id to .env'));
  const scopesOf = async (web) => { const r = await web.auth.test(); return { userId: r.user_id, scopes: r.response_metadata?.scopes || null }; };
  let leadWeb = null;
  for (const a of office.agents) {
    const t = tokensFor(a.name, fullEnv);
    const k = envKey(a.name);
    if (!t.bot || !t.app) { checks.push(fail(`@${a.name}: tokens missing`, `set SLACK_BOT_TOKEN_${k} and SLACK_APP_TOKEN_${k} in .env (app manifest: .clack/slack/manifests/${a.name}.json)`)); continue; }
    if (!t.bot.startsWith('xoxb') || !t.app.startsWith('xapp')) { checks.push(fail(`@${a.name}: tokens look swapped or wrong`, 'bot token starts with xoxb, app token with xapp')); continue; }
    if (offline) { checks.push(pass(`@${a.name}: tokens present`)); continue; }
    try {
      const web = (deps.webFor || defaultWebFor)(t.bot);
      const { scopes } = await scopesOf(web);
      const missing = scopes ? REQUIRED_SCOPES.filter((s) => !scopes.includes(s)) : [];
      checks.push(missing.length ? fail(`@${a.name}: missing scopes ${missing.join(', ')}`, `update the app from .clack/slack/manifests/${a.name}.json and reinstall it`) : pass(`@${a.name}: token OK${scopes ? ', scopes OK' : ''}`));
      if (a.name === office.lead) leadWeb = web;
    } catch (e) { checks.push(fail(`@${a.name}: Slack rejected the bot token (${e.data?.error || e.message})`, 'copy the Bot User OAuth Token again')); }
  }
  if (leadWeb) {
    const { channelIds } = await import('./router/slack.mjs');
    const ids = await channelIds(leadWeb).catch(() => ({}));
    for (const name of [...office.channels.map((r) => r.channel), office.decisions_channel]) {
      checks.push(ids[name] ? pass(`#${name} exists`) : fail(`#${name} not found (or @${office.lead} can't see it)`, `create #${name} in Slack and /invite @${office.lead}`));
    }
  }
  return checks;
}

async function defaultWebForAsync(token) { const { WebClient } = await import('@slack/web-api'); return new WebClient(token); }
// Small sync wrapper: resolved lazily on first call.
function defaultWebFor(token) { const p = defaultWebForAsync(token); return { auth: { test: async () => (await p).auth.test() }, conversations: { list: async (a) => (await p).conversations.list(a) } }; }

export function printChecks(checks, out = console) {
  for (const c of checks) out.log(`${c.ok ? '✔' : '✘'} ${c.label}${c.ok || !c.hint ? '' : `\n    → ${c.hint}`}`);
  const bad = checks.filter((c) => !c.ok).length;
  out.log(bad ? `\n${bad} problem(s) to fix.` : '\nAll good. Start the office with: npx clack start');
  return bad;
}
