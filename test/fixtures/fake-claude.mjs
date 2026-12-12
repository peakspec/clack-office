#!/usr/bin/env node
// Stands in for `claude -p ... --output-format stream-json` in tests: reads the prompt on stdin and prints a
// stream-json run whose answer names the agent, the session flag and the prompt's last line.
// FAKE_CLAUDE_LOG=<file> appends the argv as one JSON line per run.
import fs from 'node:fs';
const argv = process.argv.slice(2);
const val = (f) => argv[argv.indexOf(f) + 1];
let prompt = '';
for await (const c of process.stdin) prompt += c;
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv, cwd: process.cwd(), prompt }) + '\n');
const agent = val('--agent').split(':')[0];
const pluginOk = fs.existsSync(`${val('--plugin-dir')}/agents/${agent}.md`) && fs.existsSync(`${val('--plugin-dir')}/.claude-plugin/plugin.json`);
const session = argv.includes('--resume') ? `resume ${val('--resume')}` : `new ${val('--session-id')}`;
const last = prompt.trim().split('\n').at(-1);
const text = `@${agent} here (${session}, plugin ${pluginOk ? 'ok' : 'MISSING'}). You said: ${last}\n[DIGEST] answered a test message`;
const out = [
  { type: 'system', subtype: 'init', session_id: val('--session-id') || val('--resume') },
  { type: 'assistant', message: { content: [{ type: 'text', text }] } },
  { type: 'result', result: text, is_error: false },
];
process.stdout.write(out.map((j) => JSON.stringify(j)).join('\n') + '\n');
