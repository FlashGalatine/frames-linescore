# Frames remediation plan

Reviewed 28 December 2026 against `aa50114` (package 0.1.0). Sprints 0–5 and 7 are complete on their review branches. The releases cover queue setup, verification, scoring, the action pair, the control panel, Ballpark and the setup guide. **Authentication remains deferred to the shared integration review.**

## Pre-merge corrections after 0.1.36

The shared scenarios now cover scoring and Undo after clearing a completed extra, changing the number of innings and loading a saved position beyond the last recorded extra. The panel tests cover delayed board updates, failed Push calls, unrelated updates during a save, confirmation after Undo and switching to fixed points while an innings change is queued.

The release checks and off-stream walkthrough below describe the tagged builds. To pick up the subsequent corrections on an installation already running 0.1.36, save and compile the updated Linescore Command and refresh the control panel and any local copies. Linescore Push has not changed.

## What the review reproduced

The existing JavaScript rules suite passed 35/35. The Windows C# suite compiled the generated actions against the test double for Streamer.bot and passed 58/58 on five consecutive runs. The mock transport suite and the generated-file check also passed.

Adding just the two cases below to a temporary copy of [the scenario table](../test/scenarios.json) at the reviewed revision produced **2 failures in 37 JavaScript scenarios and 2 failures in 60 C# checks**. Both implementations failed the same steps. Sprint 2 added these cases to the shared suite.

| Finding | Steps from a fresh board, using panel commands | Observed at `aa50114` |
| --- | --- | --- |
| FRM-02 | `preset baseball` → `innings 1` → `t1+` → `t1+` → `t2+` → `t2+` | The first point for team 2 ends the match at 2–1. The equalizer is refused. |
| FRM-03 | `preset sfl` → `t1-` → `t2-` | Each blank becomes zero. A 0–0 set advances the live index from 0 to 1. |

At the reviewed revision, [Derive](../actions/src/rules.cs) treated two recorded cells as a completed inning in both modes. The [increment and decrement branch](../actions/src/command.cs) converted a blank to zero before applying the change. [The JavaScript rules](../rules.mjs) shared both behaviors. The regression tests check the expected board at each step in both implementations.

## Delivery order

Use one release per implementation sprint. Stack the scoring and command changes so operators can update both generated actions together after Sprint 3. Sprint 5 can start after Sprint 1. Sprint 6 is deferred and does not block Sprint 7.

### 0. Check the action queue and setup (FRM-01)

**Verified in 0.1.14.** Both actions retained the blocking queue across a restart. A browser edit and a Twitch command each produced one board update. Both rapid changes arrived in order before and after restart. Each installation still needs its own [queue setup](../README.md#quick-start).

For Sprint 3, Streamer.bot 1.0.7 reported `CommandTriggered` and `CommandCooldown` as the two source names. With Auto Type enabled, Set Argument stored `3` as `System.Int64` and `TryGetArg<string>` returned true with the text `"3"`.

- Off stream, put **Linescore Command** and **Linescore Push** in the same dedicated blocking queue. Confirm that Command can call Push and return. Check one panel command and one moderator chat command for exactly one board update each. Send two distinct changes back to back, verify both survive in order, then restart and check the queue assignment.
- Record the trigger and cooldown values of `__source` and how `TryGetArg<string>` handles a numeric argument. Use those observations in Sprint 3. Verify which folders the HTTP server serves before editing or testing pages.
- Document the measured result, the queue, moderator permissions and Command Triggered setup in the README and generated headers. Run `npm run verify` and include the unreleased changes in the first tagged release.

### 1. Make the tests catch missing effects

**Verification baseline.** The original 58 C# checks all passed when Command's call to Push was removed in a disposable copy. The driver's own Push masked the missing update. Repeating that experiment after Sprint 1 caused 47 of 61 checks to fail. With the original action restored, the suite passes all 61 checks, alongside 38 JavaScript scenarios, 33 transport checks and 112 browser checks.

- In [the C# driver](../test/cs/Driver.cs), record the return value and messages emitted by Command **before** the extra Push used to read back the board. A successful scoring command emits one `linescore:update`. A refusal emits zero and leaves the board, undo history and repeat-guard timestamps unchanged. Count acknowledgements and errors separately.
- Run the compiled driver once per table, report compilation and launch failures clearly and reject an empty table. Include `node tools/build-actions.mjs --check` in verification on every platform. Run the C# checks on Windows and report skips elsewhere.
- Make the mock distinguish a queued request, a missing action, a failed Push and overlapping commands. Cover every `setmany` key, both teams, 21 undo attempts and switching to free entry after a match.
- **Before running the render suite**, move the invalid-port case to a fake socket. Use isolated mock ports, fail on occupied ports, pin the browser dependency and keep screenshots in scratch space by default.
- **Gate** — Run `npm run verify`, `npm run verify:cs` and `npm run verify:render` successfully five times on Windows. In a disposable copy, remove Command’s call to Push and rebuild. The C# test must detect the missing update. The five baseline C# passes alone do not meet this gate.

### 2. Correct the scoring rules (FRM-02, FRM-03, FRM-04, FRM-11)

**Verified in 0.1.22.** The Windows run passed 61 JavaScript scenarios, 35 transport checks, 79 compiled C# checks and 112 browser checks. Both generated actions match [their sources](../actions/src). The new free-entry and blank-minus cases failed in both implementations before the fixes. The mock also distinguishes an omitted value from an explicit empty value over both HTTP and WebSocket.

| Case | Required result |
| --- | --- |
| FRM-02, last free-entry inning | At **both** 2–1 and 2–2, assert one column, `live: 0` and `over: false`. Both teams can keep scoring. A tie alone must not create an extra inning. |
| `next` at 2–1 | End the match with team 1 leading and no live column. In a separate case, verify that `next` still fills a missing score with zero. |
| `next` at 2–2 | With extras enabled, open exactly one extra inning at index 1. With extras off, end in a draw. At the 12-column cap, end a tie as a draw without adding a column. Keep automatic progression in fixed-points mode. |
| FRM-03, empty cell | Test each minus independently and then together. Refuse each with “nothing to take away”. Both scores stay `null`, set 1 remains live and no update, undo entry or guard change occurs. Test an explicit zero and a valid decrement separately. |
| FRM-04, undo | Restore scores, live position, mode and all three counts. Undoing a preset also restores the previous format, labels and title. Read existing three-field snapshots. Cover preset, free entry and New match with counts set. |
| FRM-11, input parity | Use the same cases for dispatch, dedicated chat commands and Stream Deck arguments. Compare integer parsing, multiline labels and missing or invalid timestamps. |

The shared cases now cover `next` through a tie, the 12-column cap, extra labels, fixed-points progression and zero-fill. Separate scenarios cover blank subtraction and recorded zero. Preset undo restores the original format and visibility, including labels with line breaks or field separators. The live update and off-stream checks remain in Sprint 3.

### 3. Finish the actions and update both together (FRM-05, FRM-06, FRM-07, FRM-12)

**Verified in 0.1.27.** Generated parity passed along with 73 JavaScript scenarios, 40 transport checks, 97 compiled C# checks and 112 browser checks. Both actions compiled and were saved together on the blocking queue. Their saved sources match the generated pair.

**Off-stream results.** All 25 local WebSocket steps matched the expected results. Three innings ended at 3–2 on Next. In the one-inning case 2–1 and 2–2 stayed live until Next opened the extra. Both blank minuses were refused. Two consecutive explicit wins scored 20 points and two undos reversed them. All 22 accepted commands sent one update each. The three refusals sent none. Every request had one matching acknowledgement. The board and original undo history were restored.

**Input checks accepted.** The maintainer accepted the local WebSocket dispatch and explicit button tests in place of posting to moderator chat and pressing a physical Stream Deck key. Only the compiled tests verified the cooldown branch and forced Push failures.

- Apply the 30-second guard only to chat runs carrying `commandId`. Exercise chat repeats at the boundary and mixed chat, panel, hotkey and Stream Deck sequences. Keep `_now` test-only and ignore cooldown triggers using the value observed in Sprint 0.
- Limit team names to 64 characters, the title to 80 and labels and count names to 24. Warn on truncation. Cover numeric arguments using the observed conversion behavior.
- Log exceptions and failed Push calls and emit `linescore:error`. For FRM-08, return exactly one `linescore:ack` with `rid`, `ok` and `message` for each request carrying a request ID, including a negative acknowledgement for a refusal. Distinguish a saved change whose broadcast failed from a rejected command.
- **Gate** — Rebuild, check generated files and run all suites. Re-paste **both** actions once, then Save and Compile each. Off stream, play through the final inning, try a blank minus, check undo and press a Stream Deck key twice. Confirm the expected board and message counts.

### 4. Keep panel edits until confirmed (FRM-08, FRM-09)

[The panel](../frames-shared/control.html) now uses a unique request ID for each command. A queued `DoAction` reply confirms receipt only. [The browser tests](../test/panel-acks.mjs) control the order of receipts, board updates, errors and acknowledgements.

1. Give each command a unique `rid`. With an acknowledgement-capable action, only a matching `linescore:ack` settles the command. Preserve edits on refusal, disconnect or timeout. On success clear only the submitted values that have not been edited again. Display nonempty messages even on success. A saved edit can have a failed Push, with error events before its positive acknowledgement. Ignore late or unrelated replies and avoid automatic replay.
2. Test the **first Set** on connect. Change the title, queue a score increment, deliver an unrelated board update, then reject the title. The edit must survive, the increment must wait for the matching response and the refusal reason must be visible. Repeat after a successful command, reconnect and timeout. Test a matching success and an edit made while waiting.
3. Keep compatibility with older actions in a separately identified legacy mode. Silence or the next board update cannot establish that an action is old. Test missing actions, a Default queue warning and three seconds without state.
4. Mark edited fields, clear that mark when the live value is restored, ignore held keys and restore invalid numbers without sending them. Check rapid inning adjustments, changing scoring modes, New match confirmation when only counts are set and **End match** on the last free-entry inning.

**Compatibility.** The default panel expects the Sprint 3 action pair. The explicit `legacy=1` option also passed a separate browser check against the 0.1.22 mock without acknowledgements. Deploy `frames-shared`, update any bundled local copy and reload the dock.

### 5–7. Finish the theme, documentation and release

- **5 · FRM-10** — Complete. All three skins passed the heading, contrast and width checks with “SET 10”, “OVERTIME”, a 60-character title and mixed-length counts. The maintainer approved Green, Crosley and LED in OBS. The screenshots were regenerated and the served theme files verified.
- **6 · FRM-13** — Defer authentication to the shared integration review.
- **7 · FRM-14** — Complete. The [setup guide](../README.md#quick-start) covers limits, presets, reset, confirmation behavior, Windows ports and what the shared tests verify. The [theming guide](THEMING.md#svg-and-fonts) includes a working SVG example and local font instructions.

**Off-stream walkthrough.** From a clean ZIP, checked generated files against the two installed actions and compared all eight runtime files with the HTTP responses. Verified the loopback servers, blocking queue, command binding and moderator permissions on the existing Streamer.bot 1.0.7 installation. Each page requested one Push and received one update. The board kept its current visibility. The four scoring commands ran on a separate mock and produced a 10–0 lead with SET 2 live. No live scores, permissions or action settings were changed.

**Assets.** Edge received both test assets as `application/octet-stream` from Streamer.bot. The direct SVG image failed to decode. The guide's data URL displayed the same SVG and the WOFF2 loaded through CSS.
