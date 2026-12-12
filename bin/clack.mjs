#!/usr/bin/env node
// clack: build and run a Slack AI office from office/{product,process,people}.
import path from 'node:path';
import fs from 'node:fs';

const HELP = `clack: describe your company in 3 folders, get an AI office in Slack.

Usage:
  clack init <dir>                  new project with an example office (same as npx create-clack-office <dir>)
  clack build                       office/ → .clack/ (agents, Slack app manifests, routing, charter, crons)
  clack doctor [--offline]          check Node, claude, tokens, scopes and channels
  clack start                       run the office (Socket Mode, all bots in one process)
  clack cadence <standup|digest>    the lead agent posts the standup / daily digest in #office-hq
  clack post <agent> <#channel> <prompt>   one-off top-level post by an agent
  clack digest                      print today's [DIGEST] lines

Run inside the project folder (the one with office/ and .env).`;

const [cmd, ...args] = process.argv.slice(2);
const cwd = process.cwd();
const die = (msg) => { console.error(`clack: ${msg}`); process.exit(1); };

try {
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); process.exit(0); }
  if (cmd === '--version' || cmd === '-v') { console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version); process.exit(0); }
  if (cmd === 'init') {
    const { scaffold } = await import('../src/scaffold.mjs');
    if (!args[0]) die('usage: clack init <dir>');
    const { dir, agents } = scaffold(args[0]);
    console.log(`Created ${dir} with the example office (agents: ${agents.join(', ')}).\n\nNext:\n  cd ${path.relative(cwd, dir) || '.'}\n  npm install\n  npx clack build\n  cp .env.example .env   # then add your Slack ids and tokens\n  npx clack doctor && npx clack start`);
  } else if (cmd === 'build') {
    const { build } = await import('../src/build/build.mjs');
    const r = build({ projectDir: cwd });
    console.log(`Built ${r.office.name} → ${path.relative(cwd, r.outDir)}/`);
    for (const f of r.files) console.log(`  ${f}`);
    console.log(`\nSlack setup, once per agent: api.slack.com/apps → Create New App → From a manifest → paste .clack/slack/manifests/<agent>.json,\ninstall it, then add its bot token + app-level token (connections:write) to .env.`);
    console.log(`Channels to create and invite the bots to: ${[...r.routing.channels.map((c) => `#${c.channel}`), `#${r.routing.decisions_channel}`].join(' ')}`);
  } else if (cmd === 'doctor') {
    const { doctor, printChecks } = await import('../src/doctor.mjs');
    process.exit(printChecks(await doctor({ projectDir: cwd, offline: args.includes('--offline') })) ? 1 : 0);
  } else if (cmd === 'start') {
    const { startOffice } = await import('../src/office-runtime.mjs');
    await startOffice({ projectDir: cwd });
  } else if (cmd === 'cadence') {
    const { cadence } = await import('../src/office-runtime.mjs');
    const r = await cadence(args[0], { projectDir: cwd });
    console.log(`posted: ${r.posts.map((p) => `${p.channel} ${p.ts}`).join(', ')}`);
    process.exit(0);
  } else if (cmd === 'post') {
    const [agent, channel, ...prompt] = args;
    if (!agent || !channel || !prompt.length) die('usage: clack post <agent> <#channel> <prompt>');
    const { postOnce } = await import('../src/office-runtime.mjs');
    const r = await postOnce(agent, channel, prompt.join(' '), { projectDir: cwd });
    console.log(`posted: ${r.posts.map((p) => `${p.channel} ${p.ts}`).join(', ')}`);
    process.exit(0);
  } else if (cmd === 'digest') {
    const { loadConfig } = await import('../src/config.mjs');
    const { readDigest } = await import('../src/router/autonomy.mjs');
    const { cfg } = loadConfig({ projectDir: cwd });
    process.stdout.write(readDigest(cfg.stateDir, { timeZone: cfg.timeZone }) || '(no digest lines today)\n');
  } else {
    die(`unknown command "${cmd}"\n\n${HELP}`);
  }
} catch (e) {
  die(e.message);
}
