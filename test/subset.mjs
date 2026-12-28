// Shared by verify-rules.mjs (the JS rules) and verify-cs.mjs (the real C#), so both
// judge the scenario table the same way.

export function parseScenarios(text) {
  const table = JSON.parse(text);
  if (!Array.isArray(table) || !table.length) throw new Error('Expected a non-empty test/scenarios.json table');
  for (const row of table) {
    if (!row?.name || !Array.isArray(row.steps) || !row.steps.length) {
      throw new Error('Each scenario needs a name and at least one step');
    }
  }
  // Some scenarios only inspect the initial board. The suite must still exercise Command.
  if (!table.some(row => row.steps.some(step => step.cmd))) throw new Error('No commands in test/scenarios.json');
  return table;
}

// An explicit empty value overrides rawInput. Omit the argument when the caller did.
export function commandArgs(step) {
  const args = { command: step.cmd, ...step.args };
  if (step.value !== undefined) args.value = step.value;
  if (step.source !== undefined) args.source = step.source;
  if (step.now !== undefined) args._now = step.now;
  return args;
}

// Deep subset: null when `actual` holds everything in `expected`, else where it differs.
// Arrays match by index, so an expected array may be shorter than the actual one.
export function subset(actual, expected, path = '') {
  if (expected === null || typeof expected !== 'object') {
    return actual === expected ? null : `${path || 'value'}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`;
  }
  if (actual === null || typeof actual !== 'object') return `${path || 'value'}: got ${JSON.stringify(actual)}, want an object`;
  for (const key of Object.keys(expected)) {
    const miss = subset(actual[key], expected[key], path ? `${path}.${key}` : key);
    if (miss) return miss;
  }
  return null;
}

// A refusal must leave the undo history and repeat guards alone even when the board looks identical.
// Both actions read an unset key and an empty string as the same cleared value.
function changedHistory(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (key !== 'ls.undo' && !key.startsWith('ls.last')) continue;
    if ((before[key] ?? '') !== (after[key] ?? '')) return key;
  }
}

// Commands are accepted by default. "unchanged" describes a refusal unless ok is explicit.
export function checkStep(step, payload, warned, previous, result) {
  if (step.cmd) {
    const want = step.ok ?? !step.unchanged;
    if (result.ok !== want) return `command returned ${result.ok}, want ${want}`;
    if (step.unchanged) {
      const changed = changedHistory(result.previousHidden, result.hidden);
      if (changed) return `${changed} changed on an unchanged step`;
    }
  }
  if (step.warn !== undefined && step.warn !== warned) return `warn: got ${warned}, want ${step.warn}`;
  if (step.unchanged && JSON.stringify(payload) !== JSON.stringify(previous)) return 'the payload changed, and it should not have';
  if (step.columns !== undefined && payload.columns.length !== step.columns) return `columns: got ${payload.columns.length}, want ${step.columns}`;
  if (step.live !== undefined) {
    const at = payload.columns.findIndex((c) => c.state === 'live');
    const got = at < 0 ? null : at;
    if (got !== step.live) return `live: got ${got}, want ${step.live}`;
  }
  return step.expect ? subset(payload, step.expect) : null;
}
