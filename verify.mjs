// End-to-end check of the Streamer.bot seam, with no Streamer.bot: spawns the mock, runs
// the REAL frames-shared/panel-core.js under a minimal browser shim, and drives changes
// the way chat or a Stream Deck would. verify-render.mjs covers real browsers and pixels.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { browserMock } from './tools/browser-mock.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CORE = resolve(__dirname, 'frames-shared', 'panel-core.js');
const { base: BASE, ws: WS_PORT, socket: WS_URL, start: startMock } = browserMock(7475, 8081);

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// Runs the real core under a minimal browser shim. `next()` yields each dispatched detail.
// Each socket has its own ordered trace so an earlier subscription cannot satisfy a reconnect.
async function runCore() {
  const q = [];
  let waiter = null;
  const push = (detail) => {
    q.push(detail);
    if (waiter) { clearTimeout(waiter.timer); const w = waiter; waiter = null; w.resolve(q.shift()); }
  };
  const next = (ms = 4000) => {
    if (q.length) return Promise.resolve(q.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiter = null; reject(new Error('timeout waiting for linescore:update')); }, ms);
      waiter = { resolve, timer };
    });
  };

  const listeners = {};
  const window = {
    __SB_WS_URL: WS_URL,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatchEvent(evt) { (listeners[evt.type] || []).forEach((fn) => fn(evt)); },
  };
  let offline = null;
  const document = {
    readyState: 'complete',
    body: { classList: { toggle(name, on) { if (name === 'offline') offline = on; } } },
    addEventListener: () => {},
  };
  const sockets = [];
  class RecordingSocket extends WebSocket {
    constructor(url) {
      if (url !== WS_URL) throw new Error('Core attempted a connection outside the mock');
      super(url);
      this.trace = [];
      sockets.push(this);
      this.on('message', (raw) => this.trace.push(JSON.parse(raw.toString())));
    }
    send(data) { this.trace.push(JSON.parse(data)); super.send(data); }
  }
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }

  window.addEventListener('linescore:update', (e) => push(e.detail));
  const errors = [];
  window.addEventListener('linescore:error', (e) => errors.push(e.detail));
  const src = await readFile(CORE, 'utf8');
  const fn = new Function('window', 'document', 'location', 'WebSocket', 'CustomEvent', 'URLSearchParams', src);
  fn(window, document, { search: '' }, RecordingSocket, CustomEvent, URLSearchParams);
  return { next, sockets, errors, pending: () => q.length, offline: () => offline };
}

function checkSync(label, socket) {
  const [sub, subscribed, push, queued, event] = socket.trace;
  check(label + ' subscribes to general.Custom first and receives its reply',
    sub?.request === 'Subscribe' && sub.id && Array.isArray(sub.events?.general) && sub.events.general.includes('Custom') &&
    subscribed?.id === sub.id && subscribed.status === 'ok');
  check(label + ' requests exactly one Push after subscribing and gets the queued reply before state',
    socket.trace.length === 5 && push?.request === 'DoAction' && push.id && push.id !== sub.id &&
    push.action?.name === 'Linescore Push' && push.args?.reason === 'overlay-connect' &&
    queued?.id === push.id && queued.status === 'ok' && queued.args?.queueName === 'Frames' &&
    queued.args?.actionName === 'Linescore Push' && event?.data?.type === 'linescore:update');
}

// Which URL the core would dial for a given query, with no real connection made.
async function coreUrl(search) {
  const src = await readFile(CORE, 'utf8');
  let url = null;
  class FakeSocket { constructor(u) { url = u; } send() {} }
  const window = { addEventListener() {}, dispatchEvent() {} };
  const document = { readyState: 'complete', body: { classList: { toggle() {} } }, addEventListener() {} };
  new Function('window', 'document', 'location', 'WebSocket', 'CustomEvent', 'URLSearchParams', src)(window, document, { search }, FakeSocket, class {}, URLSearchParams);
  return url;
}

const cmd = (command, value = '', source = '') =>
  fetch(`${BASE}/mock/cmd?command=${encodeURIComponent(command)}&value=${encodeURIComponent(value)}&source=${encodeURIComponent(source)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(condition, label) {
  const end = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() > end) throw new Error('timeout waiting for ' + label);
    await sleep(10);
  }
}

// Keep the measurements scoped to a single socket and a single batch of requests.
async function verifyActions(socket) {
  const command = 'Linescore Command', push = 'Linescore Push';
  let seq = 0;
  async function batch(calls, expectedEvents) {
    const first = socket.trace.length;
    const ids = calls.map(([name, args]) => {
      const id = 'probe-' + ++seq;
      socket.send(JSON.stringify({ request: 'DoAction', id, action: { name }, args }));
      return id;
    });
    const incoming = () => socket.trace.slice(first).filter((m) => !m.request);
    await waitFor(() => {
      const received = incoming();
      return ids.every(id => received.some(m => !m.event && m.id === id)) &&
        received.filter(m => m.event).length >= expectedEvents;
    }, 'DoAction replies and broadcasts');
    // Flush any extra frames already sent by the mock before judging this batch.
    const end = 'end-' + seq;
    socket.send(JSON.stringify({ request: 'Subscribe', events: { general: ['Custom'] }, id: end }));
    await waitFor(() => incoming().some(m => m.id === end && m.status === 'ok'), 'end of batch');
    const frames = incoming().filter(m => m.id !== end);
    const replies = ids.map((id) => frames.find((m) => !m.event && m.id === id));
    const broadcasts = frames.filter((m) => m.event);
    if (frames.length !== ids.length + expectedEvents || broadcasts.length !== expectedEvents) {
      throw new Error(`Expected ${ids.length} replies and ${expectedEvents} broadcasts, got ${frames.length - broadcasts.length} and ${broadcasts.length}`);
    }
    return { frames, replies, broadcasts, events: broadcasts.map((m) => m.data) };
  }
  const missing = await batch([['Missing action', {}]], 0);
  check('unknown action gets an error reply with its request ID',
    missing.replies[0]?.status === 'error' && missing.replies[0].error === "The action 'Missing action' was not found");

  const refused = await batch([[command, { command: 'invalid' }], [push, {}]], 1);
  check('an invalid command is queued but only the following Push broadcasts',
    refused.replies.every((m) => m?.status === 'ok') && refused.events.length === 1 &&
    refused.frames.indexOf(refused.replies[1]) < refused.frames.indexOf(refused.broadcasts[0]) &&
    refused.events[0].teams[0].total === 10);

  await batch([[command, { command: 'preset', value: 'baseball' }]], 1);
  const pair = [[command, { command: 't1+', source: 'panel' }], [command, { command: 't2+', source: 'panel' }]];
  const serial = await batch(pair, 2);
  const [one, two] = serial.replies;
  check('each queued reply echoes the request and precedes its own board update',
    serial.replies.every((m, i) => m?.status === 'ok' && m.args?.command === pair[i][1].command &&
      m.args.source === 'panel' && m.args.actionName === command && m.args.queueName === 'Frames' &&
      m.args.actionId && m.args.runningActionId && Number.isFinite(Date.parse(m.args.actionQueuedAt)) &&
      serial.frames.indexOf(m) < serial.frames.indexOf(serial.broadcasts[i])) &&
    one.args.actionId === two.args.actionId && one.args.runningActionId !== two.args.runningActionId);
  const totals = (events) => events.map((data) => data.teams.map((team) => team.total).join('-')).join(', ');
  check('blocking queue preserves both edits in order', totals(serial.events) === '1-0, 1-1');

  await fetch(BASE + '/mock/bleed?on=1');
  const overlap = await batch(pair, 2);
  const log = await (await fetch(BASE + '/mock/log')).json();
  check('overlap replies retain the original arguments on Default before either run',
    overlap.frames.slice(0, 2).every((m, i) => m.args?.queueName === 'Default' && m.args.command === pair[i][1].command));
  check('both overlapping runs use the later arguments and read the same starting score',
    log.slice(-2).map((m) => m.command).join(',') === 't2+,t2+' && totals(overlap.events) === '1-2, 1-2');
  await fetch(BASE + '/mock/bleed?on=0');

  await fetch(BASE + '/mock/push-failure?on=1');
  const fail = await batch([[push, {}]], 1);
  check('Push failure after queueing emits linescore:error instead of an update',
    fail.frames[0]?.status === 'ok' && fail.replies[0]?.args?.queueName === 'Frames' &&
    fail.events[0]?.type === 'linescore:error' && !!fail.events[0].message);
  await fetch(BASE + '/mock/push-failure?on=0');
  const recovered = await batch([[push, {}]], 1);
  check('Push recovers without losing the board',
    recovered.events[0]?.type === 'linescore:update' && totals(recovered.events) === '1-2');

  const dedicated = { command: '!t2name', rawInput: 'Team West' };
  const names = await batch([[command, dedicated], [command, { ...dedicated, value: '' }]], 2);
  check('DoAction uses rawInput only when value is absent',
    names.events[0].teams[1].name === 'Team West' && names.events[1].teams[1].name === '');
  const query = new URLSearchParams(dedicated);
  const response = await fetch(`${BASE}/mock/cmd?${query}`);
  check('HTTP mock preserves an omitted value for dedicated chat commands',
    response.ok && (await response.json()).state.teams[1].name === 'Team West');

  const edit = (rid, cmd, args = {}) => [command, { source: 'panel', command: cmd, rid, ...args }];
  const accepted = await batch([edit('saved', 't1+')], 2);
  const [updated, ack] = accepted.events;
  check('panel command gets its update and exactly one matching acknowledgement',
    updated.type === 'linescore:update' && updated.teams[0].total === 2 &&
    ack.type === 'linescore:ack' && ack.rid === 'saved' && ack.ok === true && typeof ack.message === 'string');
  const refusedEdit = await batch([edit('refused', 't1win')], 1);
  const [rejection] = refusedEdit.events;
  check('refusal gives its own reason and no update',
    rejection.type === 'linescore:ack' && rejection.rid === 'refused' && rejection.ok === false && /fixed points/.test(rejection.message));
  const limited = await batch([edit('limited', 'setmany', { title: 'A'.repeat(81), ballname: 'B'.repeat(25) })], 2);
  check('batch receipt identifies the shortened fields',
    limited.events[0].title.length === 80 && limited.events[1].ok === true &&
    limited.events[1].rid === 'limited' && /title.*80.*ball.*24/.test(limited.events[1].message));
  const cooldown = await batch([edit('ignored', 't1+', { __source: 'CommandCooldown' })], 1);
  check('cooldown cannot score', cooldown.events[0].ok === false && cooldown.events[0].rid === 'ignored');
  await fetch(BASE + '/mock/push-failure?on=1');
  const failed = await batch([edit('missed', 't1+')], 2);
  await fetch(BASE + '/mock/push-failure?on=0');
  const readback = await batch([[push, {}]], 1);
  const [error, receipt] = failed.events;
  check('failed Push reports that the score was saved and does not replay it',
    error.type === 'linescore:error' && receipt.type === 'linescore:ack' && receipt.rid === 'missed' &&
    receipt.ok === true && /saved/i.test(receipt.message) && readback.events[0].teams[0].total === 3);
}

async function verifyAssetTypes() {
  const dir = await mkdtemp(resolve(__dirname, 'frames-themes', '.verify-mime-'));
  try {
    for (const ext of ['svg', 'woff2']) {
      await writeFile(resolve(dir, 'asset.' + ext), 'test');
      const res = await fetch(`${BASE}/frames-themes/${basename(dir)}/asset.${ext}`);
      check('.' + ext + ' is served as binary data', res.ok && res.headers.get('content-type') === 'application/octet-stream');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  console.log('Frames: Streamer.bot seam verification\n');
  let stopMock;
  try {
    stopMock = await startMock();

    console.log('[1] transport');
    const a = await runCore();
    const sync = await a.next();
    checkSync('first connection', a.sockets[0]);
    check('fresh sync carries defaults', sync.teams?.[0]?.name === 'Visitor' && sync.columns?.length === 9, JSON.stringify(sync).slice(0, 200));
    check('the connection clears offline', a.offline() === false);

    console.log('\n[2] live changes');
    await cmd('preset', 'sfl');
    await a.next();
    await cmd('t1win', '', 'panel');
    const u = await a.next();
    check('win reaches the panel', u.teams[0].scores[0] === 10 && u.lead === 0, JSON.stringify(u.teams));
    await fetch(`${BASE}/mock/drop`);
    await waitFor(() => a.offline() === true, 'offline status after drop');
    await cmd('t1name', 'Edited offline');
    const fresh = await a.next(6500);
    check('the core reconnects and receives the change made while disconnected',
      a.sockets.length === 2 && a.offline() === false && fresh.teams[0].name === 'Edited offline');
    checkSync('reconnection', a.sockets[1]);

    console.log('\n[3] mid-match connect');
    const late = await runCore();
    const lateSync = await late.next();
    check('a late panel paints at once', lateSync.teams[0].total === 10 && lateSync.title === 'TEAM BATTLE', JSON.stringify(lateSync).slice(0, 200));

    console.log('\n[4] other broadcasts');
    await a.next(); // the late panel's sync broadcast reaches this one too
    const before = a.pending();
    const raw = async (data) => {
      const trace = a.sockets[1].trace;
      const start = trace.length;
      await fetch(`${BASE}/mock/raw?json=${encodeURIComponent(JSON.stringify(data))}`);
      await waitFor(() => trace.slice(start).some((m) => m.data?.type === data.type), data.type);
    };
    await raw({ type: 'scoreboard:update', player1: {} });
    check('scoreboard:update is ignored', a.pending() === before);
    await raw({ type: 'linescore:error', message: 'push failed' });
    check('linescore:error reaches the page as its own event', a.errors.at(-1)?.message === 'push failed', JSON.stringify(a.errors));
    check('and never as an update', a.pending() === before);

    console.log('\n[5] the port override');
    for (const [search, want] of [['?sbport=9090', 'ws://127.0.0.1:9090/'], ['?sbport=1@evil.example', 'ws://127.0.0.1:8080/'], ['?sbport=99999', 'ws://127.0.0.1:8080/'], ['', 'ws://127.0.0.1:8080/']]) {
      const got = await coreUrl(search);
      check(`${search || 'no query'} connects to ${want}`, got === want, got);
    }

    console.log('\n[6] test routes');
    const log = await (await fetch(`${BASE}/mock/log`)).json();
    check('/mock/log records commands in order', log.map((entry) => entry.command).join(',') === 'preset,t1win,t1name' &&
      log[1].source === 'panel', JSON.stringify(log.slice(-3)));
    const state = await (await fetch(`${BASE}/mock/state`)).json();
    check('/mock/state returns the payload', state.type === 'linescore:update' && state.teams[0].total === 10);
    check('unknown command is a 400', (await fetch(`${BASE}/mock/cmd?command=nope`)).status === 400);
    await verifyActions(a.sockets[1]);

    console.log('\n[7] serving');
    check('panel-core served 200', (await fetch(`${BASE}/frames-shared/panel-core.js`)).status === 200);
    check('control.html served 200', (await fetch(`${BASE}/frames-shared/control.html`)).status === 200);
    const index = await (await fetch(`${BASE}/`)).text();
    check('the index links to the control panel and Ballpark on the mock WS port',
      index.includes(`href="/frames-shared/control.html?sbport=${WS_PORT}"`) &&
      index.includes(`href="/frames-themes/ballpark/panels/board-1200x260.html?sbport=${WS_PORT}"`));
    await verifyAssetTypes();
    check('path traversal is refused', (await fetch(`${BASE}/frames-shared/..%2f..%2fpackage.json`)).status === 404);
  } catch (err) {
    check('run completed', false, err.message);
  } finally {
    await stopMock?.();
  }
  console.log(`\n${failed ? `${failed} of ${passed + failed} FAILED` : 'ALL GREEN'}`);
  process.exit(failed ? 1 : 0);
}

main();
