// Drive the real panel, with an in-page socket so receipts, updates and replies
// can be delivered in adversarial order. The shared mock page also blocks live ports.
import { buildPayload, createState } from '../rules.mjs';

function fakeTransport() {
  const wire = window.wire = { commands: [], pushes: [] };
  window.WebSocket = class {
    static OPEN = 1;
    constructor() {
      wire.current = this;
      this.readyState = 0;
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(text) {
      const req = JSON.parse(text);
      if (req.request === 'Subscribe') {
        queueMicrotask(() => this.receive({ id: req.id, status: 'ok' }));
      } else if (req.action.name === 'Linescore Push') wire.pushes.push(req);
      else if (req.action.name === 'Linescore Command') wire.commands.push(req);
      else throw new Error('Unexpected panel request ' + text);
    }
    receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
    close() { this.readyState = 3; this.onclose(); }
  };
}

export async function verifyPanelAcks(browser, controlUrl, check, newPage) {
  console.log('\n[panel command acknowledgements]');
  const page = await newPage(browser, { viewport: { width: 460, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.addInitScript(fakeTransport);
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-01-01T00:00:10Z'));
    const tick = ms => page.clock.runFor(ms);
    const read = () => page.evaluate(() => ({
      commands: wire.commands, pushes: wire.pushes,
      status: document.querySelector('#status').textContent,
      title: document.querySelector('#title').value,
      dirty: document.querySelector('#title').classList.contains('dirty'),
      team: document.querySelector('#t1name').value,
      teamDirty: document.querySelector('#t1name').classList.contains('dirty'),
    }));
    const event = data => page.evaluate(d => wire.current.receive({
      event: { source: 'General', type: 'Custom' }, data: d,
    }), data);
    const reply = (req, args = { queueName: 'Frames' }) => page.evaluate(
      m => wire.current.receive(m), { id: req.id, status: 'ok', args });
    const missing = (req, error) => page.evaluate(
      m => wire.current.receive(m), { id: req.id, status: 'error', error });
    const ack = (req, ok, message = '') => event({ type: 'linescore:ack', rid: req.args.rid, ok, message });
    const board = seed => event(buildPayload(createState({ 'ls.title': 'Live', 'ls.t1name': 'East', ...seed })));
    const update = (title = 'Live', team = 'East') => board({ 'ls.title': title, 'ls.t1name': team });
    const click = selector => page.evaluate(s => document.querySelector(s).click(), selector);
    const savedWithoutPush = async req => {
      await event({ type: 'linescore:error', message: 'Push failed' });
      await ack(req, true, 'Saved, but Linescore Push failed. Refresh the board without repeating the command.');
    };
    const edit = (field, value) => page.evaluate(([id, text]) => {
      const box = document.getElementById(id);
      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }, [field, value]);
    const submit = async title => {
      await edit('title', title);
      await click('[data-set]');
      await tick(150);
      return (await read()).commands.at(-1);
    };
    const score = () => page.evaluate(() => {
      const cell = document.querySelector('input[data-team="1"][data-col="0"]');
      cell.value = '1';
      cell.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const open = async (legacy = false) => {
      const url = new URL(controlUrl);
      if (legacy) url.searchParams.set('legacy', '1');
      await page.goto(url.href);
      await tick(10);
      return (await read()).pushes.at(-1);
    };
    const refusedSet = async label => {
      const title = 'Pending ' + label;
      const before = (await read()).commands.length;
      const req = await submit(title);
      check(label + ' sends Set with a request ID', req?.args.command === 'setmany' &&
        req.args.title === title && typeof req.args.rid === 'string' && !!req.args.rid);
      await reply(req);
      await score();
      await update('Changed elsewhere');
      await event({ type: 'linescore:error', message: 'Other action failed' });
      await event({ type: 'linescore:ack', rid: 'someone-else', ok: true, message: '' });
      await tick(550); // past the old 400 ms fallback
      let view = await read();
      check(label + ' keeps the edit and holds the next command through unrelated traffic',
        view.commands.length === before + 1 && view.dirty && view.title === title, view.status);
      await ack(req, false, 'Title refused <b>here</b>');
      await tick(150);
      view = await read();
      const next = view.commands.at(-1);
      check(label + ' shows the refusal, keeps the draft and releases exactly one score',
        view.title === title && view.dirty && view.status.includes('Title refused <b>here</b>') &&
        view.commands.length === before + 2 && next.args.command === 't1' && next.args.value === '1 1',
        view.status);
      await ack(req, true, 'Late success');
      await update('Changed again');
      await ack(next, true);
      view = await read();
      check(label + ' ignores late success for the refused edit', view.title === title &&
        view.dirty && !view.status.includes('Late success'));
    };

    const initial = await open();
    await reply(initial);
    await update();
    await refusedSet('first command');
    const accepted = await submit('Confirmed');
    await update('Confirmed');
    check('the submitted text still awaits its own ack even if an update matches', (await read()).dirty);
    await ack(accepted, true);
    await update('New title');
    let view = await read();
    check('matching success lets fresh board data reach the field', !view.dirty && view.title === 'New title');
    await refusedSet('after success');

    await edit('t1name', 'Submitted team');
    const mixed = await submit('Earlier edit');
    await edit('title', 'Later edit');
    await update('Earlier edit', 'Submitted team');
    await ack(mixed, true);
    await update('Fresh', 'Chat team');
    view = await read();
    check('success clears only unchanged submitted fields', view.title === 'Later edit' &&
      view.dirty && !view.teamDirty && view.team === 'Chat team');
    await edit('t1name', 'Temporary');
    check('the panel marks an edited field', (await read()).teamDirty);
    await edit('t1name', 'Chat team');
    await update('Fresh', 'New name');
    const reverted = await submit('Unrelated');
    view = await read();
    check('reverting to live releases the field and excludes it from the next Set',
      !view.teamDirty && view.team === 'New name' && !Object.hasOwn(reverted.args, 't1name'));
    await update('Unrelated', 'New name');
    await ack(reverted, true);

    const lost = await submit('Keep on disconnect');
    await score();
    const sent = (await read()).commands.length;
    await page.evaluate(() => wire.current.close());
    await tick(2300);
    await update();
    await ack(lost, true);
    await tick(200);
    view = await read();
    check('reconnect preserves the draft and never replays a command', view.pushes.length === 2 &&
      view.commands.length === sent && view.dirty && view.title === 'Keep on disconnect');
    await refusedSet('after reconnect');

    const stalled = await submit('Keep on timeout');
    await score();
    const count = (await read()).commands.length;
    await tick(3100);
    await update();
    await ack(stalled, true);
    await tick(200);
    view = await read();
    check('timeout keeps the draft, reports uncertainty and drops queued actions', view.dirty &&
      view.title === 'Keep on timeout' && view.commands.length === count &&
      /timeout|timed out|unknown|uncertain|unconfirmed|not confirmed|no acknowledgement/i.test(view.status), view.status);
    await refusedSet('after timeout');
    const warning = await submit('Saved edit');
    await update('Unrelated edit');
    await event({ type: 'linescore:error', message: 'Push failed' });
    await ack(warning, true, 'Saved, refresh without repeating');
    view = await read();
    check('a saved edit with failed Push keeps the saved text and shows the warning', !view.dirty &&
      view.title === 'Saved edit' &&
      view.status.includes('Saved, refresh without repeating'), view.status);
    const ids = view.commands.map(c => c.args.rid);
    check('request IDs are distinct across reconnects', new Set(ids).size === ids.length);

    const absent = await submit('Missing action');
    await missing(absent, 'Linescore Command was not found');
    view = await read();
    check('a missing Command is reported without clearing the edit', view.dirty &&
      view.title === 'Missing action' && /not found|missing|unavailable|compil/i.test(view.status), view.status);
    const sync = await open();
    await missing(sync, 'Linescore Push was not found');
    view = await read();
    check('a missing Push is reported', /Push/i.test(view.status) &&
      /not found|missing|unavailable|compil/i.test(view.status), view.status);
    await reply(await open());
    await tick(3100);
    view = await read();
    check('queued Push without state warns after three seconds', /no state received/i.test(view.status), view.status);
    await update();
    const queued = await submit('Default test');
    await reply(queued, { queueName: 'Default' });
    view = await read();
    check('Default queue warns without settling the edit', /Default/.test(view.status) && view.dirty, view.status);

    await reply(await open());
    await update('Initial');
    const firstEdit = await submit('Submitted');
    await edit('title', 'Initial');
    await update('Submitted');
    await ack(firstEdit, true);
    view = await read();
    check('returning to the previous value while Set is pending preserves the newer draft',
      view.title === 'Initial' && view.dirty);
    await page.evaluate(() => {
      const out = document.querySelector('[data-label-value="out"]');
      out.value = '2';
      out.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#new-match').click();
    });
    await tick(150);
    const countEdit = (await read()).commands.at(-1);
    await ack(countEdit, true);
    await tick(150);
    check('New match requires confirmation while a changed count still awaits its update',
      countEdit.args.command === 'out' && /again/i.test(await page.textContent('#new-match')) &&
      !(await read()).commands.some(c => c.args.command === 'reset'));

    const startBlank = async () => {
      await reply(await open());
      await update();
    };
    for (const [button, command] of [['#new-match', 'reset'], ['[data-preset="sfl"]', 'preset']]) {
      await startBlank();
      await click('#undo');
      await click(button);
      const undo = (await read()).commands[0];
      await board({ 'ls.t1scores': '10' });
      await ack(undo, true);
      await tick(750);
      check(command + ' waits for confirmation when Undo restores a score',
        undo.args.command === 'undo' && (await read()).commands.length === 1 && /again/i.test(await page.textContent(button)));
      await click(button);
      await tick(150);
      view = await read();
      check(command + ' proceeds on the second click after Undo',
        view.commands.length === 2 && view.commands[1].args.command === command);
    }

    await startBlank();
    await click('#undo');
    await update('Unrelated');
    await tick(200);
    await ack((await read()).commands[0], true);
    await click('#new-match');
    await board({ 'ls.t1scores': '10' });
    await tick(150);
    check('an unrelated blank update before the Undo acknowledgement cannot authorize a reset',
      (await read()).commands.length === 1 && /again/i.test(await page.textContent('#new-match')));

    await startBlank();
    const pendingTitle = await submit('Round two');
    await click('#new-match');
    await board({ 'ls.t2scores': '0' });
    await ack(pendingTitle, true);
    await tick(200);
    check('a score arriving while a one-click reset waits requires confirmation at dispatch',
      (await read()).commands.length === 1 && /again/i.test(await page.textContent('#new-match')));

    await startBlank();
    await page.evaluate(() => {
      const out = document.querySelector('[data-label-value="out"]');
      out.value = '2';
      out.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const out = (await read()).commands[0];
    await savedWithoutPush(out);
    await click('#new-match');
    await tick(150);
    check('New match guards a saved count even when the board update failed',
      out.args.command === 'out' && out.args.value === '2' && (await read()).commands.length === 1 &&
      /again/i.test(await page.textContent('#new-match')));
    await startBlank();
    await click('#new-match');
    await tick(150);
    check('one click starts a new match on a confirmed blank board', (await read()).commands[0]?.args.command === 'reset');

    for (const failedPush of [false, true]) {
      await startBlank();
      const saved = await submit('Saved');
      if (failedPush) await savedWithoutPush(saved);
      else await ack(saved, true);
      await submit('Live');
      await update('Saved');
      await tick(150);
      view = await read();
      check('Set can restore the previous title after ' + (failedPush ? 'a failed Push' : 'an early acknowledgement'),
        view.title === 'Live' && view.dirty && view.commands.length === 2 &&
        view.commands[1].args.command === 'setmany' && view.commands[1].args.title === 'Live');
    }

    await startBlank();
    const savedTitle = await submit('Saved');
    await update('Live', 'Another team');
    await ack(savedTitle, true);
    await submit('Live');
    await update('Saved');
    view = await read();
    check('an unrelated team update cannot settle a title edit before its board arrives',
      view.title === 'Live' && view.dirty && view.commands.length === 2 && view.commands[1].args.title === 'Live');

    await startBlank();
    const firstTitle = await submit('Saved');
    await edit('title', 'Another draft');
    await savedWithoutPush(firstTitle);
    await submit('Live');
    await update('Saved');
    view = await read();
    check('editing before the failed Push does not make the old live title a clean value',
      view.title === 'Live' && view.dirty && view.commands.length === 2 && view.commands[1].args.title === 'Live');

    await startBlank();
    await click('#innings-down');
    await click('#innings-down');
    await update('Unrelated');
    await tick(200);
    await ack((await read()).commands[0], true);
    await board({ 'ls.innings': '8' });
    await tick(150);
    view = await read();
    check('a title update before the first acknowledgement cannot make the second minus reuse nine',
      view.commands.length === 2 && view.commands[1].args.value === '7');

    await startBlank();
    await click('#innings-down');
    await click('#mode-fixed');
    const decrease = (await read()).commands[0];
    await board({ 'ls.innings': '8' });
    await ack(decrease, true);
    await tick(150);
    view = await read();
    check('switching to fixed points after minus keeps the eight remaining innings',
      decrease.args.command === 'innings' && decrease.args.value === '8' && view.commands.length === 2 &&
      view.commands[1].args.command === 'worth' && view.commands[1].args.value === '5 5 5 5 5 5 5 5 x5');

    await startBlank();
    await click('#innings-down');
    await click('#innings-down');
    const firstMinus = (await read()).commands[0];
    await savedWithoutPush(firstMinus);
    await tick(200);
    check('a second minus waits when the first saved without a board update',
      firstMinus.args.value === '8' && (await read()).commands.length === 1);
    await board({ 'ls.innings': '8' });
    await tick(150);
    view = await read();
    check('a fresh board resumes the second minus exactly once from eight',
      view.commands.length === 2 && view.commands[1].args.command === 'innings' && view.commands[1].args.value === '7');

    await startBlank();
    await click('#innings-down');
    await click('#innings-down');
    await savedWithoutPush((await read()).commands[0]);
    await tick(3300);
    await board({ 'ls.innings': '8' });
    await tick(200);
    view = await read();
    check('a failed refresh cancels waiting commands before a late update',
      view.pushes.length === 2 && view.commands.length === 1 && /cancel/i.test(view.status));

    await reply(await open(true));
    await update();
    const legacy = await submit('Legacy');
    await reply(legacy);
    await score();
    await update('Legacy');
    await tick(170);
    view = await read();
    check('explicit legacy mode releases on an old-style update', !view.dirty &&
      view.commands.length === 2 && view.commands[1].args.command === 't1');
    await tick(500);
    const last = await submit('Old timeout');
    check('legacy mode can send after old action silence', last.args.title === 'Old timeout');
    check('acknowledgement tests have no browser errors', errors.length === 0, errors.join(', '));
  } finally {
    await page.close();
  }
}
