// Tiny concurrency limiter: at most `max` jobs run at once, the rest wait FIFO.
export function createQueue(max) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= max || waiting.length === 0) return;
    const { job, resolve, reject } = waiting.shift();
    running++;
    Promise.resolve().then(job).then(resolve, reject).finally(() => { running--; next(); });
  };
  return {
    push(job) { return new Promise((resolve, reject) => { waiting.push({ job, resolve, reject }); next(); }); },
    get running() { return running; },
    get waiting() { return waiting.length; },
  };
}
