# Make your own theme

The stock Ballpark board is one look. Any HTML page can be a panel, with no library and no build step: this guide covers the contract, a complete theme from scratch, and the two CSS-only reskins that ship with Ballpark.

## The contract

A panel is a static HTML file served by Streamer.bot's HTTP Server under `/frames-themes/<your-theme>/…`. It does two things:

1. Listens for one `window` CustomEvent, `linescore:update`, and paints `event.detail`.
2. Loads `/frames-shared/panel-core.js` by that absolute path. That's the transport: it connects to Streamer.bot's WebSocket, subscribes, and asks for the current state, so a panel added mid-match paints at once.

Add the listener before loading panel-core, or you can miss the first event.

### The payload

```json
{
  "type": "linescore:update",
  "title": "TEAM BATTLE",
  "totalLabel": "TOTAL",
  "mode": "fixed",
  "hidden": false,
  "columns": [
    { "label": "SET 1", "worth": 10, "state": "done", "extra": false },
    { "label": "SET 2", "worth": 10, "state": "live", "extra": false },
    { "label": "SET 3", "worth": 20, "state": "open", "extra": false }
  ],
  "teams": [
    { "name": "Team East Coast", "scores": [10, null, null], "total": 10 },
    { "name": "Team West Coast", "scores": [0, null, null], "total": 0 }
  ],
  "lead": 0,
  "over": false,
  "labels": [
    { "key": "ball", "name": "Ball", "value": 2, "on": false },
    { "key": "strike", "name": "Strike", "value": 1, "on": false },
    { "key": "out", "name": "Out", "value": 0, "on": false }
  ],
  "settings": { "innings": 3, "worth": [10, 10, 20], "extraWorth": 5, "extraOn": true, "colLabel": "SET", "extraLabel": "EXTRA" }
}
```

| Field | Meaning |
|---|---|
| `title` | The board's title. Often empty: collapse it |
| `totalLabel` | The total column's heading |
| `mode` | `fixed` (points per inning) or `free` (any number) |
| `hidden` | The operator hid the board. **Every theme must paint nothing while this is true** |
| `columns[].label` | The column's heading, ready to show |
| `columns[].worth` | What the inning is worth in fixed mode, `null` in free mode |
| `columns[].state` | `live` is the current inning. A column is `done` once Next passes it in free entry or both scores are recorded in fixed mode. Other columns are `open` |
| `columns[].extra` | True for a column past the regular innings |
| `teams[].name` | A case-preserving name with surrounding whitespace removed, up to 64 Unicode code points. It can be empty. Use `textContent` because chat can set it |
| `teams[].scores[]` | One per column. `null` means not recorded, which isn't the same as `0` |
| `teams[].total` | Already added up |
| `lead` | `0`, `1`, or `null` for a tie |
| `over` | The match is finished. `over` with `lead: null` is a draw |
| `labels[]` | The three counts, with their current names. Show the ones with `on: true` |
| `settings` | For the control panel. Themes don't need it |

**A theme never computes rules.** Columns, totals, who leads and whether the match is over all arrive worked out, so every theme and the panel always agree. A new column can appear at any time, so build from `columns.length` on every update.

`panel-core` also toggles the class `offline` on `<body>` when the connection to Streamer.bot drops. A frozen score asserts a stale fact, so dim the board.

Nothing arrives until the first `linescore:update`, and with Streamer.bot off it never does. If your board has a frame or a background of its own, start it hidden and show it on that first event, or the source shows an empty frame.

If the push action fails, `panel-core` dispatches `linescore:error` with `{ type, message }` in `event.detail`. Listening is optional: the control panel shows the message in its status line.

## A complete theme from scratch

Save this as `frames-themes/mytheme/board.html`. It's complete and runs as is:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>My Board</title>
<link rel="icon" href="data:,">
<style>
  html, body { margin: 0; background: transparent; font: 600 24px "Segoe UI", system-ui, sans-serif; color: #fff; }
  #board { border-collapse: separate; border-spacing: 3px; }
  #board.hidden { display: none; }
  body.offline #board { opacity: .35; }
  th, td { min-width: 44px; padding: 6px 10px; background: #101318; text-align: center; font-size: 18px; }
  td { font-size: 28px; }
  td.name { text-align: left; font-size: 22px; white-space: nowrap; }
  td.total { background: #3b82f6; }
  td.total.lead { background: #e0a100; color: #101318; }
  th.live { color: #e0a100; }
</style>
</head>
<body>
<table id="board"></table>
<script>
  var board = document.getElementById('board');

  function cell(tag, text, cls) {
    var n = document.createElement(tag);
    n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }

  function render(s) {
    board.classList.toggle('hidden', s.hidden);
    board.textContent = '';

    var head = board.insertRow();
    head.appendChild(cell('th', s.title));
    s.columns.forEach(function (c) { head.appendChild(cell('th', c.label, c.state === 'live' ? 'live' : '')); });
    head.appendChild(cell('th', s.totalLabel));

    s.teams.forEach(function (team, t) {
      var row = board.insertRow();
      row.appendChild(cell('td', team.name, 'name'));
      team.scores.forEach(function (v) { row.appendChild(cell('td', v === null ? '' : v)); });
      row.appendChild(cell('td', team.total, 'total' + (s.lead === t ? ' lead' : '')));
    });
  }

  window.addEventListener('linescore:update', function (e) { render(e.detail); });
</script>
<script src="/frames-shared/panel-core.js"></script>
</body>
</html>
```

Add an OBS Browser Source at this URL. Size it to fit your board, and leave OBS's own CSS box empty.

```
http://127.0.0.1:7474/frames-themes/mytheme/board.html
```

For polish beyond this, such as shrinking long names to fit, read [`frames-themes/ballpark/theme.js`](../frames-themes/ballpark/theme.js).

## Reskin with CSS only

If you like Ballpark's layout, you don't need a new theme. Every color and font is a variable at the top of its `theme.css`, so a skin is a short file of overrides in `frames-themes/ballpark/skins/`, chosen with `?skin=<name>` in the source's URL. Skin names can use lowercase letters, digits and hyphens.

The score grid sets the board width. A long title or count name ends in an ellipsis. Column and total headings shrink from 18px to 12px before using an ellipsis. Check your font with `SET 10`, `OVERTIME` and `TOTAL` in OBS.

Choose the live heading and outline with `--bp-live`. The points inside a live cell use `--bp-live-text`, which defaults to `var(--bp-live)`. Check the heading against the panel and the points against the cell, since those backgrounds can differ.

The [Crosley skin](../frames-themes/ballpark/skins/crosley.css) keeps a gold heading on the red panel and uses dark digits on the cream cards.

```css
:root {
  --bp-panel: #c8102e;
  --bp-frame: #f2e9dc;
  --bp-cell: #f7f2e8;
  --bp-text: #fbf7ef;
  --bp-digit: #2a2a2e;
  --bp-zero: #8d8a84;
  --bp-lead: #c8102e;
  --bp-live: #ffe08a;
  --bp-live-text: var(--bp-digit);
  --bp-font: Stencil, Impact, "Arial Narrow", sans-serif;
  --bp-digit-font: Stencil, Impact, "Arial Narrow", sans-serif;
  --bp-radius: 0;
}
.bp-name { color: #2a2a2e; font-weight: 400; }
```

The [LED skin](../frames-themes/ballpark/skins/led.css) keeps amber points inside the black cells and uses a dark live heading against the orange panel.

```css
:root {
  --bp-panel: #ef7d22;
  --bp-frame: #ffffff;
  --bp-cell: #0d0d0d;
  --bp-text: #ffffff;
  --bp-digit: #f0261a;
  --bp-zero: #7a1c16;
  --bp-lead: #ffb300;
  --bp-live: #ffb300;
  --bp-font: "Arial Black", Arial, sans-serif;
  --bp-digit-font: "Courier New", Consolas, monospace;
  --bp-radius: 0;
}
.bp-title, .bp-head, .bp-label { font-style: italic; }
.bp-head.is-live { color: var(--bp-cell); }
.bp-cell, .bp-total, .bp-label b { font-weight: 700; font-style: normal; }
```

## SVG and fonts

Streamer.bot 1.0.7 and the Frames mock serve `.svg` and `.woff2` as `application/octet-stream`. A browser can fail to display an SVG loaded directly in an `<img>` with that content type.

For a trusted icon bundled with your theme, put `mark.svg` beside the HTML file. Fetch its text and give the image an explicit SVG media type. Keep the file self-contained and use a fixed local path.

```html
<img id="mark" alt="Team badge" width="42" height="24">
<script>
  const mark = document.getElementById('mark');
  fetch('./mark.svg')
    .then(response => {
      if (!response.ok) throw new Error('Missing team badge');
      return response.text();
    })
    .then(svg => {
      mark.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    })
    .catch(() => { mark.hidden = true; });
</script>
```

WOFF2 loads directly through CSS. Place a font you have permission to distribute in `fonts/` next to your stylesheet. Give it a system fallback and remeasure fitted labels after `document.fonts.ready`.

```css
@font-face {
  font-family: "Board";
  src: url("./fonts/board.woff2") format("woff2");
  font-display: swap;
}
.score { font-family: "Board", "Arial Narrow", sans-serif; }
```

## The dev loop, with no Streamer.bot

```bash
npm ci
```

```bash
npm start
```

Open the mock index at `http://127.0.0.1:7474/`. If Streamer.bot is running, follow the [PowerShell port instructions](../README.md#try-it-without-streamerbot) and use the alternate HTTP port for the index and examples below. Open panel links from the index to pick up the mock WebSocket port.

Add a `manifest.json` beside your theme to list it in the index. Only the index needs this file.

```json
{
  "name": "mytheme",
  "displayName": "My Theme",
  "panels": [{ "file": "board.html", "label": "Board", "width": 1000, "height": 300 }]
}
```

Drive it with the mock's console keys (`q`/`a` team 1 ±, `w`/`s` team 2 ±, `n` next, `1`/`2` win, `z` undo, `r` reset), the control panel linked from the index, or any command over HTTP:

```
http://127.0.0.1:7474/mock/cmd?command=preset&value=sfl
http://127.0.0.1:7474/mock/cmd?command=t1win&source=panel
```

Before going live, copy the theme to your mapped folder and check it in OBS using the real HTTP and WebSocket ports.

## OBS notes

- After editing panel JS or CSS, right-click the source and choose **Refresh cache of current page**, because CEF caches aggressively.
- Serve panels over `http://` as above, not as local files, unless you also vendor `panel-core.js` and load it by a relative path, as the NFC kit does.
- Keep fonts and icons with your theme so they still load without an internet connection.
