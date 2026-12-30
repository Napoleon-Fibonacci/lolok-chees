# Lolok Chees

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-orange.svg)](LICENSE)

Chrome MV3 extension for chess.com: reads the current position, runs Stockfish
(WASM) locally inside a Blob Worker and draws the suggested moves as arrows
over the board, with win% labels and an evaluation bar.

Licensed under the official **[PolyForm Noncommercial License 1.0.0](LICENSE)**
(`PolyForm-Noncommercial-1.0.0`): free to use, modify and share for any
**noncommercial** purpose — **not allowed to be sold, monetized, or used in a
paid product or service**. Selling it or a modified copy without written
permission from the copyright holder infringes copyright (including
Indonesian Law No. 28 of 2014 on Copyright). The bundled Stockfish (`engine/`)
keeps its own GPLv3 license (see `engine/README.txt`).

Click the toolbar icon to open the **Lolok Chees** panel (Hints on/off, hint
level Human/Full/Low/Mid/High, engine focus Diri sendiri / Prediksi musuh,
eval bar, percentages, knight-L arrows, max hints). Toggle
hints quickly with **Alt+H** — both stay in sync via `chrome.storage.local`.

## Install

1. **Get the engine** (already bundled in `engine/`)
   - Single-threaded Stockfish WASM build from
     https://github.com/nmrugg/stockfish.js - `stockfish.js` + `stockfish.wasm`
     (see `engine/README.txt`).

2. **Load the extension**
   - Open `chrome://extensions`
   - Enable *Developer mode*
   - *Load unpacked* -> select this folder

3. **Use it**
   - Open chess.com and start a game or analysis board.
   - The arrow appears within a second or two of each position change.
   - Alt+H toggles the overlay.
   - Click the toolbar icon for the **Lolok Chees** panel.

## Release

- Source lives in this folder (no build step — the engine is bundled).
- To publish: bump `version` in `manifest.json`, add a `CHANGELOG.md` entry,
  then zip the contents of this folder (not the folder itself) and upload the
  zip to the Chrome Web Store / Edge Add-ons developer dashboard.
- A release zip can be produced with:

  ```powershell
  Compress-Archive -Path content.js,content.css,manifest.json,popup,icons,engine,README.md,CHANGELOG.md,LICENSE -DestinationPath LolokChees-1.5.0.zip
  ```

## Store media

- `store/screenshot-1-arrows.png` — board with hint arrows, win% labels and the eval bar (640×640 crop, 1280×800 also fine for CWS).
- `store/screenshot-2-popup.png` — the Lolok Chees toolbar panel.
- `store/screenshot-3-popup-off.png` — panel with Hints switched off.
- Listing text: *"Stockfish hint arrows, eval bar, and win% move suggestions for chess.com. Bundled engine, works offline, no remote code."*

## Architecture

| File | Role |
|---|---|
| `content.js` | Reads FEN (`wc-chess-board` game API, DOM fallback), runs the engine, draws SVG arrows, reads/writes settings in `chrome.storage.local` |
| `content.css` | Overlay styling (arrows, labels, eval bar — styled after chess.com's own `.evaluation-bar-bar`: `#262421` base, white fill, 4px radius, score label on the bigger half) |
| `popup/popup.html|css|js` | "Lolok Chees" panel opened from the toolbar icon |
| `icons/icon.svg` + `icon16/48/128.png` | White **L** logo (dark rounded tile, amber dot) |
| `engine/stockfish.js` + `engine/stockfish.wasm` | Bundled Stockfish WASM (nmrugg build) |

There is no background service worker and no offscreen document. The content
script fetches the engine files as data, inlines the JS into a Blob, and creates
the Worker from that blob URL - content scripts cannot create Workers from
`chrome-extension://` URLs. The wasm binary is handed to the worker via a
`WASM_BUFFER` message, and the worker's `fetch` / `instantiateStreaming` are
intercepted to serve it. `engine/*` is listed in `web_accessible_resources` so
the content script may fetch it.

## Hint levels

Pick a level in the **Lolok Chees** panel (Human / Full / Low / Mid / High).
The level maps to Stockfish depth and time, and switching it re-analyses the
current position:

| Level | Depth | Movetime | Watchdog | Notes |
|---|---|---|---|---|
| Human | 16 | 700 ms | 9 s | ±80% accuracy — ~30% of positions put the 2nd/3rd best move on top (FEN-seeded, never a blunder) |
| Full | 28 | 2200 ms | 18 s | **potensi maksimal** — pure engine best move, deepest search |
| Low | 12 | 400 ms | 6 s | fast and light on the CPU |
| Mid (default) | 18 | 800 ms | 9 s | |
| High | 24 | 1500 ms | 14 s | deeper, sharper suggestions, slower |

**Human** is meant for play that should not look engine-perfect: instead of
always showing Stockfish's #1 move, some positions show the #2 (or #3) move,
chosen deterministically from the FEN. Slips are only allowed when the
alternative is within ~1.0 pawn of the best (0.35 pawn when already winning),
and mate/decided positions always keep the best move.

**Full** is the opposite end — maximum potential: no slip, deepest search
(depth 28 / 2200 ms), always Stockfish's best move.

### Fokus engine (`self` / `full`)

- **Diri sendiri (default)** — the engine only searches for **your** move:
  the search is capped at 30k nodes and the opponent's reply tree is ignored,
  so the hint is "what should I play", not an engine-vs-engine line.
- **Prediksi musuh** — normal analysis: Stockfish also plays the opponent's
  best replies in its search (no node cap), sharper eval.

Changing this setting re-analyses the current position immediately. It is
stored in `chrome.storage.local` like the other settings.

## Tuning

- `content.js`: `LEVELS` (depth/movetime/watchdog per level), `POLL_MS`
  (position poll interval), `SETTLE_MS` (how long a position must stay
  unchanged before it is sent). 32 MB hash.

## Disclaimer

> **Use at your own risk.** Lolok Chees shows engine-suggested moves during
> live games on chess.com. chess.com's Fair Play policy treats engine
> assistance in rated/live games as cheating, and accounts can be banned.
> Only use it where engine help is allowed: offline practice, games against a
> computer, private analysis, or study. The author accepts no responsibility
> for account bans or any other consequences of use.

## Notes

- The DOM fallback reconstructs the position from piece elements
  (`square-<file><rank>`, e.g. `square-51` = e1); castling rights and en
  passant are lost there (the game API path keeps them).
- Only single-threaded WASM is used; multi-threaded Stockfish needs
  SharedArrayBuffer and cross-origin isolation.
- The extension only reads the board client-side. Chess.com's fair-play
  detection is behavioral/server-side (timing patterns, engine-match
  scoring), so it flags accounts based on play behavior, not on installed
  extensions.
