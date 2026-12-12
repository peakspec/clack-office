// 1 thread × 1 agent = 1 Claude session. The map is a JSON file in the state dir.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function createSessionStore(stateDir) {
  const file = path.join(stateDir, 'sessions.json');
  fs.mkdirSync(stateDir, { recursive: true });
  // Several processes may write this file (the router and cron posts): re-read before every write.
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  let map = load();
  const save = () => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(map, null, 1)); fs.renameSync(tmp, file); };
  return {
    key: (channel, threadTs, agent) => `${channel}:${threadTs}:${agent}`,
    get(k) { map = { ...map, ...load() }; return map[k]; },
    /** Returns { sessionId, isNew }. */
    open(k, meta = {}) {
      map = load();
      if (map[k]) return { sessionId: map[k].sessionId, isNew: false };
      const sessionId = crypto.randomUUID();
      map[k] = { sessionId, created: new Date().toISOString(), ...meta };
      save();
      return { sessionId, isNew: true };
    },
    /** Merge fields into an existing session (e.g. lastSeenTs); unknown keys are ignored. */
    touch(k, fields) { map = load(); if (!map[k]) return; map[k] = { ...map[k], ...fields }; save(); },
    forget(k) { map = load(); delete map[k]; save(); },
  };
}

export function threadLog(stateDir, channel, threadTs, line) {
  const dir = path.join(stateDir, 'threads');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${channel}-${threadTs}.log`), `${new Date().toISOString()} ${line}\n`);
}
