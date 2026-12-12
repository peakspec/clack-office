// Runtime config: .env in the project dir + .clack/routing.yaml + .clack/charter.md. Every id, name and path comes from here.
import fs from 'node:fs';
import path from 'node:path';
import { readRouting } from './router/routing.mjs';

/** KEY=value lines (# comments, optional quotes). Missing file → {}. */
export function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2').replace(/\s+#.*$/, '');
  }
  return out;
}

export const envKey = (agent) => agent.toUpperCase().replace(/[^A-Z0-9]/g, '_');
export const tokensFor = (agent, env) => ({ bot: env[`SLACK_BOT_TOKEN_${envKey(agent)}`] || '', app: env[`SLACK_APP_TOKEN_${envKey(agent)}`] || '' });

/** "U1:Ana, U2" → { ids: [U1, U2], names: { U1: 'Ana' } } */
export function parseHumans(s = '') {
  const ids = [], names = {};
  for (const part of String(s).split(',').map((x) => x.trim()).filter(Boolean)) {
    const [id, ...name] = part.split(':');
    ids.push(id.trim());
    if (name.length) names[id.trim()] = name.join(':').trim();
  }
  return { ids, names };
}

export function loadConfig({ projectDir = process.cwd(), env: procEnv = process.env } = {}) {
  const env = { ...parseEnvFile(path.join(projectDir, '.env')), ...procEnv };
  const outDir = path.resolve(projectDir, env.CLACK_OUT_DIR || '.clack');
  const routingFile = path.join(outDir, 'routing.yaml');
  const doc = fs.existsSync(routingFile) ? readRouting(routingFile) : null;
  const charterFile = path.join(outDir, 'charter.md');
  const humans = parseHumans(env.CLACK_HUMANS);
  const num = (k, d) => (env[k] !== undefined && env[k] !== '' ? Number(env[k]) : d);
  const cfg = {
    projectDir: path.resolve(projectDir),
    outDir, routingFile,
    agentsDir: path.join(outDir, 'agents'),
    stateDir: path.resolve(projectDir, env.CLACK_STATE_DIR || path.join(outDir, 'state')),
    workdir: path.resolve(projectDir),
    claudeBin: env.CLACK_CLAUDE_BIN || 'claude',
    model: env.CLACK_MODEL || '',
    effort: env.CLACK_EFFORT || '',
    permissionMode: env.CLACK_PERMISSION_MODE || 'acceptEdits',
    skipPermissions: env.CLACK_SKIP_PERMISSIONS === '1',
    maxTurns: num('CLACK_MAX_TURNS', 40),
    maxConcurrent: num('CLACK_MAX_CONCURRENT', 2),
    runTimeoutMs: num('CLACK_RUN_TIMEOUT_MIN', 30) * 60_000,
    autoContinueMax: num('CLACK_AUTO_CONTINUE', 2),
    maxBotHops: num('CLACK_MAX_HOPS', 10),
    threadContextMessages: 20,
    humans: humans.ids,
    humanNames: humans.names,
    owner: env.CLACK_OWNER || humans.ids[0] || null,
    timeZone: env.CLACK_TZ || doc?.timezone || 'UTC',
  };
  const office = doc ? { ...doc, charter: fs.existsSync(charterFile) ? fs.readFileSync(charterFile, 'utf8') : '' } : null;
  return { cfg, office, env };
}
