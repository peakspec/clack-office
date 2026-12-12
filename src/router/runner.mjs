// One headless Claude Code turn for an agent:
//   claude -p --plugin-dir .clack/agents/<a> --agent <a>:<a> (--session-id|--resume) <id> --append-system-prompt <rules>
// The prompt goes on stdin (a long thread context as argv can hit E2BIG).
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

export function buildArgs({ agent, sessionId, isNew, systemPrompt, model, effort }, cfg) {
  return [
    '-p', '--output-format', 'stream-json', '--verbose', // every text block, so a timeout or a mid-run answer isn't lost
    '--plugin-dir', path.join(cfg.agentsDir, agent),
    '--agent', `${agent}:${agent}`,
    isNew ? '--session-id' : '--resume', sessionId,
    ...((model || cfg.model) ? ['--model', model || cfg.model] : []),
    ...((effort || cfg.effort) ? ['--effort', effort || cfg.effort] : []),
    '--max-turns', String(cfg.maxTurns),
    ...(cfg.skipPermissions ? ['--dangerously-skip-permissions'] : ['--permission-mode', cfg.permissionMode || 'acceptEdits']),
    '--append-system-prompt', systemPrompt,
  ];
}

/** Returns { ok, text, timedOut?, sessionId? }. Never throws. */
export function runAgent(opts, cfg) {
  const cwd = opts.workdir && fs.existsSync(opts.workdir) ? opts.workdir : cfg.workdir;
  const args = buildArgs(opts, cfg);
  return new Promise((resolve) => {
    const child = spawn(cfg.claudeBin, args, { cwd, env: { ...process.env, ...(cfg.claudeEnv || {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {}); // EPIPE if claude exits before reading
    child.stdin.end(opts.prompt ?? '');
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    // claude traps SIGTERM and exits 143 with signal=null, so remember that we pulled the plug ourselves.
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, cfg.runTimeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, text: `(claude could not start: ${e.code || e.message})` }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const r = parseStream(out);
      if (timedOut || signal || code === 143) {
        const note = `(run hit the time limit of ${Math.round(cfg.runTimeoutMs / 60000)} min. The session is safe: reply \`continue\` in this thread to resume.)`;
        return resolve({ ok: false, text: r.partial ? `${r.partial}\n\n${note}` : note, timedOut: true, sessionId: r.sessionId });
      }
      if (r.result == null) return resolve({ ok: false, text: `(run failed, exit ${code}) ${err.slice(-300)}` });
      resolve({ ok: !r.isError, text: r.text, sessionId: r.sessionId });
    });
  });
}

/**
 * stream-json lines → { result, text, partial, isError, sessionId }.
 * text = the final message, plus the long answer when it was written earlier and the run ended on a short follow-up.
 * partial = what to salvage on a timeout: the longest text block so far.
 */
export function parseStream(out = '') {
  const texts = [];
  let result = null, isError = false, sessionId;
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.session_id) sessionId = j.session_id;
    if (j.type === 'assistant') for (const c of j.message?.content || []) if (c.type === 'text' && c.text.trim()) texts.push(c.text.trim());
    if (j.type === 'result') { result = String(j.result || '').trim(); isError = !!j.is_error; }
  }
  const longest = texts.reduce((a, t) => (t.length > a.length ? t : a), '');
  let text = result ?? '';
  if (result != null && longest.length >= 800 && longest.length > 2 * result.length && !result.includes(longest.slice(0, 200))) text = `${longest}\n\n${result}`.trim();
  return { result, text, partial: longest, isError, sessionId };
}
