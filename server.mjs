// Dev server + laptop relay. Serves the app and lets a controller on this
// machine drive a receiver on the Nest Hub *without* Cast registration:
//
//   controller (localhost) --POST /relay/cmd--> server --long-poll /relay/poll--> receiver (Hub, via tunnel)
//   receiver --POST /relay/state--> server --SSE /relay/controller--> controller
// (The Hub side long-polls because tunnels such as Cloudflare buffer SSE.)
//
// Commands are accepted only from this machine (not through the tunnel), and
// the receiver side needs the token printed at startup.
//   node server.mjs [port]
import { createServer } from 'node:http';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8080);
const TOKEN_FILE = join(ROOT, '.relay-token');

let token;
try { token = (await readFile(TOKEN_FILE, 'utf8')).trim(); } catch { /* create below */ }
if (!token) {
  token = randomBytes(12).toString('hex');
  await writeFile(TOKEN_FILE, token + '\n', { mode: 0o600 });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.md': 'text/plain; charset=utf-8',
};
const BLOCKED = new Set(['.relay-token', 'server.mjs', 'package.json']);

const controllers = new Set(); // SSE responses (laptop browser)
let lastState = null;

// Long-poll queue for receivers: commands get increasing sequence numbers.
const queue = [];              // { seq, msg }, last ~50 kept
let seq = 0;
const waiting = new Set();     // { res, since, timer }
let lastPollAt = 0;
const receiverOnline = () => waiting.size > 0 || Date.now() - lastPollAt < 35000;
const receivers = { get size() { return receiverOnline() ? 1 : 0; } };

function answerPoll(res, since) {
  const cmds = queue.filter((c) => c.seq > since).map((c) => c.msg);
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ seq, cmds }));
}
function poll(req, res, since) {
  const wasOnline = receiverOnline();
  lastPollAt = Date.now();
  if (!wasOnline) notifyControllers();
  // since < 0: receiver just (re)started, don't replay old commands.
  if (since < 0 || since > seq || queue.some((c) => c.seq > since)) {
    return answerPoll(res, since < 0 || since > seq ? seq : since);
  }
  const entry = { res, since };
  entry.timer = setTimeout(() => { waiting.delete(entry); answerPoll(res, since); }, 25000);
  waiting.add(entry);
  res.on('close', () => { clearTimeout(entry.timer); waiting.delete(entry); });
}
function enqueue(msg) {
  queue.push({ seq: ++seq, msg });
  if (queue.length > 50) queue.shift();
  for (const w of [...waiting]) {
    clearTimeout(w.timer);
    waiting.delete(w);
    answerPoll(w.res, w.since);
  }
}
setInterval(() => { if (!receiverOnline()) notifyControllers(); }, 10000);

// Requests that came through cloudflared carry Cloudflare headers; direct
// local requests come from loopback without them.
const isLocal = (req) =>
  ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
  !req.headers['cf-connecting-ip'] && !req.headers['cf-ray'];

function sse(res, set, onOpen) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(':ok\n\n');
  set.add(res);
  onOpen?.();
  res.on('close', () => set.delete(res));
}
const push = (set, obj) => { for (const r of set) r.write(`data: ${JSON.stringify(obj)}\n\n`); };
const notifyControllers = () =>
  push(controllers, { type: 'relay', receivers: receivers.size, state: lastState });

setInterval(() => { for (const r of controllers) r.write(':ping\n\n'); }, 15000);

async function body(req, limit = 16384) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > limit) throw new Error('too large');
  }
  return JSON.parse(data || '{}');
}

const send = (res, code, text = '') => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(text); };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  if (process.env.DEBUG) {
    console.log(new Date().toISOString().slice(11, 19), req.method, path,
      (req.headers['user-agent'] || '').slice(0, 90));
  }
  try {
    if (path.startsWith('/relay/')) {
      const route = path.slice(7);
      if (route === 'poll' || route === 'state') {
        if (url.searchParams.get('token') !== token) return send(res, 403);
        if (route === 'poll') return poll(req, res, Number(url.searchParams.get('since') ?? -1));
        if (req.method !== 'POST') return send(res, 405);
        const msg = await body(req);
        if (msg?.type === 'state') { lastState = msg.state; notifyControllers(); }
        return send(res, 204);
      }
      if (!isLocal(req)) return send(res, 403);
      if (route === 'controller') return sse(res, controllers, notifyControllers);
      if (route === 'cmd' && req.method === 'POST') {
        enqueue(await body(req));
        return send(res, 204);
      }
      if (route === 'log' && req.method === 'POST') { // ring.py activity -> controller log
        const { line } = await body(req);
        push(controllers, { type: 'log', line: String(line).slice(0, 200) });
        return send(res, 204);
      }
      return send(res, 404);
    }

    // Static files
    let rel = decodeURIComponent(path);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(join(ROOT, rel));
    if (!file.startsWith(ROOT) || BLOCKED.has(file.slice(ROOT.length)) ||
        file.slice(ROOT.length).split(sep).some((p) => p.startsWith('.'))) {
      return send(res, 404);
    }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(await readFile(file));
  } catch (err) {
    if (!res.headersSent) send(res, 400, err.message);
  }
}).listen(PORT, () => {
  console.log(`Iqraa dev server: http://localhost:${PORT}/  (controller)`);
  console.log(`Receiver path for the Hub: /receiver/?dev=1&relay=${token}`);
});
