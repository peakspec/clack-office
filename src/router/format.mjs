// Agents write light GitHub markdown; Slack wants mrkdwn. Fix the common slips, leave code blocks alone.
export function toMrkdwn(text) {
  const parts = String(text).split(/(```[\s\S]*?```)/);
  return parts.map((p, i) => (i % 2 ? p : p
    .replace(/^#{1,3}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/~~(.+?)~~/g, '~$1~')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>')
    .replace(/^(\s*)[-*]\s+(?=\S)/gm, '$1• ')
  )).join('');
}

const MAX = 39000; // chat.postMessage text limit is 40k
export function postFormatted(web, { text, ...rest }) {
  const t = toMrkdwn(text);
  return web.chat.postMessage({ ...rest, text: t.length > MAX ? `${t.slice(0, MAX)}\n…(cut)` : t });
}
