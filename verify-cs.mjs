// Compiles the REAL action files with csc.exe against a fake CPH and runs them through
// test/scenarios.json, the same table the JS rules run. Windows only.
//
// /noconfig matters: it skips csc.rsp, so only mscorlib is referenced. Streamer.bot's
// default C# reference set is minimal too, and a type outside it (Regex, Stack<T>, Uri)
// compiles here only if it would also need an added reference there, which it must not.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { checkStep, commandArgs, parseScenarios } from './test/subset.mjs';

if (process.platform !== 'win32') {
  console.log('SKIP C# action checks (Windows only)');
  process.exit(0);
}

const ROOT = dirname(fileURLToPath(import.meta.url));
const CSC = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe';

let passed = 0, failed = 0;
function check(ok, name, detail) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' — ' + detail : ''}`);
}
function finish() {
  console.log(failed ? `${failed} of ${passed + failed} failed` : `all ${passed} passed`);
  process.exit(failed ? 1 : 0);
}

function failure(result) {
  return [result.error?.message, result.signal, result.stderr, result.stdout]
    .filter(Boolean).join('\n').trim().split(/\r?\n/).slice(0, 8).join('\n') || `exit ${result.status}`;
}

const scenarios = parseScenarios(readFileSync(join(ROOT, 'test/scenarios.json'), 'utf8'));

// 1. The pasteable files must be what the sources build.
const built = spawnSync(process.execPath, [join(ROOT, 'tools', 'build-actions.mjs'), '--check'], { encoding: 'utf8' });
check(built.status === 0, 'generated actions match actions/src', failure(built));
if (built.status !== 0) finish();

// 2. Nothing that would need an added reference in Streamer.bot.
const FILES = { Command: 'linescore-command.cs', Push: 'linescore-push.cs' };
const sources = Object.fromEntries(Object.entries(FILES).map(([ns, f]) => [ns, readFileSync(join(ROOT, 'actions', f), 'utf8')]));
for (const [ns, src] of Object.entries(sources)) {
  check(!/Newtonsoft|System\.Uri|\bUri\b/.test(src), `${FILES[ns]} uses no Newtonsoft or Uri`);
  check(src.includes('public class CPHInline'), `${FILES[ns]} declares CPHInline`);
}

// 3. Compile into this run's own ignored directory, including when multiple suites run at once.
if (!existsSync(CSC)) { check(false, 'csc.exe is installed', CSC); finish(); }
const buildRoot = join(ROOT, 'from-csc');
mkdirSync(buildRoot, { recursive: true });
const work = mkdtempSync(join(buildRoot, 'frames-'));
process.on('exit', () => {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 3 }); }
  catch (error) { console.warn(`Could not remove ${work}: ${error.message}`); }
});
const compileFiles = [];
// Compile both versions of Command in the same driver. Only the scenario copy
// can read a supplied clock. The pasteable copy must always use real time.
for (const [ns, src] of Object.entries({ ...sources, ProductionCommand: sources.Command })) {
  const file = join(work, ns + '.cs');
  const define = ns === 'Command' ? '#define FRAMES_TEST_CLOCK\n' : '';
  writeFileSync(file, `${define}namespace ${ns} {\n${src.replace('public class CPHInline', 'public partial class CPHInline')}\n}\n`, 'utf8');
  compileFiles.push(file);
}
compileFiles.push(join(ROOT, 'test/cs/FakeCph.cs'), join(ROOT, 'test/cs/Driver.cs'));
const exe = join(work, 'driver.exe');
const csc = spawnSync(CSC, ['/noconfig', '/nologo', '/codepage:65001', '/target:exe', `/out:${exe}`, '/warn:4', ...compileFiles], { encoding: 'utf8' });
check(csc.status === 0, 'compiles under C# 5 with mscorlib only', failure(csc));
if (csc.status !== 0) finish();
const warnings = csc.stdout.split('\n').filter((l) => /warning CS/.test(l));
check(warnings.length === 0, 'compiles with no warnings', warnings.slice(0, 8).join('\n'));

// Each PUSH or RUN produces one row. Keep the actual messages separate from the
// independent board snapshot, so reading back the board cannot hide a missed Push.
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(s, 'base64').toString('utf8');
const run = (args) => ['RUN', ...Object.entries(args).map(([k, v]) =>
  `${b64(k)}:${b64(v)}${Number.isSafeInteger(v) ? ':i64' : ''}`)].join('\t');
const seed = (k, v) => `SEED\t${b64(k)}\t${b64(v)}`;

function decode(line) {
  const [tag, status, warns, board, fields, ...events] = line.split('\t');
  if (tag !== 'P' || !['True', 'False'].includes(status) || fields === undefined)
    throw new Error('malformed C# driver row');
  const hidden = Object.fromEntries(fields ? fields.split(',').map(pair => pair.split(':').map(unb64)) : []);
  return {
    ok: status === 'True', warns: Number(warns), hidden, payload: JSON.parse(unb64(board)),
    messages: events.map(event => JSON.parse(unb64(event))),
  };
}

function commandEffects({ok, messages, payload}, rid) {
  const updates = messages.filter(m => m.type === 'linescore:update');
  const errors = messages.filter(m => m.type === 'linescore:error');
  const acks = messages.filter(m => m.type === 'linescore:ack');
  const other = messages.length - updates.length - errors.length - acks.length;
  if (updates.length !== Number(ok) || errors.length || acks.length !== Number(!!rid) || other)
    return `Execute() returned ${ok}, got ${updates.length} updates, ${errors.length} errors, ${acks.length} acks, ${other} other`;
  if (rid && (acks[0].rid !== rid || acks[0].ok !== ok || typeof acks[0].message !== 'string' ||
      (!ok && !acks[0].message.trim()))) return 'acknowledgement has the wrong ID, outcome or message';
  if (ok && !isDeepStrictEqual(updates[0], payload)) return 'broadcast differs from board readback';
  return null;
}

// 4. Queue all test inputs before starting the one driver process. RESET isolates cases.
const cases = [];
for (const scenario of scenarios) {
  const lines = [...Object.entries(scenario.seed || {}).map(([k, v]) => seed(k, v)), 'PUSH'];
  for (const step of scenario.steps) {
    if (!step.cmd) { lines.push('PUSH'); continue; }
    lines.push(run(commandArgs(step)));
  }
  cases.push({ name: `scenario ${scenario.name}`, lines, verify(results) {
    let previous = results[0];
    if (!previous.ok || previous.payload.type !== 'linescore:update') return 'initial Push failed';
    for (const [i, step] of scenario.steps.entries()) {
      const out = results[i + 1];
      if (!step.cmd && (!out.ok || out.payload.type !== 'linescore:update')) return `step ${i}: Push failed`;
      const wrong = (step.cmd && commandEffects(out, step.args?.rid)) || checkStep(step, out.payload, out.warns > 0, previous.payload,
        { ok: out.ok, hidden: out.hidden, previousHidden: previous.hidden });
      if (wrong) return `step ${i} (${step.cmd || 'no command'} ${step.value ?? ''}): ${wrong}`;
      previous = out;
    }
  } });
}

// Each extra check below drives one action, optionally after setting up a special global or fault.
function single(name, lines, test) {
  cases.push({ name, lines, verify([out]) {
    if (lines.at(-1).startsWith('RUN\t')) {
      const wrong = commandEffects(out);
      if (wrong || !out.ok) return wrong || 'Execute() returned false';
    }
    if (!test(out.payload, out)) return JSON.stringify(out).slice(0, 300);
  } });
}

single('production ignores an injected _now on chat commands',
  [run({ command: 'next', commandId: 'chat', _now: '0', _productionClock: '1' })],
  (p, out) => p.columns[1].state === 'live' && Number(out.hidden['ls.lastnext']) > 0);

// 5. JSON round trip: awkward team names survive exactly.
for (const name of ['Team "East" \\ Coast', 'Line\nBreak', 'Tab\there', 'NFC | Phoxx', 'Ünï 🥊 名前', 'ends with \\']) {
  single(`JSON round trip: ${JSON.stringify(name)}`, [run({ command: 'setmany', t1name: name })], p => p.teams[0].name === name);
}

// 6. A hand-edited global can't stop the board.
const typed = `SEEDINT\t${b64('ls.innings')}\t${b64('5')}`;
single('a global stored as a number still reads', [typed, 'PUSH'], (p, out) => out.ok && p.columns.length === 5);
single('and a command still works alongside it', [typed, run({ command: 't1', value: '1 7' })], p => p.teams[0].scores[0] === 7);
single('an unreadable global falls back to its default', ['THROW\t1', 'PUSH'], (p, out) => out.ok && p.columns.length === 9);

// 7. A failing Push tells the overlays instead of going quiet.
single('a push failure broadcasts linescore:error', ['FAILBROADCAST', 'PUSH'],
  p => p.type === 'linescore:error' && typeof p.message === 'string');
single('a push failure logs once and returns false', ['FAILBROADCAST', 'PUSH'],
  (p, out) => !out.ok && out.warns === 1 && out.messages.length === 1);

// A failed delivery after Apply must never make a client repeat a saved edit.
for (const fault of ['NORUN', 'FAILRUN', 'FAILSET', 'FAILBROADCAST']) {
  const saved = fault !== 'FAILSET';
  cases.push({
    name: 'Command reports ' + fault + ' separately from a refusal',
    lines: [fault, run({ command: 't1+', rid: 'test' })],
    verify([out]) {
      // A nested Push can report its own error before Command sees the false return.
      const errors = out.messages.slice(0, -1);
      const ack = out.messages.at(-1);
      if (out.ok || !out.warns || !errors.length || errors.some(m => m.type !== 'linescore:error' || !m.message) ||
          ack?.type !== 'linescore:ack' || ack.rid !== 'test' || ack.ok !== saved ||
          ack.message !== errors.at(-1).message || (saved && !/saved/i.test(ack.message)) ||
          out.payload.teams[0].total !== Number(saved)) return JSON.stringify(out.messages);
    },
  });
}

cases.push({
  name: 'batch acknowledgement names each shortened field',
  lines: [run({ command: 'setmany', rid: 'limit', title: 'A'.repeat(81), ballname: 'B'.repeat(25) })],
  verify([out]) {
    const wrong = commandEffects(out, 'limit');
    if (wrong) return wrong;
    const ack = out.messages.find(m => m.type === 'linescore:ack');
    if (!out.ok || !out.warns || !/title.*80.*ball.*24/.test(ack.message)) return JSON.stringify(ack);
  },
});

const input = cases.flatMap(({ lines }) => ['RESET', ...lines]).join('\n') + '\n';
const driver = spawnSync(exe, [], { input, encoding: 'utf8', maxBuffer: 1 << 26, timeout: 60000 });
if (driver.status !== 0) { check(false, 'C# driver', failure(driver)); finish(); }

const rows = driver.stdout.split(/\r?\n/).filter(Boolean);
let offset = 0;
for (const {name, lines, verify} of cases) {
  const count = lines.filter(line => line === 'PUSH' || line.startsWith('RUN\t')).length;
  const output = rows.slice(offset, offset + count);
  offset += count;
  try {
    const miss = verify(output.map(decode));
    check(!miss, name, miss);
  } catch (e) { check(false, name, e.message); }
}
if (offset !== rows.length) check(false, 'driver result count', `got ${rows.length}, want ${offset}`);
finish();
