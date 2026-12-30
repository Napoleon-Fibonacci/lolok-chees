# Changelog

## 1.5.0 — 2026-12-30

- **New `Full` hint level — potensi maksimal**: pure engine top move (no
  slip), deeper search (depth 28, 2200 ms) so the suggestion is Stockfish's
  best move for the position. Level selector is now
  `Human | Full | Low | Mid | High`.
- **New `Fokus engine` setting (`self` / `full`)**:
  - `Diri sendiri` (default): the engine only searches for **our** move — the
    search is capped at 30k nodes and ignores the opponent's reply tree, so
    the hint is "what should I play", not "engine vs engine".
  - `Prediksi musuh`: normal Stockfish analysis — the engine also plays the
    opponent's best replies (no node cap), sharper eval.
  - Changing the setting re-analyses the current position immediately.
- Popup: new segmented control with description; level descriptions updated
  (Human = ±80% accuracy, Full = move terbaik engine, Low/Mid/High).

## 1.4.1 — 2026-12-27

- **Eval bar now follows the board orientation.** When playing as Black
  (chess.com's `flipped` board), the white fill is attached to the top of the
  bar instead of the bottom, and the score label moves to the bigger side —
  same layout as chess.com's own bar (bottom = the player's side).
  `isFlipped()` now also falls back to the coordinate labels (`1`/`8`/`a`/`h`
  position) and the white-king square position when the `flipped` class is
  missing.
- **Long eval scores no longer spill out of the bar.** Scores wider than 5
  characters (e.g. `−11.95`, `+41.30`) switch to a smaller 8px font so the
  number fits inside the 22px bar.
- Eval label side is correct on flipped boards (white ahead -> label on the
  top white half, black ahead -> label on the bottom dark half).

## 1.4.0 — 2026-12-27

- **New `Human` hint level** — the popup now has four buttons
  (`Human | Low | Mid | High`). Human runs MultiPV Stockfish but, on roughly
  30% of positions, pushes the #1 engine move down one slot so the top arrow
  is the 2nd (or 3rd) best move — an accuracy of roughly **±80%**, not the
  90s, so the hints do not look engine-perfect. Slips are FEN-seeded (the same
  position always gets the same hint), never blunder: only moves within ~1.0
  pawn of the best are used (0.35 pawn when already clearly winning), and
  mate/decided positions always keep the best move. Default level stays Mid.
- MultiPV lines keep the highest-depth entry per slot; a search that ends
  before all slots report is retried once a little deeper.
- Each position is searched after `ucinewgame`, so the same FEN gives the
  same hint list on level switches.

## 1.3.1 — 2026-12-27

- **License switched to the official PolyForm Noncommercial License 1.0.0**
  (`PolyForm-Noncommercial-1.0.0`, https://polyformproject.org/licenses/noncommercial/1.0.0):
  free for noncommercial use/modification/sharing, **commercial sale or
  monetization not allowed**. Replaces the custom no-commercial-sale license
  from 1.3.0 (same intent, standard text). Bundled Stockfish keeps GPLv3.

## 1.3.0 — 2026-12-27

- **Hint level: Low / Mid / High** — new segmented selector in the popup panel.
  The level controls Stockfish search depth and time:
  - Low: depth 12, 400 ms
  - Mid: depth 18, 800 ms (default)
  - High: depth 24, 1500 ms
  Changing the level immediately re-analyses the current position.
- **License changed** from MIT to a custom **Source-Available (No Commercial
  Sale)** license: free to use/modify/share, but **not allowed to be sold or
  monetized** (selling it infringes copyright and UU RI No. 28 Tahun 2014
  tentang Hak Cipta). Bundled Stockfish keeps its GPLv3 license.

## 1.2.0 — 2026-12-25

- Extension renamed to **Lolok Chees**.
- New toolbar popup (`popup/`) with switches: Hints, Eval bar, Percentages,
  Knight-L arrows, and a max-hints slider (Auto 1–5). Settings persist in
  `chrome.storage.local` and stay in sync with the `Alt+H` shortcut.
- New white **L** logo (`icons/icon.svg` + 16/48/128 PNG).
- Evaluation bar redesigned to mirror chess.com's own: 22px wide, 4px radius,
  `#262421` base with a white fill from the bottom, score label on the bigger
  half (dark on white, white on dark). Mounted on `<body>` (`position: fixed`)
  in the gap to the left of the board, so it never covers the squares and
  cannot be clipped by the board's `overflow: hidden`.
- Eval bar score is always shown from white's point of view (positive = white
  ahead), consistent with the bar direction.
- Percentage labels no longer stack: colliding labels move to the other side of
  the arrow head and walk outward to a free slot.
- Mate scores with a negative sign render correctly (`−M4`).
