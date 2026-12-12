// `create-clack-office <dir>` / `clack init <dir>`: a new project with the example office, .env.example and .gitignore.
import fs from 'node:fs';
import path from 'node:path';
import { readOffice } from './build/office.mjs';
import { envKey } from './config.mjs';

export const TEMPLATE_DIR = new URL('../template/', import.meta.url).pathname;

export function scaffold(target, { templateDir = TEMPLATE_DIR } = {}) {
  const dir = path.resolve(target);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty`);
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(templateDir, 'office'), path.join(dir, 'office'), { recursive: true });
  fs.copyFileSync(path.join(templateDir, 'gitignore'), path.join(dir, '.gitignore'));
  const office = readOffice(path.join(dir, 'office'));
  const tokens = office.agents.map((a) => `SLACK_BOT_TOKEN_${envKey(a.name)}=\nSLACK_APP_TOKEN_${envKey(a.name)}=\n`).join('');
  fs.writeFileSync(path.join(dir, '.env.example'), fs.readFileSync(path.join(templateDir, 'env.example'), 'utf8').replace('__TOKENS__', tokens));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: path.basename(dir).toLowerCase().replace(/[^a-z0-9-]/g, '-'), private: true, type: 'module', scripts: { build: 'clack build', doctor: 'clack doctor', start: 'clack start' }, dependencies: { 'clack-office': process.env.CLACK_DEP || 'github:peakspec/clack-office' } }, null, 2) + '\n');
  return { dir, agents: office.agents.map((a) => a.name) };
}
