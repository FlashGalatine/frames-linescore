# Changelog

All notable changes to **Frames** are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

**Existing installations** — Update Linescore Command and reload the control panel, including bundled copies. Linescore Push is unchanged from 0.1.36. Keep both actions on the blocking Frames queue.

### Fixed

- Clearing the last recorded extra inning keeps the reopened inning live until Next. Undo restores its previous position.
- New match and presets check for results restored by a pending Undo. A saved count still requires confirmation if its board update failed.
- The panel preserves a second edit that restores the old text before the first save reaches the board.
- Switching to fixed points honors queued innings changes. If a saved format change has no board update, the panel requests fresh settings before applying dependent edits.

## [0.1.36] - 2026-12-28

**Existing installations** — This release updates the guides, control panel screenshot and browser checks. Installations already on 0.1.34 need no runtime changes.

### Changed

- The setup guide covers Save and Compile, numeric and text limits, preset and reset behavior, confirmation rules, and running the mock alongside Streamer.bot from PowerShell.
- The theming guide shows how to display SVGs served as binary data and load local WOFF2 fonts. Browser checks exercise the documented quick start and SVG example.

## [0.1.34] - 2026-12-28

**Existing installations** — Copy the updated `frames-themes` folder and refresh the Ballpark browser source in OBS. The actions and control dock stay the same.

### Fixed

- Ballpark fits column and total headings to their cells and shortens oversized labels with an ellipsis. Long titles and count names leave the grid width and count values intact.
- Crosley uses dark live points on cream. LED uses a dark live heading on orange. Skin authors can set `--bp-live-text` independently of the live heading and outline.

## [0.1.31] - 2026-12-28

**Existing installations** — Copy `frames-shared` and reload the control dock. If the dock uses a bundled copy of the panel, refresh that copy too. The Sprint 3 actions need no further changes. With older actions, select `?legacy=1` explicitly until both actions have been updated.

### Fixed

- The panel waits for each command's acknowledgement. It keeps unsaved edits through unrelated updates, refusal, timeout and disconnect, and reports saved changes whose Push failed. It warns about missing actions, a missing initial board and use of the Default queue.
- An amber marker identifies edited text. Returning to the current value releases the field for live updates. Invalid numbers revert locally. Holding Enter cannot repeatedly undo or confirm a reset.
- Rapid innings adjustments apply in order. Switching to fixed points uses the current format. The final free inning offers **End match**, and **New match** requests confirmation even when only counts are set.

## [0.1.27] - 2026-12-28

**Existing installations** — Update both generated actions together off stream. Re-paste **Linescore Push** and **Linescore Command**, then use **Save and Compile** for each. Keep both on the blocking Frames queue. This includes the scoring fixes in 0.1.22. Check the highlighted inning on any saved free-entry board.

### Fixed

- Only chat commands with a nonblank `commandId` participate in the 30-second repeat guard. Quick Stream Deck, hotkey and panel inputs can score independently. The installed action ignores test clocks and Command Cooldown triggers.
- Names, titles and labels have consistent limits across direct edits and `setmany`. A warning identifies shortened fields.
- Command reports exceptions and failed Push calls. A saved score whose update failed has a distinct warning to prevent duplicate entry.

### Added

- Commands with a request ID now return a matching `linescore:ack` with the outcome and message. The panel will use these acknowledgements in Sprint 4.

## [0.1.22] - 2026-12-28

**Existing installations** — Both generated actions changed. Keep the current pair until Sprint 3, then re-paste **Linescore Command** and **Linescore Push** together off stream. Save and compile each action.

### Fixed

- Free-entry innings stay live until **Next**, including when both teams have scored in the last inning. Next ends the match or opens one extra inning for a tie when allowed.
- Subtracting from a blank cell leaves it blank. The command logs “nothing to take away” and leaves the live inning and undo history alone.
- Undo restores scoring mode, inning, scores and all three counts. Undoing a preset also restores the previous format and visibility. Existing three-field history still restores scores and position.
- The mock now handles dedicated chat commands, `!ls` dispatch and explicit arguments using the same examples as the compiled actions. Numeric limits, multiline count names and malformed timestamps have shared tests.

## [0.1.17] - 2026-12-28

### Changed

- `npm run verify` checks generated actions on every platform and runs the C# suite on Windows. The driver now runs once per suite and reports missing or duplicate board updates, incorrect command results and changes to undo history or repeat guards on refusal.
- The mock distinguishes queue receipts from board updates. Transport tests now cover reconnects, missing actions, overlapping commands and failed pushes.
- Browser checks use dedicated mock ports and a fake socket for invalid port inputs. `npm run shots` writes to a temporary folder by default. Use `npm run shots -- --docs` to refresh the tracked screenshots.

These are development changes. Existing installations need no action re-paste or overlay refresh.

## [0.1.14] - 2026-12-28

### Changed

- Setup now puts `Linescore Command` and `Linescore Push` in one dedicated blocking queue to keep simultaneous commands in order. Existing users can assign both actions to the queue without re-pasting either action. The generated headers also explain the moderator permission and the Command Triggered setup for `!ls`.

### Fixed

- The control panel says when both names are still the defaults, because some themes stay hidden until real team names are set and Show board can look broken.
- `linescore:error` now reaches the page: `panel-core.js` dispatches it, and the control panel shows it in its status line until the next good update.
- Ballpark starts hidden until its first state, so there's no small empty frame before it or with Streamer.bot off.
- A panel box catches up with live state when it loses focus, and a rejected value goes back to the current one when its command times out.
- Enter in a panel text field now does the same as Set.

## [0.1.0] - 2026-11-02

First release.

### Added

- `Linescore Command` and `Linescore Push` actions: fixed points per inning or free entry, an extra inning on a tie, undo, presets for SFL and baseball, and Ball, Strike and Out counts that can be switched off and renamed.
- A repeat guard on `t1win`, `t2win`, `undo` and `next`, so two people entering the same thing within 30 seconds count once.
- `frames-shared/panel-core.js`, the transport, and `frames-shared/control.html`, the control panel.
- The `ballpark` stock theme, with `crosley` and `led` CSS-only skins.
- A mock Streamer.bot, and test suites that run one scenario table against both the mock and the real C#.
