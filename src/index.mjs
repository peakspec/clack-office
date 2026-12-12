// Library entry: the pieces, for people who wire their own office.
export { build, manifest, routingDoc, charter } from './build/build.mjs';
export { readOffice } from './build/office.mjs';
export { createRouter } from './router/router.mjs';
export { runAgent, buildArgs, parseStream } from './router/runner.mjs';
export { createSessionStore } from './router/sessions.mjs';
export { createQueue } from './router/queue.mjs';
export { indexRouting, readRouting, resolveAgent } from './router/routing.mjs';
export { parseReply } from './router/autonomy.mjs';
export { loadConfig } from './config.mjs';
export { bootOffice, startOffice } from './office-runtime.mjs';
export { scaffold } from './scaffold.mjs';
export { doctor } from './doctor.mjs';
