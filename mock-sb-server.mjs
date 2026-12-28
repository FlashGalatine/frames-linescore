// A mock of Streamer.bot: lets the whole line score run with NO Streamer.bot install, for
// theme development and the verify suites. It mimics the two surfaces Frames depends on:
//
//   HTTP Server on :7474  Path->Folder file serving: /frames-shared/* and /frames-themes/*,
//                         a panel index at /, and these test routes:
//       /mock/cmd?command=&value=&source=  applies a command and re-broadcasts (400 if rejected)
//       /mock/log                          every Linescore Command's args, in order
//       /mock/state                        the current payload
//       /mock/raw?json=                    broadcasts arbitrary custom data
//       /mock/drop                         closes every WebSocket client
//       /mock/bleed?on=1|0                 simulate overlapping DoActions (MOCK_ARG_BLEED=1)
//       /mock/push-failure?on=1|0          Push emits linescore:error (MOCK_PUSH_FAIL=1)
//   WebSocket Server on :8080  replies to DoAction when queued. The later broadcast
//                              is separate and a refused command sends none.
//
// Keys (when attached to a TTY): q/a team 1 +/-, w/s team 2 +/-, n next, 1/2 win, z undo,
// r reset. The real thing uses Streamer.bot itself with the same wire shapes.

import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createState, applyCommand, buildPayload } from './rules.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const THEMES_DIR = resolve(__dirname, 'frames-themes');
const SHARED_DIR = resolve(__dirname, 'frames-shared');

const HTTP_PORT = Number(process.env.SB_HTTP_PORT) || 7474;
const WS_PORT = Number(process.env.SB_WS_PORT) || 8080;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg',
  // Streamer.bot serves SVG and WOFF2 with the application/octet-stream fallback.
};

const state = createState();
const commandLog = [];
const COMMAND = 'Linescore Command', PUSH = 'Linescore Push';
const actionIds = new Map([[COMMAND, randomUUID()], [PUSH, randomUUID()]]);
const pending = new Map();
let overlap = process.env.MOCK_ARG_BLEED === '1';
let failPush = process.env.MOCK_PUSH_FAIL === '1';

// SB's General.Custom envelope for a WebsocketBroadcastJson payload.
const customEvent = (data) => JSON.stringify({
  timeStamp: '1970-01-01T00:00:00.0000000',
  event: { source: 'General', type: 'Custom' },
  data,
});

function safeResolve(base, rel) {
  const file = resolve(base, '.' + rel);
  return file === base || file.startsWith(base + '\\') || file.startsWith(base + '/') ? file : null;
}

async function serveFile(res, file) {
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
}

async function landingHtml() {
  const sections = [];
  try {
    const themes = (await readdir(THEMES_DIR, { withFileTypes: true })).filter((d) => d.isDirectory());
    for (const t of themes) {
      let mani;
      try { mani = JSON.parse(await readFile(resolve(THEMES_DIR, t.name, 'manifest.json'), 'utf8')); } catch { continue; }
      const links = (mani.panels || []).map((p) =>
        `<li><a href="/frames-themes/${t.name}/${p.file}?sbport=${WS_PORT}" target="_blank">${p.label || p.file}</a> ${p.width}×${p.height}</li>`).join('');
      sections.push(`<h2>${mani.displayName || t.name}</h2><ul>${links}</ul>`);
    }
  } catch { /* no themes yet */ }
  return `<!doctype html><meta charset="utf-8"><title>Frames: mock Streamer.bot</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#e6e6e6;background:#141414}a{color:#9ad}code{background:#222;padding:.1em .4em;border-radius:4px}</style>
<h1>Frames: mock Streamer.bot</h1>
<p><a href="/frames-shared/control.html?sbport=${WS_PORT}" target="_blank">Control panel</a></p>
<p>Keys in the mock's console: <code>q/a</code> team 1 ±, <code>w/s</code> team 2 ±, <code>n</code> next, <code>1/2</code> win, <code>z</code> undo, <code>r</code> reset. Or <code>/mock/cmd?command=preset&amp;value=sfl</code>.</p>
${sections.join('\n')}`;
}

const http = createServer(async (req, res) => {
  const url = req.url || '/';
  let path;
  try { path = decodeURIComponent(url.split('?')[0]); } catch { path = '/'; }
  const query = new URLSearchParams(url.split('?')[1] || '');
  const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  if (path === '/mock/cmd') {
    const args = Object.fromEntries(query);
    delete args.command;
    delete args.value;
    if (!args.source) delete args.source;
    const r = run(query.get('command'), query.get('value'), args);
    return json(r.ok ? 200 : 400, { ...r, state: buildPayload(state) });
  }
  if (path === '/mock/log') return json(200, commandLog);
  if (path === '/mock/state') return json(200, buildPayload(state));
  if (path === '/mock/bleed' || path === '/mock/push-failure') {
    const on = query.get('on');
    if (on !== '0' && on !== '1') return json(400, { ok: false, error: 'set on=1 or on=0' });
    if (path === '/mock/bleed') overlap = on === '1';
    else failPush = on === '1';
    return json(200, { ok: true });
  }
  if (path === '/mock/raw') {
    let data;
    try { data = JSON.parse(query.get('json') || 'null'); } catch { return json(400, { ok: false }); }
    send(customEvent(data));
    return json(200, { ok: true });
  }
  if (path === '/mock/drop') {
    for (const ws of clients) ws.terminate();
    return json(200, { ok: true });
  }
  if (path === '/' || path === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(await landingHtml());
    return;
  }
  let file = null;
  if (path.startsWith('/frames-themes/')) file = safeResolve(THEMES_DIR, path.slice('/frames-themes'.length));
  else if (path.startsWith('/frames-shared/')) file = safeResolve(SHARED_DIR, path.slice('/frames-shared'.length));
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Map /frames-themes/ and /frames-shared/.');
    return;
  }
  return serveFile(res, file);
});

http.on('error', (err) => { console.error('[mock] HTTP error:', err.message); process.exit(1); });
http.listen(HTTP_PORT, '127.0.0.1', () => console.log(`[mock] HTTP  http://127.0.0.1:${HTTP_PORT}/`));

const wss = new WebSocketServer({ host: '127.0.0.1', port: WS_PORT });
const clients = new Set();

wss.on('error', (err) => { console.error('[mock] WS error:', err.message); process.exit(1); });
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.subscribedCustom = false; // only a correctly-subscribed client receives broadcasts
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m?.request === 'Subscribe') {
      // Real Streamer.bot uses a LOWERCASE source key in Subscribe. Enforce it here, so a
      // wrong-case subscribe gets nothing, exactly as it does for real.
      const gen = m.events && m.events.general;
      ws.subscribedCustom = Array.isArray(gen) && gen.includes('Custom');
      ws.send(JSON.stringify({ id: m.id, status: 'ok', result: { events: m.events } }));
    } else if (m?.request === 'DoAction') {
      const name = m.action?.name;
      if (!actionIds.has(name)) {
        ws.send(JSON.stringify({ id: m.id, status: 'error', error: `The action '${name}' was not found` }));
        return;
      }
      // Measured on 1.0.7: this receipt echoes each request's own arguments,
      // even if overlapping executions subsequently read the wrong ones.
      const args = m.args && typeof m.args === 'object' && !Array.isArray(m.args) ? m.args : {};
      ws.send(JSON.stringify({
        id: m.id, status: 'ok',
        args: {
          ...args, actionId: actionIds.get(name), actionName: name, queueName: overlap ? 'Default' : 'Frames',
          runningActionId: randomUUID(), actionQueuedAt: new Date().toISOString(),
        },
      }));
      queueAction(name, args);
    }
  });
  ws.on('close', () => clients.delete(ws));
});
wss.on('listening', () => console.log(`[mock] WS    ws://127.0.0.1:${WS_PORT}`));

function send(msg) {
  for (const ws of clients) { if (ws.subscribedCustom) { try { ws.send(msg); } catch {} } }
}
function broadcast(error = 'Mock Linescore Push failed') {
  send(customEvent(failPush ? { type: 'linescore:error', message: error } : buildPayload(state)));
}

function queueAction(name, args) {
  if (!overlap) {
    setImmediate(() => execute(name, args, state));
    return;
  }
  // Model the nonblocking Default queue. Calls to the same action across
  // clients within 10 ms use the last arguments. Each reads the board BEFORE
  // any of them write, so two increments can overwrite each other.
  if (!pending.has(name)) {
    pending.set(name, []);
    setTimeout(() => {
      const group = pending.get(name);
      pending.delete(name);
      const before = createState(state);
      for (let i = 0; i < group.length; i++) execute(name, group.at(-1), createState(before));
    }, 10);
  }
  pending.get(name).push(args);
}

function execute(name, input, board) {
  if (name === PUSH) return broadcast();
  const { command, value, ...args } = input;
  run(command, value, args, board);
}

// Refusals skip the board update. A supplied request ID still gets a receipt.
function run(command, value, args, board = state) {
  commandLog.push({ command, value: value ?? '', ...args });
  const r = applyCommand(board, command, value, args);
  let message = r.message ?? (r.ok ? '' : 'Command refused. Check the board and arguments.');
  if (r.warn) console.log(`[mock] warning on ${command} ${value}`);
  if (r.ok) {
    if (board !== state) Object.assign(state, board);
    if (failPush) message = 'Saved, but Linescore Push failed. Refresh the board without repeating the command.';
    broadcast(message);
  }
  const rid = String(args.rid ?? '');
  if (rid) send(customEvent({ type: 'linescore:ack', rid, ok: r.ok, message }));
  return r;
}

if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  console.log('[mock] keys: q/a team 1 +/-, w/s team 2 +/-, n next, 1/2 win, z undo, r reset, Ctrl+C quit');
  process.stdin.on('data', (k) => {
    if (k.charCodeAt(0) === 3) process.exit(0);
    const map = { q: 't1+', a: 't1-', w: 't2+', s: 't2-', n: 'next', 1: 't1win', 2: 't2win', z: 'undo', r: 'reset' };
    if (map[k]) run(map[k], '', { source: 'panel' });
  });
}
