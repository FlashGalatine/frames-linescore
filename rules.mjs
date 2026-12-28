// The scoring rules, in JS, for the mock server and the verify suites. The real rules
// live in actions/src/rules.cs and command.cs; test/scenarios.json runs against both,
// so a change here without the matching change there fails verify-cs.mjs.
//
// `state` is a flat map using the exact Streamer.bot global variable names. A missing
// key reads as its default, the way GetGlobalVar returning null does in the C#.

export const MAX_COLUMNS = 12;
export const CELL_MAX = 99;
export const UNDO_MAX = 20;
export const CHAT_GUARD_MS = 30000;

const LABEL_KEYS = ['ball', 'strike', 'out'];
const LABEL_NAMES = { ball: 'Ball', strike: 'Strike', out: 'Out' };

export const TOKENS = [
  't1win', 't2win', 'undo', 't1', 't2', 't1+', 't1-', 't2+', 't2-', 'next',
  't1name', 't2name', 'innings', 'worth', 'free', 'extra',
  'ball', 'strike', 'out', 'title', 'collabel', 'extralabel', 'totallabel',
  'preset', 'reset', 'hide', 'show', 'setmany',
];

export function createState(seed = {}) {
  return { ...seed };
}

function get(state, key, dflt) {
  const v = state[key];
  return v === undefined || v === null ? dflt : v;
}

// .NET Trim and Split treat U+0085 as whitespace and U+FEFF as text, unlike JS trim.
const trim = (s) => String(s ?? '').replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

// int.TryParse with AllowLeadingSign after trimming. .NET number parsers also
// tolerate trailing NULs, but no other characters after the digits.
function parseIntStrict(s) {
  const t = trim(s);
  if (!/^[+-]?\d+\0*$/.test(t)) return null;
  const n = parseInt(t, 10);
  return n < -2147483648 || n > 2147483647 ? null : n;
}

// long.TryParse with NumberStyles.None: no trim or sign. Keep all 64 bits
// for guard comparisons, even when a hand-edited timestamp exceeds 2^53.
function parseMillis(s) {
  const digits = /^0*(\d{1,19})\0*$/.exec(String(s ?? ''));
  if (!digits) return null;
  const n = BigInt(digits[1]);
  return n <= 9223372036854775807n ? n : null;
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function parseScores(csv) {
  const parts = String(csv ?? '').split(',').slice(0, MAX_COLUMNS);
  return parts.map((p) => {
    const n = parseIntStrict(p);
    return n === null ? null : clamp(n, 0, CELL_MAX);
  });
}

function joinScores(cells) {
  const out = cells.slice();
  while (out.length && (out[out.length - 1] === null || out[out.length - 1] === undefined)) out.pop();
  return out.map((c) => (c === null || c === undefined ? '' : String(c))).join(',');
}

function parseWorth(csv) {
  const t = trim(csv);
  if (!t) return [];
  return t.split(',').map((p) => {
    const n = parseIntStrict(p);
    return n === null ? 0 : clamp(n, 0, CELL_MAX);
  });
}

function derive(state) {
  const parsedInnings = parseIntStrict(get(state, 'ls.innings', '9'));
  const innings = clamp(parsedInnings === null ? 9 : parsedInnings, 1, MAX_COLUMNS);
  const fixed = get(state, 'ls.mode', 'free') === 'fixed';
  const worth = parseWorth(get(state, 'ls.worth', ''));
  const parsedExtra = parseIntStrict(get(state, 'ls.extraworth', '5'));
  const extraWorth = parsedExtra === null ? 5 : clamp(parsedExtra, 0, CELL_MAX);
  const extraOn = get(state, 'ls.extra', 'on') !== 'off';
  const cells = [parseScores(get(state, 'ls.t1scores', '')), parseScores(get(state, 'ls.t2scores', ''))];
  const cell = (t, i) => { const v = cells[t][i]; return v === undefined ? null : v; };
  const total = (t) => cells[t].reduce((sum, v) => sum + (v || 0), 0);
  const totals = [total(0), total(1)];

  let highest = -1;
  for (let i = 0; i < MAX_COLUMNS; i++) if (cell(0, i) !== null || cell(1, i) !== null) highest = i;
  let shown = Math.max(innings, highest + 1);

  // In free entry only Next closes a column, even if both scores are present.
  const stored = fixed ? null : parseIntStrict(get(state, 'ls.live', '0'));
  const advanced = stored !== null && stored >= 0 && stored <= MAX_COLUMNS ? Math.min(stored, shown) : 0;
  const done = (i) => fixed ? cell(0, i) !== null && cell(1, i) !== null : i < advanced;
  let firstOpen = 0;
  while (firstOpen < shown && done(firstOpen)) firstOpen++;
  if (firstOpen === shown && totals[0] === totals[1] && extraOn && shown < MAX_COLUMNS) shown++;

  const over = firstOpen === shown;
  const live = over ? null : firstOpen;
  const lead = totals[0] > totals[1] ? 0 : totals[1] > totals[0] ? 1 : null;
  const tiedAtCap = over && totals[0] === totals[1] && extraOn && shown === MAX_COLUMNS;
  return { innings, fixed, worth, extraWorth, extraOn, cells, cell, totals, shown, advanced, over, lead, live, done, tiedAtCap };
}

function columnWorth(d, i) {
  if (!d.fixed) return null;
  return i < d.innings && i < d.worth.length ? d.worth[i] : d.extraWorth;
}

function columnLabel(state, d, i) {
  if (i < d.innings) {
    const prefix = get(state, 'ls.collabel', '');
    return prefix ? `${prefix} ${i + 1}` : String(i + 1);
  }
  const extra = get(state, 'ls.extralabel', '');
  if (!extra) return String(i + 1);
  const ordinal = i - d.innings + 1;
  return ordinal === 1 ? extra : `${extra} ${ordinal}`;
}

export function buildPayload(state) {
  const d = derive(state);
  const columns = [];
  for (let i = 0; i < d.shown; i++) {
    columns.push({
      label: columnLabel(state, d, i),
      worth: columnWorth(d, i),
      state: i === d.live ? 'live' : d.done(i) ? 'done' : 'open',
      extra: i >= d.innings,
    });
  }
  const team = (t, nameKey, dflt) => {
    const scores = [];
    for (let i = 0; i < d.shown; i++) scores.push(d.cell(t, i));
    return { name: get(state, nameKey, dflt), scores, total: d.totals[t] };
  };
  const labels = LABEL_KEYS.map((key) => {
    const v = parseIntStrict(get(state, `ls.${key}.value`, '0'));
    return {
      key,
      name: get(state, `ls.${key}.name`, LABEL_NAMES[key]),
      value: v === null ? 0 : clamp(v, 0, CELL_MAX),
      on: get(state, `ls.${key}.on`, '1') !== '0',
    };
  });
  return {
    type: 'linescore:update',
    title: get(state, 'ls.title', ''),
    totalLabel: get(state, 'ls.totallabel', 'R'),
    mode: d.fixed ? 'fixed' : 'free',
    hidden: get(state, 'ls.hidden', '0') === '1',
    columns,
    teams: [team(0, 'ls.t1name', 'Visitor'), team(1, 'ls.t2name', 'Home')],
    lead: d.lead,
    over: d.over,
    labels,
    // For the control panel. Themes don't need this.
    settings: {
      innings: d.innings,
      worth: d.worth,
      extraWorth: d.extraWorth,
      extraOn: d.extraOn,
      colLabel: get(state, 'ls.collabel', ''),
      extraLabel: get(state, 'ls.extralabel', ''),
    },
  };
}

// ── Commands ─────────────────────────────────────────────────────────────────

// Same persisted field order and defaults as UndoFields in command.cs.
const SCORE_FIELDS = 7;
const UNDO_FIELDS = [
  ['ls.t1scores', ''], ['ls.t2scores', ''], ['ls.live', '0'],
  ['ls.mode', 'free'], ['ls.ball.value', '0'], ['ls.strike.value', '0'], ['ls.out.value', '0'],
  ['ls.innings', '9'], ['ls.worth', ''], ['ls.extraworth', '5'], ['ls.extra', 'on'],
  ['ls.collabel', ''], ['ls.extralabel', ''], ['ls.totallabel', 'R'], ['ls.title', ''], ['ls.hidden', '0'],
  ['ls.ball.on', '1'], ['ls.ball.name', 'Ball'], ['ls.strike.on', '1'], ['ls.strike.name', 'Strike'],
  ['ls.out.on', '1'], ['ls.out.name', 'Out'],
];

const escapeUndo = (s) => String(s).replaceAll('%', '%25').replaceAll('|', '%7C').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const unescapeUndo = (s) => s.replaceAll('%0A', '\n').replaceAll('%0D', '\r').replaceAll('%7C', '|').replaceAll('%25', '%');

function snapshot(state, preset) {
  const fields = preset ? UNDO_FIELDS : UNDO_FIELDS.slice(0, SCORE_FIELDS);
  return [preset ? 'preset' : 'score', ...fields.map(([key, dflt]) => escapeUndo(get(state, key, dflt)))].join('|');
}

function undoLines(state) {
  return String(get(state, 'ls.undo', '')).split('\n').filter((line) => {
    const fields = line.split('|');
    if (fields[0] === 'score') return fields.length === SCORE_FIELDS + 1;
    if (fields[0] === 'preset') return fields.length === UNDO_FIELDS.length + 1;
    return fields.length === 3;
  });
}

function pushUndo(state, snap) {
  const lines = undoLines(state);
  lines.push(snap);
  state['ls.undo'] = lines.slice(-UNDO_MAX).join('\n');
}

function setCell(state, t, i, v) {
  const key = t === 0 ? 'ls.t1scores' : 'ls.t2scores';
  const cells = parseScores(get(state, key, ''));
  while (cells.length <= i) cells.push(null);
  cells[i] = v;
  state[key] = joinScores(cells);
}

function clearScores(state) {
  state['ls.t1scores'] = '';
  state['ls.t2scores'] = '';
  state['ls.live'] = '0';
  for (const key of ['win', 'undo', 'next']) clearGuard(state, key);
}

const nowOf = (args) => parseMillis(args._now) ?? BigInt(Date.now());

// Only chat commands consume or extend a repeat window. Ignore panel
// timestamps saved by older actions when switching to the new guard.
const isChat = (args) => trim(args.commandId) !== '';

function refused(state, key, args) {
  if (!isChat(args) || get(state, `ls.last${key}from`, '') === 'panel') return false;
  const last = parseMillis(get(state, `ls.last${key}`, ''));
  if (last === null) return false;
  const since = nowOf(args) - last;
  return since >= 0 && since < CHAT_GUARD_MS;
}

function stamp(state, key, args) {
  if (!isChat(args)) return;
  state[`ls.last${key}`] = String(nowOf(args));
  state[`ls.last${key}from`] = 'chat';
}

function clearGuard(state, key) {
  state[`ls.last${key}`] = '';
  state[`ls.last${key}from`] = '';
}

function resetLabelValues(state) {
  for (const key of LABEL_KEYS) state[`ls.${key}.value`] = '0';
}

function applyPreset(state, which) {
  const sfl = which === 'sfl';
  state['ls.mode'] = sfl ? 'fixed' : 'free';
  state['ls.innings'] = sfl ? '3' : '9';
  state['ls.worth'] = sfl ? '10,10,20' : '';
  state['ls.extraworth'] = '5';
  state['ls.extra'] = 'on';
  state['ls.collabel'] = sfl ? 'SET' : '';
  state['ls.extralabel'] = sfl ? 'EXTRA' : '';
  state['ls.totallabel'] = sfl ? 'TOTAL' : 'R';
  state['ls.title'] = sfl ? 'TEAM BATTLE' : '';
  state['ls.hidden'] = '0'; // setting up a format means the board is wanted, even if last night ended on hide
  for (const key of LABEL_KEYS) {
    state[`ls.${key}.on`] = sfl ? '0' : '1';
    state[`ls.${key}.name`] = LABEL_NAMES[key];
  }
  resetLabelValues(state);
  clearScores(state);
}

const reject = message => ({ ok: false, warn: true, message });
const repeat = key => reject(`another ${key} landed under ${CHAT_GUARD_MS / 1000} seconds ago, so this looks like a repeat`);

// Iterate by Unicode code point, matching SetText in command.cs.
function setText(state, key, value) {
  const limit = key === 'ls.title' ? 80 : (key === 'ls.t1name' || key === 'ls.t2name') ? 64 : 24;
  let count = 0, end = 0;
  for (const character of value) {
    if (count === limit) {
      state[key] = value.slice(0, end);
      return { ok: true, warn: true, message: `${key.slice(3)} shortened to ${limit} characters.` };
    }
    end += character.length;
    count++;
  }
  state[key] = value;
  return { ok: true, warn: false };
}

// Like Command.Execute, split on the first literal space, keeping multi-word values.
function firstWord(text) {
  const at = text.indexOf(' ');
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}

function parseCommand(command, value, { rawInput, input0 }) {
  const [word, rest] = firstWord(trim(command).replace(/^[^\p{L}\p{Nd}]+/u, ''));
  const token = word.toLowerCase();
  if (!TOKENS.includes(token)) {
    const dispatch = trim(input0).toLowerCase();
    if (TOKENS.includes(dispatch)) return [dispatch, trim(firstWord(trim(rawInput))[1])];
  }
  return [token, trim(value ?? rawInput ?? rest)];
}

export function applyCommand(state, command, valueIn, args = {}) {
  if (args.__source === 'CommandCooldown')
    return reject('Ignored Command Cooldown. Use Command Triggered.');
  const [token, value] = parseCommand(command, valueIn, args);
  const before = derive(state);
  const result = run(state, token, value, args, before);
  if (result.ok && !before.tiedAtCap && derive(state).tiedAtCap)
    return { ok: true, warn: true, message: 'Still tied at the 12-column cap. The result is a draw.' };
  return result;
}

function run(state, token, value, args, d) {
  const scoring = (fn) => {
    const preset = token === 'preset';
    const snap = snapshot(state, preset);
    fn();
    if (snapshot(state, preset) !== snap) pushUndo(state, snap);
    return { ok: true, warn: false };
  };

  // A shorter grid can reopen an extra inning. Save its position with the
  // correction. On expansion keep the prior position, even on an old save
  // whose stored cursor was already beyond the last recorded inning.
  const keepPosition = (mayShrink) => {
    if (d.fixed) return;
    const position = mayShrink ? derive(state).advanced : d.advanced;
    if (get(state, 'ls.live', '0') !== String(position)) state['ls.live'] = String(position);
  };
  const editCell = (team, i, v) => scoring(() => {
    setCell(state, team, i, v);
    keepPosition(v === null);
  });

  const win = /^t([12])win$/.exec(token);
  if (win) {
    if (!d.fixed) return reject('winner commands need fixed points (`worth` or `preset sfl`)');
    if (d.live === null) return reject('the match is over');
    if (refused(state, 'win', args)) return repeat('win');
    const winner = Number(win[1]) - 1;
    stamp(state, 'win', args);
    return scoring(() => {
      setCell(state, winner, d.live, columnWorth(d, d.live));
      setCell(state, 1 - winner, d.live, 0);
    });
  }

  const step = /^t([12])([+-])$/.exec(token);
  if (step) {
    if (d.live === null) return reject("there's no live inning");
    const t = Number(step[1]) - 1;
    const cur = d.cell(t, d.live);
    if (step[2] === '-' && cur === null) return reject('nothing to take away');
    return editCell(t, d.live, clamp((cur ?? 0) + (step[2] === '+' ? 1 : -1), 0, CELL_MAX));
  }

  const direct = /^t([12])$/.exec(token);
  if (direct) {
    const invalid = () => reject(`expected an inning from 1 to ${MAX_COLUMNS} and a number or -`);
    const parts = value.split(/\p{White_Space}+/u);
    if (parts.length !== 2) return invalid();
    const n = parseIntStrict(parts[0]);
    if (n === null || n < 1 || n > MAX_COLUMNS) return invalid();
    let v = null;
    if (parts[1] !== '-') {
      v = parseIntStrict(parts[1]);
      if (v === null) return invalid();
      v = clamp(v, 0, CELL_MAX);
    }
    return editCell(Number(direct[1]) - 1, n - 1, v);
  }

  if (LABEL_KEYS.includes(token)) {
    if (!value) return reject('expected a number, on, off, or name <text>');
    const lower = value.toLowerCase();
    if (lower === 'on' || lower === 'off') { state[`ls.${token}.on`] = lower === 'on' ? '1' : '0'; return { ok: true, warn: false }; }
    if (/^name\p{White_Space}/iu.test(value)) return setText(state, `ls.${token}.name`, trim(value.slice(5)));
    const n = parseIntStrict(value);
    if (n === null) return reject('expected a number, on, off, or name <text>');
    state[`ls.${token}.value`] = String(clamp(n, 0, CELL_MAX));
    return { ok: true, warn: false };
  }

  switch (token) {
    case 'undo': {
      const lines = undoLines(state);
      if (!lines.length) return reject('nothing to undo');
      if (refused(state, 'undo', args)) return repeat('undo');
      const snap = lines.pop().split('|');
      // The old three-field lines have neither a tag nor escaping.
      const start = snap.length === 3 ? 0 : 1;
      for (let i = start; i < snap.length; i++) {
        state[UNDO_FIELDS[i - start][0]] = start === 0 ? snap[i] : unescapeUndo(snap[i]);
      }
      state['ls.undo'] = lines.join('\n');
      clearGuard(state, 'win'); // the correction comes straight after
      clearGuard(state, 'next');
      stamp(state, 'undo', args);
      return { ok: true, warn: false };
    }
    case 'next':
      if (d.fixed) return reject('`next` is for free entry: fixed points move on by themselves');
      if (d.live === null) return reject("there's no live inning");
      if (refused(state, 'next', args)) return repeat('next');
      stamp(state, 'next', args);
      return scoring(() => {
        if (d.cell(0, d.live) === null) setCell(state, 0, d.live, 0);
        if (d.cell(1, d.live) === null) setCell(state, 1, d.live, 0);
        state['ls.live'] = String(d.live + 1);
      });
    case 't1name': case 't2name': case 'title':
    case 'collabel': case 'extralabel': case 'totallabel':
      return setText(state, `ls.${token}`, value);
    case 'innings': {
      const n = parseIntStrict(value);
      if (n === null) return reject('innings needs a number');
      const innings = clamp(n, 1, MAX_COLUMNS);
      state['ls.innings'] = String(innings);
      keepPosition(innings < d.innings);
      if (d.fixed && innings > d.worth.length)
        return { ok: true, warn: true, message: `innings past the end of the points list take the extra's points (${d.extraWorth})` };
      return { ok: true, warn: false };
    }
    case 'worth': {
      const parts = value ? value.split(/\p{White_Space}+/u) : [];
      const list = [];
      let extra = null;
      for (const p of parts) {
        const x = /^x(.+)$/i.exec(p);
        const n = parseIntStrict(x ? x[1] : p);
        if (n === null) return reject('expected numbers, like 10 10 20 x5');
        if (x) extra = clamp(n, 0, CELL_MAX); else list.push(clamp(n, 0, CELL_MAX));
      }
      if (!list.length || list.length > MAX_COLUMNS) return reject('expected 1 to 12 numbers');
      state['ls.mode'] = 'fixed';
      state['ls.worth'] = list.join(',');
      state['ls.innings'] = String(list.length);
      if (extra !== null) state['ls.extraworth'] = String(extra);
      return { ok: true, warn: false };
    }
    case 'free':
      if (!d.fixed) return { ok: true, warn: false };
      return scoring(() => {
        state['ls.live'] = String(d.live === null ? d.shown : d.live);
        state['ls.mode'] = 'free';
      });
    case 'extra': {
      const lower = value.toLowerCase();
      if (lower !== 'on' && lower !== 'off') return reject('extra takes on or off');
      state['ls.extra'] = lower;
      return { ok: true, warn: false };
    }
    case 'preset': {
      const which = value.toLowerCase();
      if (which !== 'sfl' && which !== 'baseball') return reject('presets are sfl and baseball');
      return scoring(() => applyPreset(state, which));
    }
    case 'reset':
      return scoring(() => {
        clearScores(state);
        resetLabelValues(state);
      });
    case 'hide': state['ls.hidden'] = '1'; return { ok: true, warn: false };
    case 'show': state['ls.hidden'] = '0'; return { ok: true, warn: false };
    case 'setmany': {
      let any = false;
      const warnings = [];
      const text = { t1name: 'ls.t1name', t2name: 'ls.t2name', title: 'ls.title', collabel: 'ls.collabel', extralabel: 'ls.extralabel', totallabel: 'ls.totallabel', ballname: 'ls.ball.name', strikename: 'ls.strike.name', outname: 'ls.out.name' };
      for (const [arg, key] of Object.entries(text)) {
        if (args[arg] === undefined || args[arg] === null) continue;
        const result = setText(state, key, trim(args[arg]));
        if (result.warn) warnings.push(result.message);
        any = true;
      }
      if (warnings.length) return { ok: true, warn: true, message: warnings.join(' ') };
      return any ? { ok: true, warn: false } : reject('setmany got no fields');
    }
    default:
      return reject('unknown command');
  }
}
