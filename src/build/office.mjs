// Read the 3 folders (product / process / people) into one plain object. Pure: no Slack, no Claude.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export class OfficeError extends Error {}

/** "---\nyaml\n---\nbody" → { data, body }. No frontmatter → { data: {}, body: text }. */
export function frontmatter(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: String(text) };
  return { data: YAML.parse(m[1]) || {}, body: m[2] };
}

export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60);
const read = (f) => frontmatter(fs.readFileSync(f, 'utf8'));
const mdFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort() : []);

/** Stages in a process file: "## Name" headings, each with an "Owner: @agent" line. */
export function parseStages(body) {
  const stages = [];
  let cur = null;
  for (const line of body.split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { cur = { stage: h[1], owner: null }; stages.push(cur); continue; }
    const o = cur && !cur.owner && line.match(/^\s*owner:\s*@?([a-z][a-z0-9_-]*)/i);
    if (o) cur.owner = o[1].toLowerCase();
  }
  return stages;
}

export function readOffice(officeDir) {
  if (!fs.existsSync(officeDir)) throw new OfficeError(`no office folder at ${officeDir} (run: npx create-clack-office <name>)`);
  const dir = (n) => path.join(officeDir, n);
  for (const n of ['product', 'process', 'people']) if (!fs.existsSync(dir(n))) throw new OfficeError(`missing folder ${n}/ in ${officeDir}`);

  // product/README.md: the company. Other product/*.md: one business line each.
  const company = fs.existsSync(path.join(dir('product'), 'README.md')) ? read(path.join(dir('product'), 'README.md')) : { data: {}, body: '' };
  const lines = mdFiles(dir('product')).filter((f) => f.toLowerCase() !== 'readme.md').map((f) => {
    const { data, body } = read(path.join(dir('product'), f));
    const slug = slugify(data.slug || f.replace(/\.md$/, ''));
    return { slug, name: data.name || slug, dri: data.dri ? String(data.dri).replace(/^@/, '').toLowerCase() : null, channel: data.channel || `line-${slug}`, file: `product/${f}`, body };
  });

  // process/*.md: stages per line (frontmatter `line:` or same file name); decisions.md = the charter.
  const processes = mdFiles(dir('process')).filter((f) => f !== 'decisions.md').map((f) => {
    const { data, body } = read(path.join(dir('process'), f));
    return { line: slugify(data.line || f.replace(/\.md$/, '')), file: `process/${f}`, stages: parseStages(body) };
  });
  const decisionsFile = path.join(dir('process'), 'decisions.md');
  const decisions = fs.existsSync(decisionsFile) ? read(decisionsFile) : null;

  // people/<agent>/{SOUL.md, profile.md}: one AI agent each. Other files in people/ are team notes.
  const agents = fs.readdirSync(dir('people'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().map((folder) => {
    const p = path.join(dir('people'), folder);
    const soulFile = path.join(p, 'SOUL.md');
    if (!fs.existsSync(soulFile)) throw new OfficeError(`people/${folder}/ has no SOUL.md`);
    const profile = fs.existsSync(path.join(p, 'profile.md')) ? read(path.join(p, 'profile.md')) : { data: {}, body: '' };
    const name = slugify(profile.data.name || folder);
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new OfficeError(`people/${folder}: agent name "${name}" must start with a letter (a-z, 0-9, -)`);
    return {
      name, folder,
      displayName: profile.data.display_name || name,
      role: profile.data.role || '',
      lead: profile.data.lead === true,
      channels: [].concat(profile.data.channels || []).map(String),
      soul: fs.readFileSync(soulFile, 'utf8'),
      profile: profile.body.trim(),
    };
  });
  if (!agents.length) throw new OfficeError('people/ has no agents (one folder per agent, each with a SOUL.md)');
  const names = new Set();
  for (const a of agents) { if (names.has(a.name)) throw new OfficeError(`two agents are named "${a.name}"`); names.add(a.name); }
  const leads = agents.filter((a) => a.lead);
  if (leads.length > 1) throw new OfficeError(`only one agent can be lead (now: ${leads.map((a) => a.name).join(', ')})`);
  const known = (who, where) => { if (who && !names.has(who)) throw new OfficeError(`${where} names @${who}, but people/ has no such agent`); };
  for (const l of lines) known(l.dri, l.file);
  for (const p of processes) for (const s of p.stages) known(s.owner, `${p.file} (stage "${s.stage}")`);

  return {
    dir: officeDir,
    name: company.data.name || path.basename(path.dirname(path.resolve(officeDir))),
    ownerLabel: company.data.owner_label || 'Owner',
    timezone: company.data.timezone || 'UTC',
    standup: company.data.standup ?? '08:30',
    digest: company.data.digest ?? '17:00',
    about: company.body.trim(),
    lines, processes, decisions, agents,
    lead: (leads[0] || agents[0]).name,
  };
}
