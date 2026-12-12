#!/usr/bin/env node
// npx create-clack-office <dir>: a new CLACK project with an example office. The template ships with clack-office.
import path from 'node:path';
import { scaffold } from 'clack-office/scaffold';

const target = process.argv[2];
if (!target || target.startsWith('-')) {
  console.log('Usage: npx create-clack-office <dir>\n\nMakes <dir>/office/{product,process,people} with a fictional example business, plus .env.example.');
  process.exit(target ? 0 : 1);
}
try {
  const { dir, agents } = scaffold(target);
  console.log(`Created ${dir} with the example office (agents: ${agents.join(', ')}).\n\nNext:\n  cd ${path.relative(process.cwd(), dir) || '.'}\n  npm install\n  npx clack build\n  cp .env.example .env   # then add your Slack ids and tokens\n  npx clack doctor && npx clack start`);
} catch (e) {
  console.error(`create-clack-office: ${e.message}`);
  process.exit(1);
}
