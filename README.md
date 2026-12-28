# Frames

**A Streamer.bot-native line score** for OBS, Streamlabs Desktop, XSplit, or any streaming app with a browser source: team names, a column per inning, and a total, driven from **Twitch chat**, a **Stream Deck**, **hotkeys**, or a small **browser control panel**. No dedicated server: Streamer.bot serves the overlay and holds the state.

![The Ballpark board](docs/ballpark.png)

It runs baseball-style scoring, where any team can score any number in any inning, and team formats like the Street Fighter League's, where each set is worth fixed points and a tie adds a tie-breaker. (A frame is baseball's word for an inning, and a fighting game's unit of time.)

| | |
|---|---|
| **Overlay** | the bundled **Ballpark** theme, with two CSS-only skins, or [your own](docs/THEMING.md) |
| **Scoring** | fixed points per inning with one-click winners, or free entry |
| **Ties** | another inning appears by itself, unless you turn that off |
| **Counts** | Ball, Strike and Out, each of which can be switched off or renamed |
| **State** | Streamer.bot global variables, which persist across restarts |
| **Control** | chat commands, Stream Deck, hotkeys, and `frames-shared/control.html` |
| **Needs** | Streamer.bot (built for 1.0.7) and a streaming app with a Chromium browser source. The optional mock uses Node.js 18+. Use Node.js 20+ for the browser test tools. |

## Quick start

First, get the code onto the machine that runs Streamer.bot, either with

```bash
git clone https://github.com/FlashGalatine/frames-linescore.git
```

or with **<> Code → Download ZIP** on the repo page, extracted somewhere. `<repo>` below means that folder.

1. **WebSocket Server:** Streamer.bot → *Servers/Clients → WebSocket Server*: enable, `127.0.0.1:8080`, authentication **off**. Frames doesn't speak Streamer.bot's authentication, like the other plugins in this family, so anything that can reach this port can run your actions. **Keep it bound to `127.0.0.1`**, never to a LAN address. (If the port is taken, run it elsewhere and add `?sbport=<port>` to every URL below.)
2. **HTTP Server:** *Servers/Clients → HTTP Server*: enable, `127.0.0.1:7474`, and add two Path → Folder mappings:

   | Path | Folder |
   |---|---|
   | `frames-themes` | `<repo>\frames-themes` |
   | `frames-shared` | `<repo>\frames-shared` |

3. **Two actions:** Actions → new action named **exactly** `Linescore Push`; add a sub-action *Core → C# → Execute C# Code*; paste [`actions/linescore-push.cs`](actions/linescore-push.cs); **Compile**. Repeat for `Linescore Command` with [`actions/linescore-command.cs`](actions/linescore-command.cs). Both compile with **no added references**. The names matter: panels run `Linescore Push` on connect, and `Linescore Command` runs it by name.

   **Put both actions in one blocking queue.** In Streamer.bot's action queues, create a queue named `Frames`, enable **Blocking** and assign both `Linescore Command` and `Linescore Push` to it. Leave the global `Default` queue unchanged. If you already have both actions, just change their queue assignments. No new paste is needed for this step.

   This keeps simultaneous commands from sharing arguments and losing a score change. On Streamer.bot 1.0.7, a standalone test action mixed arguments in 25 of 25 trials on the nonblocking Default queue and 0 of 25 on a blocking queue. With both Frames actions on the blocking queue, a panel **Set** produced one board update. Two back-to-back name changes sent over WebSocket produced two updates in order, both before and after a restart.

4. **Your streaming app:** add a Browser Source at its native size:

   ```
   http://127.0.0.1:7474/frames-themes/ballpark/panels/board-1200x260.html     (1200×260)
   ```

5. **Chat:** create a command `!ls` (Commands tab), and set its permission to **Moderators**. This is the only thing stopping any viewer from changing the board: the action trusts whoever Streamer.bot lets through. Add anyone else who should score, such as a tournament organizer, to the command's allowed users. Then, the step that's easy to miss, open the `Linescore Command` action and add a trigger: *Core → Commands → **Command Triggered***, then pick `!ls`. Not *Command Cooldown*, which sits right beside it and looks the same once it's added.
6. **Drive it:**

   ```
   !ls preset sfl
   !ls t1name Team East Coast
   !ls t2name Team West Coast
   !ls t1win
   ```

A panel added mid-match paints immediately, because on connect it asks Streamer.bot to re-broadcast the current state.

**Check the queue off stream.** With the [control panel](#the-control-panel) connected, note the current team names. Change one from the panel and the other with a moderator command such as `!ls t2name West`. Each command should finish and produce one board update (`linescore:update`). Repeat the two changes back to back and check that both names stick. Restore the original names and confirm that both actions still use the blocking queue after restarting Streamer.bot.

## Commands

Everything runs through the one parametric `Linescore Command` action. In chat, each of these follows `!ls`. Team tokens are `t1` (the top row) and `t2`.

| `command` | `value` | Effect |
|---|---|---|
| `t1win` `t2win` | none | Fixed points: that team wins the live inning and gets its points, the other team gets 0, and the live inning moves on |
| `undo` | none | Restores scores, live inning, scoring mode and all three counts, up to 20 steps. Includes `free`, `reset` and `preset`. Undoing a preset also restores the format and visibility |
| `t1` `t2` | `3 20` | Sets that team's inning 3 to 20. `3 -` clears the cell. Any number from 0 to 99 |
| `t1+` `t1-` `t2+` `t2-` | none | Add or subtract one point in the live inning. Minus on a blank is refused. A recorded zero stays at zero |
| `next` | none | Closes the live free-entry inning, filling blank scores with 0. Advances to the next inning or ends the match |
| `t1name` `t2name` | text | Renames a team, exactly as typed |
| `innings` | number | The number of regular innings, 1 to 12 |
| `worth` | `10 10 20 x5` | Switches to fixed points, one value per inning, with `x` marking the extra's. This also sets the innings count |
| `free` | none | Switches to free entry |
| `extra` | `on` or `off` | Whether a tie adds another inning. With it off, a tie stands as a draw |
| `ball` `strike` `out` | `2`, `on`, `off`, `name Games` | Sets a count, shows or hides it, or renames it. Commands keep using the original word |
| `title` `collabel` `extralabel` `totallabel` | text | The board's title, the column prefix (`SET` gives SET 1), the extra's label and the total's label |
| `preset` | `sfl` or `baseball` | Applies a format, below. It clears the scores, keeps the team names, and shows the board if it was hidden |
| `reset` | none | A new match: clears the scores and the counts' values. Names, format and labels stay |
| `hide` `show` | none | Hides or shows the board |

There's one panel-only command, **`setmany`**, which applies several text fields in one call (`t1name`, `t2name`, `title`, `collabel`, `extralabel`, `totallabel`, `ballname`, `strikename`, `outname`), because Streamer.bot can bleed the arguments of two calls that land within a few milliseconds. Chat and Stream Deck never need it.

A rejected command changes nothing and logs a warning in **Streamer.bot → Logs**. It doesn't reply in chat.

Team names are limited to 64 characters, the title to 80, and column labels and count names to 24. Frames trims surrounding whitespace, counts Unicode code points and logs which fields it shortened. The same limits apply to `setmany`.

Individual count edits don't use an undo step. Undo restores the counts from just before the scoring change. Team names survive undo. Older history entries restore only the scores and live inning they saved.

**Chat styles.** Either the one dispatch command above (`!ls t1win`) or a dedicated command per action (`!t1win`, `!undo`…), each added as a trigger on `Linescore Command`.

**Stream Deck / hotkeys.** Make a wrapper action per button: *Set Argument* `command` = `t1win` → *Run Action* `Linescore Command`, and bind the key to the wrapper.

**Chat repeats.** Only calls with a nonblank `commandId` start or check a 30-second repeat window. Chat wins share one window. Chat `undo` and `next` each have their own. At exactly 30 seconds a repeat is allowed. Undo clears the win and next windows for corrections. Panel clicks, hotkeys and Stream Deck presses can still score immediately, so coordinate with moderators to avoid entering a result twice.

**Automation clients.** Give each command a unique nonempty string `rid`. The queue reply confirms receipt. A separate `linescore:ack` carries that same `rid`, a boolean `ok` and a string `message`. Without a request ID, the action sends no acknowledgement.

- A refusal returns `ok: false` with a reason and sends no board update.
- A saved command returns `ok: true`. Read the message even on success. It can report shortened fields or a failed Push after the change was saved. Refresh the board without repeating the command.
- An execution failure can leave a partial change. Check the saved board before retrying. An error event, an unrelated update or a timeout cannot confirm the outcome of a particular request.

## Two ways to score

**Fixed points: a Street Fighter League style Team Battle.** `!ls preset sfl` sets three sets worth 10, 10 and 20, and a tie-breaker worth 5 if it's tied:

| | SFL | Baseball (a fresh install) |
|---|---|---|
| Mode | fixed | free |
| Innings | 3 | 9 |
| Points | 10, 10, 20; extra 5 | none |
| Column labels | SET 1, SET 2, SET 3, EXTRA | 1 … 9, then 10 … |
| Total's label | TOTAL | R |
| Title | TEAM BATTLE | blank |
| Ball / Strike / Out | off | on |

Run `!ls t1win` or `!ls t2win` as each set ends. At 20-20 the EXTRA column appears by itself. For a different format, use `!ls worth 5 5 10 10 x3`.

**Free entry (baseball).** Both teams can keep scoring until you run `!ls next`, even in the last inning. For example, at 2–1 you can still run `!ls t2+` to tie the game. Run `!ls next` to finish the inning. A tie at the end opens one extra inning unless extras are off or the board has reached 12 columns, in which case the match ends in a draw.

When upgrading, check the highlighted inning on a saved free-entry board. Older actions could display a finished match before you pressed **Next**. The updated actions use the saved position, so you may need to finish that inning with **Next**.

## The control panel

![Control panel](docs/control-panel.png)

Open **`http://127.0.0.1:7474/frames-shared/control.html`** in a browser tab, or in OBS add it as a **Custom Browser Dock**. It has team names, an editable grid, winner buttons, Undo, the format, the labels and New match. It drives the same `Linescore Command` over Streamer.bot's WebSocket and reflects live state, so it never fights chat or a Stream Deck.

- **It works on the streaming PC only.** Moderators and TOs elsewhere use chat.
- An amber edge marks unsaved text. **Set** or Enter in a text field submits all edited fields together. Returning a field to its current value lets it follow the board again.
- The panel waits for the matching acknowledgement. A refusal keeps the draft and shows the reason. Changes you type while waiting survive confirmation of the earlier edit.
- If the connection drops or a command times out, check the board before retrying. Queued commands are cancelled and never replayed automatically. If Push fails after a saved change, refresh the board without repeating the command.
- A double-click counts once except on the innings stepper. A held Enter cannot repeatedly undo or confirm a reset. Unfinished or out-of-range numbers revert locally. Delete the entire score and leave the box to clear a cell.
- **New match** requires a second click when scores or counts exist. Presets require confirmation when scores exist. **End match** closes the final free-entry inning and can open an extra on a tie.
- While both names are still the defaults, the panel says that some themes stay hidden until real team names are set. Ballpark shows them; a theme like NFC's doesn't, so Show board can look like it did nothing.
- If the push action fails, its error appears in the status line until the next good update.

**Updating a dock.** Copy `frames-shared` to the served location and reload the dock. If the dock points to a local copy, update that file too. The panel expects the paired 0.1.27 or later actions. A warning about the Default queue means both actions should be assigned to the same blocking Frames queue. If no state arrives within three seconds, check that Linescore Push exists and compiles.

**Older installations.** Append `?legacy=1` to the control URL (or `&legacy=1` after another parameter). Legacy mode uses board updates and a short timeout. It cannot reliably identify which operator caused an update or explain refusals. Remove this option after installing the paired actions. The panel never switches modes on its own.

## Make it yours

Ballpark is one look. [docs/THEMING.md](docs/THEMING.md) covers the contract, a complete theme from scratch, and CSS-only reskins. Two ship with Ballpark: add `?skin=crosley` or `?skin=led` to the source's URL.

![The Crosley skin](docs/ballpark-crosley.png)
![The LED skin](docs/ballpark-led.png)

## Try it without Streamer.bot

```bash
npm install
```

```bash
npm start
```

`npm start` runs a small mock of Streamer.bot's two servers, so you can develop themes with no setup. Open `http://127.0.0.1:7474/` for the panels.

For development, use Node.js 20+ and run `npm ci` to install the locked dependencies. The browser checks use a locally installed Edge or Chrome.

```bash
npm run verify
npm run verify:render
```

- `verify` checks both generated files, runs the JavaScript scenarios and tests the transport against the mock. It also runs the C# suite on Windows. Other platforms report the skip on the last line.
- `npm run verify:cs` runs just the Windows suite. It compiles the **real action files** with `csc.exe` against a fake `CPH` and checks the same [scenarios](test/scenarios.json) as the JavaScript rules. It counts updates from each command separately from the test's own board readback.
- `verify:render` checks the panel and the theme in a browser. Both this suite and `npm run shots` require free mock ports. They stop if another program owns either port.
- `npm run shots` writes preview images to a temporary directory and prints its path. Use `npm run shots -- --docs` to replace the four documentation screenshots intentionally.

The actions in `actions/` are generated: edit `actions/src`, then run `node tools/build-actions.mjs`.

See the [remediation plan](docs/REMEDIATION-PLAN.md) for known scoring issues, regression cases and release checks.

## Troubleshooting

- **Chat command does nothing.** Check the command spelling and attach *Command Triggered* to `Linescore Command`. Frames logs and ignores *Command Cooldown*. If Ignore Bot Account is enabled and the bot and broadcaster share an account, the broadcaster's messages are also ignored.
- **`!ls t1win` was ignored.** Check whether the board uses free entry, the match is over or another chat win landed under 30 seconds ago. Streamer.bot → Logs gives the reason.
- **A viewer could change the board:** `!ls` isn't set to Moderators. See step 5.
- **Panels blank:** state never arrived. Check the WebSocket Server is on `:8080` with authentication off (or that the URL carries a matching `?sbport=`), and that the action is named exactly `Linescore Push` and **compiles**. A compile error broadcasts nothing. On a runtime failure, the action broadcasts `{ type: 'linescore:error', message }`, and the control panel shows the message in its status line. Ballpark shows nothing at all until its first state arrives.
- **The board stayed hidden:** someone ran `hide`, which survives New match and a restart. Run `!ls show`, or any `preset`. Some themes also stay hidden until real team names are set, and the panel says so while both are still the defaults.
- **`npm start` fails with `EADDRINUSE`:** real Streamer.bot already owns the ports. Relocate the mock with `SB_HTTP_PORT=7480 SB_WS_PORT=8090 npm start`, or just use Streamer.bot.

## Author & support

Built by **Ashe "Flash" Galatine**.

- Email: [AsheJunius@gmail.com](mailto:AsheJunius@gmail.com)
- X: [@FlashGalatine](https://x.com/FlashGalatine) · BlueSky: [@projectgalatine.com](https://bsky.app/profile/projectgalatine.com)
- Twitch: [FlashGalatine](https://www.twitch.tv/FlashGalatine) · Discord: [Project Galatine](https://discord.gg/K6pRfSvu2Q)
- Support: Patreon [ProjectGalatine](https://www.patreon.com/ProjectGalatine) · CashApp [$ProjectGalatine](https://cash.app/$ProjectGalatine)

## Credits & license

MIT: see [LICENSE](LICENSE). The transport and the action calling styles are adapted from [Tally](https://github.com/FlashGalatine/tally-scorebug) (same author, MIT). Nothing third-party ships in this repository: Ballpark uses system fonts.
