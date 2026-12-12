#!/usr/bin/env node
// Leak gate: scan every tracked file AND the full git history (patches, messages, author/committer) for things that
// must never be public: Slack ids and tokens, emails, phone numbers, home-directory paths, and private words.
//   node scripts/leak-check.mjs [--words <file>]      extra words: one per line, or CLACK_LEAK_WORDS="a,b"
// Exit 0 = clean, 1 = findings (printed with the value partly masked).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const args = process.argv.slice(2);
const wordsFile = args.includes('--words') ? args[args.indexOf('--words') + 1] : process.env.CLACK_LEAK_WORDS_FILE;
const words = [
  ...(wordsFile ? fs.readFileSync(wordsFile, 'utf8').split('\n') : []),
  ...(process.env.CLACK_LEAK_WORDS || '').split(','),
].map((w) => w.trim()).filter((w) => w && !w.startsWith('#'));

const EMAIL_OK = [/^noreply@anthropic\.com$/i, /@users\.noreply\.github\.com$/i, /@example\.(com|org)$/i];
const RULES = [
  { name: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{8,}/g },
  { name: 'slack-app-token', re: /\bxapp-\d-[A-Za-z0-9-]{8,}/g },
  { name: 'slack-webhook', re: /hooks\.slack\.com\/services\/[A-Z0-9/]+/gi },
  // Real Slack ids carry several digits (U0ABC12DEF3); test fixtures use letters only.
  { name: 'slack-id', re: /\b[UCDGWTB](?=[A-Z0-9]{8,11}\b)(?=(?:[A-Z]*\d){3})[A-Z0-9]{8,11}\b/g },
  { name: 'api-key', re: /\b(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16})/g },
  { name: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, ok: (m) => EMAIL_OK.some((r) => r.test(m)) },
  { name: 'phone', re: /(?:\+62|\b62|\b08)[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,5}\b|\+\d{1,3}[\s-]?\d{3}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g },
  { name: 'home-path', re: /\/(?:home|Users)\/[a-z][\w.-]*\//g, ok: (m) => /\/(?:home|Users)\/(?:runner|user|me|you)\//.test(m) },
  ...words.map((w) => ({ name: `word:${w.slice(0, 2)}…`, re: new RegExp(`(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi') })),
];

const mask = (s) => (s.length <= 4 ? '****' : `${s.slice(0, 2)}${'*'.repeat(Math.min(s.length - 4, 12))}${s.slice(-2)}`);
const findings = [];
function scan(where, text) {
  text.split('\n').forEach((line, i) => {
    for (const r of RULES) for (const m of line.matchAll(r.re)) if (!r.ok?.(m[0])) findings.push(`${where}:${i + 1}  ${r.name}  ${mask(m[0])}`);
  });
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 30 });
const SELF = 'scripts/leak-check.mjs';
for (const f of git('ls-files', '-z').split('\0').filter(Boolean)) {
  if (f === 'package-lock.json' || !fs.existsSync(f)) continue;
  const buf = fs.readFileSync(f);
  if (buf.includes(0)) continue; // binary
  scan(f, f === SELF ? buf.toString('utf8').replace(/^const RULES[\s\S]*?^\];$/m, '') : buf.toString('utf8'));
}
// Full history: every commit's metadata, message and patch (lockfile and this script's rule table excluded).
const log = git('log', '--all', '-p', '--format=COMMIT %H%nAuthor: %an <%ae>%nCommitter: %cn <%ce>%n%B', '--', '.', ':(exclude)package-lock.json', `:(exclude)${SELF}`);
scan('history', log);

const uniq = [...new Set(findings)];
if (uniq.length) {
  console.error(`✘ leak check: ${uniq.length} finding(s)\n${uniq.slice(0, 200).join('\n')}`);
  process.exit(1);
}
console.log(`✔ leak check clean (${RULES.length} rules incl. ${words.length} private words; files + full history)`);
