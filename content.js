// Runs on chess.com: reads the current position, runs the bundled Stockfish
// WASM engine inside a Blob Worker (the only worker pattern that works from
// an MV3 content script), and draws the top suggested moves as arrows over
// the board. Toggle with Alt+H.
(() => {
  'use strict';

  const POLL_MS = 250;
  const SETTLE_MS = 300;
  const MULTIPV = 5;
  const UCI_RETRY_MS = 500;
  const UCI_RETRIES = 20;

  // Hint modes. 1/2/3 = Low/Mid/High (pure Stockfish, top move first).
  // 0 = Human: still MultiPV Stockfish, but the top hint is sometimes a
  // 2nd/3rd best move so the play looks like a ~80% accuracy human instead
  // of a 95%+ engine. `human: true` enables that pick; `humanSlip` = share
  // of positions where the #1 move is pushed down one slot (seeded by FEN,
  // longest-prefix/stacked style: 30% -> 2nd, 9% -> 3rd, ...).
  // 4 = Full: maximum strength — deeper search and a wider MultiPV list,
  // pure engine top move (no slip), for when you want the best move anyway.
  const LEVELS = {
    0: { depth: 16, movetime: 700, watchdog: 9000, label: 'Human', human: true, humanSlip: 0.3 },
    1: { depth: 12, movetime: 400, watchdog: 6000, label: 'Low' },
    2: { depth: 18, movetime: 800, watchdog: 9000, label: 'Mid' },
    3: { depth: 24, movetime: 1500, watchdog: 14000, label: 'High' },
    4: { depth: 28, movetime: 2200, watchdog: 18000, label: 'Full', full: true }
  };
  const LEVEL_IDS = [0, 1, 2, 3, 4];
  const clampLevel = (v) => {
    const n = Number(v);
    return LEVEL_IDS.includes(n) ? n : 2;
  };
  const levelConfig = () => LEVELS[clampLevel(settings.level)];
  // Search scope: 'self' = fokus ke move kita sendiri — the hint only ever
  // ranks moves for the side to move and the engine never plays out the
  // opponent's replies in search (the pv is ignored after our move), so the
  // hint is "what should I play", not "engine vs engine". 'full' = the engine
  // also predicts the opponent's best replies (normal analysis, sharper eval).
  const clampSearch = (v) => (v === 'full' ? 'full' : 'self');
  // 'self' mode also caps the engine's node budget so the search stays short
  // and centred on our move (no deep opponent-reply tree); 0 = no cap.
  const SEARCH_NODES = { self: 30000, full: 0 };
  const searchNodes = () => SEARCH_NODES[clampSearch(settings.searchMode)] || 0;

  // Deterministic 32-bit hash of a string (FNV-1a + avalanche mix) so the
  // "human slip" for a position is the same every time it is re-analysed,
  // while consecutive FENs still land on unrelated values.
  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }
  const parseScore = (line) => (line && line.value != null ? Number(line.value) : 0);
  // A slip is only allowed when the alternative is not a blunder: the gap
  // between the #1 move and the alternative must be at most ~1.0 pawn (or
  // 0.35 pawn when the position is already clearly better for the side to
  // move, so a winning game is not thrown away on purpose). Mate scores
  // never slip.
  const slipAllowed = (best, alt) => {
    if (!best || best.type === 'mate' || !alt || alt.type === 'mate') return false;
    const gap = Math.abs(parseScore(best) - parseScore(alt));
    const winning = Math.abs(parseScore(best)) >= 150;
    return gap <= (winning ? 35 : 100);
  };
  // One color per hint rank, best first. `outline` is the darker rim.
  const COLORS = [
    { fill: '#22c55e', outline: '#14532d' },
    { fill: '#3b82f6', outline: '#1e3a8a' },
    { fill: '#f59e0b', outline: '#78350f' },
    { fill: '#a855f7', outline: '#4c1d95' },
    { fill: '#ec4899', outline: '#831843' }
  ];
  const PIECE_MAP = {
    wp: 'P', wn: 'N', wb: 'B', wr: 'R', wq: 'Q', wk: 'K',
    bp: 'p', bn: 'n', bb: 'b', br: 'r', bq: 'q', bk: 'k'
  };

  // User settings, persisted in chrome.storage.local by the "Lolok Chees"
  // popup (toolbar icon). Defaults keep the previous behaviour.
  const DEFAULTS = {
    enabled: true,
    showEvalBar: true,
    showPercent: true,
    knightL: true,
    maxHints: 5, // 5 = auto (1-5 sesuai keunggulan)
    level: 2, // 0 = Human, 1 = Low, 2 = Mid, 3 = High, 4 = Full (lihat LEVELS)
    searchMode: 'self' // 'self' = fokus move kita sendiri; 'full' = engine ikut prediksi gerakan musuh
  };
  const settings = { ...DEFAULTS };
  let enabled = true;
  let lastFen = null;
  let pendingFen = null;
  let pendingSince = 0;
  let lastLines = []; // [{ uci, type: 'cp'|'mate', value }]
  let statusText = '';
  let overlay = null;

  let worker = null;
  let engineReady = false;
  let analyzing = false;
  let analyzeFen = null;
  let currentLines = new Map(); // multipv index -> line
  let watchdog = null;
  let retryTimer = null;
  let retriedFen = null;

  const findBoard = () =>
    document.querySelector('wc-chess-board') || document.querySelector('#board');

  // Preferred source: chess.com's own game object on the board element.
  function fenFromGame() {
    const board = findBoard();
    const game = board && board.game;
    if (!game) return null;
    for (const fn of ['getFEN', 'getFen']) {
      if (typeof game[fn] !== 'function') continue;
      try {
        const fen = game[fn]();
        if (fen && fen.split(' ')[0].split('/').length === 8) return fen;
      } catch {
        /* fall through to DOM parsing */
      }
    }
    return null;
  }

  // Fallback: rebuild the board from piece DOM nodes. chess.com encodes a
  // square as `square-<file><rank>` (e.g. square-51 = e1, file 5, rank 1),
  // which is logical and works regardless of board orientation.
  // chess.com DOM shape: only the piece elements carry a square-XX class, so
  // the position can be read straight from them in both orientations.
  function fenFromDom() {
    const board = findBoard();
    if (!board) return null;
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    board.querySelectorAll('.piece').forEach((piece) => {
      const sq = [...piece.classList].find((c) => /^square-\d\d$/.test(c));
      const pc = [...piece.classList].find((c) => PIECE_MAP[c]);
      if (!sq || !pc) return;
      const file = Number(sq[7]);
      const rank = Number(sq[8]);
      grid[8 - rank][file - 1] = PIECE_MAP[pc];
    });
    if (!grid.flat().some(Boolean)) return null;
    const rows = grid.map((row) => {
      let out = '';
      let empty = 0;
      for (const p of row) {
        if (!p) {
          empty += 1;
          continue;
        }
        if (empty) out += empty;
        empty = 0;
        out += p;
      }
      return out + (empty || '');
    });
    return `${rows.join('/')} ${turnFromDom()} - - 0 1`;
  }

  function turnFromDom() {
    const turnEl = document.querySelector('.clock-player-turn');
    if (turnEl) {
      if (turnEl.classList.contains('clock-white')) return 'w';
      if (turnEl.classList.contains('clock-black')) return 'b';
    }
    let plies = 0;
    document.querySelectorAll('.move-list .node').forEach((node) => {
      plies += Math.min(2, node.querySelectorAll('.move').length);
    });
    return plies % 2 ? 'b' : 'w';
  }

  function normalizeFen(fen) {
    if (!fen) return null;
    const trimmed = fen.trim();
    if (!trimmed) return null;
    return trimmed.includes(' ') ? trimmed : trimmed + ' w - - 0 1';
  }

  // --- engine ----------------------------------------------------------

  // Content scripts can't create Workers from chrome-extension:// URLs, so
  // both engine files are fetched as data, the JS is inlined in a blob, and
  // the wasm binary is handed to the worker by message. The worker's own
  // fetch/instantiateStreaming calls are intercepted to serve that binary.
  function initEngine() {
    if (worker) return;
    let jsUrl, wasmUrl;
    try {
      jsUrl = chrome.runtime.getURL('engine/stockfish.js');
      wasmUrl = chrome.runtime.getURL('engine/stockfish.wasm');
    } catch {
      return; // extension context invalidated
    }

    Promise.all([
      fetch(jsUrl).then((r) => r.text()),
      fetch(wasmUrl).then((r) => r.arrayBuffer())
    ])
      .then(([jsCode, wasmBuffer]) => {
        const workerCode = `
          let wasmBinary = null;
          const initListener = function (e) {
            if (e.data && e.data.type === 'WASM_BUFFER') {
              wasmBinary = new Uint8Array(e.data.buffer);
              self.removeEventListener('message', initListener);
              initStockfish();
            }
          };
          self.addEventListener('message', initListener);
          function initStockfish() {
            WebAssembly.instantiateStreaming = function (source, importObject) {
              return WebAssembly.instantiate(wasmBinary, importObject);
            };
            self.locateFile = function () { return 'stockfish.wasm'; };
            const originalFetch = self.fetch;
            self.fetch = function (url, options) {
              if (typeof url === 'string' && url.includes('.wasm')) {
                return Promise.resolve(new Response(wasmBinary, {
                  status: 200,
                  headers: { 'Content-Type': 'application/wasm' }
                }));
              }
              return originalFetch(url, options);
            };
            ${jsCode}
          }
        `;
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        worker = new Worker(URL.createObjectURL(blob));

        worker.onmessage = (e) => handleEngineLine(e.data);

        worker.onerror = (err) => {
          console.error('[hints] engine error', err);
          restartEngine();
        };

        // Transfer the wasm buffer (zero-copy) once the worker is listening.
        worker.postMessage({ type: 'WASM_BUFFER', buffer: wasmBuffer }, [wasmBuffer]);

        // The wasm init is async; stockfish may need a few `uci` pokes
        // before it answers `uciok`.
        let retries = 0;
        const retryTimer = setInterval(() => {
          if (!worker || engineReady) {
            clearInterval(retryTimer);
            return;
          }
          if (retries >= UCI_RETRIES) {
            clearInterval(retryTimer);
            setStatus('hints: engine gagal start');
            restartEngine();
            return;
          }
          worker.postMessage('uci');
          retries += 1;
        }, UCI_RETRY_MS);
      })
      .catch((err) => {
        console.error('[hints] failed to load engine files', err);
        setStatus('hints: engine gagal dimuat');
      });
  }

  function restartEngine() {
    clearTimeout(watchdog);
    watchdog = null;
    clearTimeout(retryTimer);
    retryTimer = null;
    retriedFen = null;
    analyzing = false;
    engineReady = false;
    if (worker) {
      try {
        worker.terminate();
      } catch {
        /* already gone */
      }
      worker = null;
    }
    setStatus('hints: engine restart...');
    setTimeout(initEngine, 1000);
  }

  function handleEngineLine(line) {
    if (typeof line !== 'string') return;

    if (line === 'uciok') {
      engineReady = true;
      worker.postMessage('setoption name Hash value 32');
      worker.postMessage(`setoption name MultiPV value ${MULTIPV}`);
      worker.postMessage('isready');
      setStatus('');
      if (lastFen) requestAnalysis(lastFen);
      return;
    }



    if (line.startsWith('info')) {
      const mp = line.match(/ multipv (\d+)/);
      const score = line.match(/ score (cp|mate) (-?\d+)/);
      const pv = line.match(/ pv (\S+)/);
      if (!mp || !score || !pv) return;
      const idx = Number(mp[1]);
      const next = { type: score[1], value: Number(score[2]), uci: pv[1] };
      const prev = currentLines.get(idx);
      // Keep the highest-depth line per slot: MultiPV can emit a shallow
      // line for a slot after a deeper one during iteration.
      if (!prev || (next.depth || 0) >= (prev.depth || 0)) {
        currentLines.set(idx, { ...next, depth: Number((line.match(/ depth (\d+)/) || [])[1]) || 0 });
      }
      return;
    }

    if (line.startsWith('bestmove')) {
      clearTimeout(watchdog);
      watchdog = null;
      clearTimeout(retryTimer);
      retryTimer = null;
      analyzing = false;
      // Too few MultiPV lines (search ended early, or we stopped it to
      // retry): re-run the same position once, deeper.
      if (analyzeFen && currentLines.size < 2 && !retriedFen) {
        retriedFen = analyzeFen;
        requestAnalysis(analyzeFen, true);
        return;
      }
      if (analyzeFen === lastFen) {
        lastLines = pickHintLines(analyzeFen);
        setStatus(lastLines.length ? '' : 'hints: tidak ada move');
        drawArrows();
      }
      // Position changed while the engine was busy: analyze the newest one.
      if (lastFen && analyzeFen !== lastFen) requestAnalysis(lastFen);
    }
  }

  // Turn the raw MultiPV lines into the hint list.
  // - normal levels: sorted by engine rank (best move first).
  // - Human level: with a FEN-seeded chance, swap the 2nd (or 3rd) best move
  //   to the front, so the top arrow is a plausible human inaccuracy instead
  //   of always Stockfish's #1. Only done when the position is not decided
  //   and the alternative is close in eval (see slipAllowed).
  function pickHintLines(fen) {
    const lines = [...currentLines.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, l]) => l);
    const cfg = levelConfig();
    if (!cfg.human || lines.length < 2) return lines;
    // The FEN's move-clock fields are not part of the seed: chess.com may
    // hand us the same position with different halfmove/fullmove counters.
    const seed = fen.split(' ').slice(0, 4).join(' ');
    // Stacked slip: one deterministic roll per position. < humanSlip -> the
    // #1 move is pushed down one slot; a second roll < humanSlip pushes it
    // down another slot (so 30% -> 2nd, 9% -> 3rd, 2.7% -> 4th, ...).
    const roll = hashString(seed + ':slip') / 4294967296;
    if (roll >= cfg.humanSlip) return lines;
    const altRoll = hashString(seed + ':alt') / 4294967296;
    const depth = altRoll < 0.25 ? 2 : 1;
    let altIdx = Math.min(depth, lines.length - 1);
    // Never slip into a clearly worse move: walk back towards the best move
    // until the gap is human-sized.
    while (altIdx > 1 && !slipAllowed(lines[0], lines[altIdx])) altIdx -= 1;
    const alt = lines[altIdx];
    if (!slipAllowed(lines[0], alt)) return lines;
    const rest = lines.filter((l, i) => i !== altIdx);
    return [alt, ...rest];
  }

  function requestAnalysis(fen, retry) {
    if (!worker || !engineReady) return;
    if (analyzing) return; // bestmove handler will pick up the newest FEN
    analyzing = true;
    analyzeFen = fen;
    currentLines.clear();

    const cfg = levelConfig();
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (!analyzing) return;
      console.warn('[hints] engine stuck, restarting worker');
      restartEngine();
    }, cfg.watchdog);

    // Determinism: a fresh search per position, so MultiPV ties are broken
    // the same way every time the same FEN is analysed (level switch, re-poll).
    worker.postMessage('ucinewgame');
    worker.postMessage('isready');
    worker.postMessage(`position fen ${fen}`);
    // Search scope. 'self' caps the nodes so the hint is the move for the
    // side to move (the player) without the engine collecting the rest of
    // the board (no opponent-reply tree); 'full' lets Stockfish search the
    // whole game tree as usual.
    const nodes = searchNodes();
    const depth = retry ? cfg.depth + 4 : cfg.depth;
    const movetime = retry ? cfg.movetime + 400 : cfg.movetime;
    worker.postMessage(
      nodes > 0
        ? `go depth ${depth} nodes ${nodes} movetime ${movetime}`
        : `go depth ${depth} movetime ${movetime}`
    );
    // A search can end before all MultiPV slots reported a PV, which would
    // leave the Human level with nothing to pick from. If that happens, run
    // the same position once more a little deeper.
    if (!retry) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (analyzing && analyzeFen === fen && currentLines.size < 2 && worker && engineReady) {
          try {
            worker.postMessage('stop');
          } catch {
            /* ignore */
          }
        }
      }, cfg.movetime + 120);
    }
  }

  // Stockfish score -> chance the side to move wins (lichess-style logistic).
  function winPercent(line) {
    if (!line) return 50;
    if (line.type === 'mate') return line.value > 0 ? 100 : 0;
    const raw = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * line.value)) - 1);
    return Math.round(Math.max(1, Math.min(99, raw)));
  }

  // Chance WHITE wins the position, from the point of view of the board:
  // Stockfish reports scores for the side to move, so flip when black moves.
  // The flip must be consistent: both orientation AND text sign follow the
  // same side-to-move, otherwise the bar jumps up/down every move.
  function whiteWinPercent(fen, lines) {
    if (!lines.length) return 50;
    const line = lines[0];
    const sideToMove = (fen || '').split(' ')[1] === 'b' ? 'b' : 'w';
    const pct = winPercent(line);
    return sideToMove === 'b' ? 100 - pct : pct;
  }

  // More hints when the position is winning, fewer when it is close or bad.
  // `maxHints` from the settings acts as a cap (5 = auto, no cap).
  function hintCount(lines) {
    if (!lines.length) return 0;
    const pct = winPercent(lines[0]);
    const wanted = pct >= 80 ? 5 : pct >= 65 ? 4 : pct >= 55 ? 3 : pct >= 45 ? 2 : 1;
    const cap = Number(settings.maxHints) > 0 && Number(settings.maxHints) < 5 ? Number(settings.maxHints) : 5;
    return Math.min(wanted, cap);
  }

  // --- overlay ---------------------------------------------------------

  function ensureOverlay() {
    const board = findBoard();
    if (!board) return null;
    if (overlay && overlay.host.isConnected && overlay.board === board) {
      // Board still there: keep the eval bar glued to its left edge in case
      // the board moved (scroll, resize, chess.com re-rendering its layout).
      if (overlay.evalBar && overlay.evalBar.isConnected && overlay.evalBar.style.display !== 'none') {
        if (overlay.evalBar.parentElement !== document.body) mountEvalBar(overlay);
        else positionEvalBar(overlay);
      }
      return overlay;
    }
    if (overlay && overlay.host.isConnected) overlay.host.remove();
    if (overlay && overlay.evalBar && overlay.evalBar.isConnected) overlay.evalBar.remove();

    const host = document.createElement('div');
    host.className = 'chess-hints-overlay';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'chess-hints-svg');
    const label = document.createElement('div');
    label.className = 'chess-hints-label';
    host.append(svg, label);

    // The eval bar is NOT a child of the board (chess.com's board has
    // overflow:hidden, which clipped it): it is mounted on <body> and placed
    // in the gap to the left of the board. See mountEvalBar().
    const evalBar = document.createElement('div');
    evalBar.className = 'chess-hints-eval';
    const evalFill = document.createElement('div');
    evalFill.className = 'chess-hints-eval-fill';
    const evalText = document.createElement('div');
    evalText.className = 'chess-hints-eval-text';
    evalBar.append(evalFill, evalText);

    if (getComputedStyle(board).position === 'static') board.style.position = 'relative';
    board.appendChild(host);
    overlay = { host, svg, label, evalBar, evalFill, evalText, board };
    mountEvalBar(overlay);
    return overlay;
  }

  // The eval bar is mounted on <body> (fixed positioning, viewport
  // coordinates) so no ancestor transform/overflow/grid of chess.com can clip
  // it or force it inside the board, and it can sit fully in the gap to the
  // left of the board instead of on top of the a-file. positionEvalBar() is
  // called on every draw/resize/scroll to keep it glued to the board.
  const EVAL_BAR_W = 22;
  const EVAL_BAR_GAP = 10;

  function mountEvalBar(ov) {
    if (ov.evalBar.parentElement !== document.body) document.body.appendChild(ov.evalBar);
    positionEvalBar(ov);
  }

  // Place the bar flush-left of the board: same top and height as the board,
  // width 22px, sitting in the gap to the left of the board.
  function positionEvalBar(ov) {
    const bar = ov.evalBar;
    const board = ov.board;
    if (!bar || !board || !bar.isConnected) return;
    const rect = board.getBoundingClientRect();
    // Start in the gap left of the board; if the viewport has no room there
    // (tiny window), keep it just outside the board's left edge anyway.
    const left = Math.max(2, rect.left - EVAL_BAR_W - EVAL_BAR_GAP);
    bar.style.position = 'fixed';
    bar.style.left = left + 'px';
    bar.style.top = rect.top + 'px';
    bar.style.width = EVAL_BAR_W + 'px';
    bar.style.height = rect.height + 'px';
  }

  // Evaluation bar only makes sense while playing a game. On analysis pages
  // (chess.com/analysis, /analysis/board, /analysis/game, ...) it stays hidden
  // so the analysis board and review tools are not disturbed.
  function isAnalysisPage() {
    const p = location.pathname;
    return /\/analysis(\b|\/|$)/.test(p) || p.includes('/analysis/') || p.includes('/game-review');
  }

  // Vertical evaluation bar in the column to the left of the board, styled
  // like chess.com's own: dark base #262421, one fill segment per side, and
  // the score label on the bigger half. The bar follows the board
  // orientation: with white at the bottom the white fill grows from the
  // bottom; with a flipped board (player is black) the white fill grows from
  // the top, so the side at the bottom of the bar always matches the side at
  // the bottom of the board. The number is from white's perspective
  // (positive = white ahead).
  function updateEvalBar(ov) {
    const lines = lastLines;
    const fen = lastFen;
    if (!enabled || !settings.showEvalBar || !lines.length || isAnalysisPage()) {
      ov.evalBar.style.display = 'none';
      ov.evalText.style.display = 'none';
      ov.evalFill.style.height = '50%';
      return;
    }
    // Re-attach if chess.com re-rendered <body>; then glue to the board.
    if (ov.evalBar.parentElement !== document.body) mountEvalBar(ov);
    else positionEvalBar(ov);
    ov.evalBar.style.display = 'block';
    ov.evalText.style.display = 'block';

    const pct = whiteWinPercent(fen, lines);
    ov.evalFill.style.height = pct + '%';
    const flipped = isFlipped(ov.board);
    ov.evalBar.classList.toggle('flipped', flipped);
    // Which side is bigger and where its fill sits on the bar.
    const whiteBigger = pct >= 50;

    const line = lines[0];
    const sideToMove = (fen || '').split(' ')[1] === 'b' ? 'b' : 'w';
    const sign = sideToMove === 'b' ? -1 : 1; // flip to white's point of view
    let label;
    if (line.type === 'mate') {
      const n = Math.abs(line.value);
      label = (line.value * sign > 0 ? '+' : '-') + 'M' + n;
    } else {
      const cp = (line.value * sign) / 100;
      label = (cp >= 0 ? '+' : '') + cp.toFixed(2);
    }
    ov.evalText.textContent = label.replace('-', '\u2212');
    // A long score (e.g. "−11.95") is wider than the 22px bar at 10px, so
    // switch to a smaller font (.long) instead of letting it run off the bar.
    ov.evalText.classList.toggle('long', ov.evalText.textContent.length > 5);

    // Label sits on the bigger half. With white at the bottom the bigger
    // half is white's side (bottom) when white is ahead; with a flipped board
    // white is at the top, so the label goes to the top when white is ahead.
    const labelAtBottom = whiteBigger !== flipped;
    const labelOnWhite = whiteBigger;
    ov.evalText.classList.toggle('on-white', labelOnWhite);
    ov.evalText.classList.toggle('on-dark', !labelOnWhite);
    ov.evalText.classList.toggle('pos-bottom', labelAtBottom);
    ov.evalText.classList.toggle('pos-top', !labelAtBottom);
  }

  // Which side sits at the bottom of the board? Chess.com marks a flipped
  // board with the `flipped` class and puts the '1' rank label at the bottom
  // when white is at the bottom (the board is shown from white's point of
  // view). When unsure, assume white is at the bottom.
  function isFlipped(board) {
    // 1) Chess.com's own flip marker. `flipped` is the board-reversed state;
    //    its sibling `flipped-black`/`flipped-*` markers also mean black-view.
    if (board.classList.contains('flipped')) return true;
    for (const c of board.classList) {
      if (c === 'flipped' || c.startsWith('flipped-')) return true;
    }
    // 2) Rank/file coordinate labels: at white's view the '1' rank label is at
    //    the bottom and the 'h' file label on the right; flipped it is at the
    //    top and 'a' on the left.
    const coords = board.querySelectorAll('.coordinate, .coords, [class*="coordinate"]');
    const boardRect = board.getBoundingClientRect();
    const midX = boardRect.left + boardRect.width / 2;
    const midY = boardRect.top + boardRect.height / 2;
    for (const c of coords) {
      const t = c.textContent.trim();
      const r = c.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (t === '1') return cy < midY; // '1' at the top -> flipped
      if (t === '8') return cy > midY; // '8' at the bottom -> flipped
      if (t === 'a') return cx < midX; // 'a' on the left -> flipped
      if (t === 'h') return cx > midX; // 'h' on the right -> flipped
    }
    // 3) A piece sitting on square-* elements: if the white king's square
    //    (e1 = square-51) is in the top half, the board is flipped. Uses the
    //    board's own element layout, which is authoritative in both views.
    const rect = board.getBoundingClientRect();
    const cellH = rect.height / 8;
    if (cellH > 0) {
      const wk = board.querySelector('.square-51');
      if (wk) {
        const r = wk.getBoundingClientRect();
        if (r.height > 0) {
          const rowFromTop = Math.floor((r.top - rect.top) / cellH);
          // e1 is rank 1: bottom row (row 7) in white view, top row (row 0) flipped
          if (rowFromTop <= 1) return true;
          if (rowFromTop >= 6) return false;
        }
      }
    }
    return false;
  }

  function squareCenter(board, rect, square) {
    const file = square.charCodeAt(0) - 96; // a=1 .. h=8
    const rank = Number(square[1]);
    // chess.com squares are `square-<file><rank>` (square-51 = e1)
    const cls = `square-${file}${rank}`;
    for (const el of board.querySelectorAll('.' + cls)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return { x: r.left - rect.left + r.width / 2, y: r.top - rect.top + r.height / 2 };
      }
    }
    // Fallback when no element carries the square class: lay out the grid
    // according to the board orientation, so flipped boards are not mirrored.
    const cellW = rect.width / 8;
    const cellH = rect.height / 8;
    const col = isFlipped(board) ? 8 - file : file - 1;
    const row = isFlipped(board) ? rank - 1 : 8 - rank;
    return { x: (col + 0.5) * cellW, y: (row + 0.5) * cellH };
  }

  // Outline of the arrow as one closed polygon: shaft (with a mitred bend for
  // knights) plus the triangular head. Knight moves trace an L - two squares
  // along the long leg, then one across - like chess.com's own arrows.
  function arrowPolygon(from, to, uci, square) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 8) return null;

    const df = Math.abs(uci.charCodeAt(0) - uci.charCodeAt(2));
    const dr = Math.abs(Number(uci[1]) - Number(uci[3]));
    const isKnight = (df === 1 && dr === 2) || (df === 2 && dr === 1);
    const knightL = isKnight && settings.knightL; // "Knight L" off -> straight arrow

    const w = square * 0.075;                       // shaft half-width
    const hw = square * 0.19;                       // head half-width
    const headLen = Math.min(square * 0.36, len * 0.45);
    const inset = square * 0.12;                    // start just off the piece center

    const unit = (x, y) => {
      const l = Math.hypot(x, y) || 1;
      return { x: x / l, y: y / l };
    };
    const perp = (d) => ({ x: -d.y, y: d.x });

    const corner = knightL
      ? df === 2
        ? { x: to.x, y: from.y }
        : { x: from.x, y: to.y }
      : null;
    const d1 = knightL
      ? unit(corner.x - from.x, corner.y - from.y)
      : unit(dx, dy);
    const d2 = knightL ? unit(to.x - corner.x, to.y - corner.y) : d1;
    const p1 = perp(d1);
    const p2 = perp(d2);

    const s = { x: from.x + d1.x * inset, y: from.y + d1.y * inset };
    const b = { x: to.x - d2.x * headLen, y: to.y - d2.y * headLen };

    if (knightL) {
      // 90-degree bend: the mitre point is corner +/- (p1 + p2) * w.
      return {
        headDir: d2,
        points: [
          { x: s.x + p1.x * w, y: s.y + p1.y * w },
          { x: corner.x + (p1.x + p2.x) * w, y: corner.y + (p1.y + p2.y) * w },
          { x: b.x + p2.x * w, y: b.y + p2.y * w },
          { x: b.x + p2.x * hw, y: b.y + p2.y * hw },
          to,
          { x: b.x - p2.x * hw, y: b.y - p2.y * hw },
          { x: b.x - p2.x * w, y: b.y - p2.y * w },
          { x: corner.x - (p1.x + p2.x) * w, y: corner.y - (p1.y + p2.y) * w },
          { x: s.x - p1.x * w, y: s.y - p1.y * w }
        ]
      };
    }
    return {
      headDir: d1,
      points: [
        { x: s.x + p1.x * w, y: s.y + p1.y * w },
        { x: b.x + p1.x * w, y: b.y + p1.y * w },
        { x: b.x + p1.x * hw, y: b.y + p1.y * hw },
        to,
        { x: b.x - p1.x * hw, y: b.y - p1.y * hw },
        { x: b.x - p1.x * w, y: b.y - p1.y * w },
        { x: s.x - p1.x * w, y: s.y - p1.y * w }
      ]
    };
  }

  // Do two percentage tags (centered at x,y with font size s) overlap?
  function hitBox(x, y, s, occupied) {
    for (const o of occupied) {
      if (Math.abs(x - o.x) < (s + o.s) * 0.95 && Math.abs(y - o.y) < (s + o.s) * 0.9) {
        return true;
      }
    }
    return false;
  }

  function addArrow(svg, from, to, colors, square, uci, text, occupied) {
    const shape = arrowPolygon(from, to, uci, square);
    if (!shape) return;
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute(
      'points',
      shape.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
    );
    poly.setAttribute('fill', colors.fill);
    poly.setAttribute('stroke', colors.outline);
    poly.setAttribute('stroke-width', Math.max(1.5, square * 0.035).toFixed(1));
    poly.setAttribute('stroke-linejoin', 'round');
    poly.setAttribute('paint-order', 'stroke');
    poly.setAttribute('opacity', '0.85');
    svg.appendChild(poly);

    // Percentage tag placed on the side of the arrow head, clamped to the
    // board. Collision with tags already placed is resolved by the caller
    // (drawArrows), which passes the list of occupied boxes.
    if (text) {
      const size = Math.max(10, square * 0.22);
      const px = -shape.headDir.y;
      const py = shape.headDir.x;
      const offset = square * 0.19 + size;
      const vb = svg.viewBox.baseVal;
      let x = to.x + px * offset;
      let y = to.y + py * offset;
      // If the preferred spot is taken, try the other side of the head.
      if (hitBox(x, y, size, occupied)) {
        x = to.x - px * offset;
        y = to.y - py * offset;
      }
      if (hitBox(x, y, size, occupied)) {
        // Still taken: walk outward along the perpendicular direction until
        // a free slot is found (both sides), so tags never pile up.
        for (let k = 1; k <= 6; k++) {
          const cand = [
            { x: to.x + px * offset, y: to.y + py * offset + k * size * 1.1 },
            { x: to.x - px * offset, y: to.y - py * offset + k * size * 1.1 },
            { x: to.x + px * offset, y: to.y + py * offset - k * size * 1.1 },
            { x: to.x - px * offset, y: to.y - py * offset - k * size * 1.1 }
          ].find((c) => !hitBox(c.x, c.y, size, occupied));
          if (cand) { x = cand.x; y = cand.y; break; }
        }
      }
      x = Math.min(Math.max(x, size), Math.max(size, vb.width - size));
      y = Math.min(Math.max(y, size), Math.max(size, vb.height - size));
      occupied.push({ x, y, s: size });
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', x.toFixed(1));
      label.setAttribute('y', y.toFixed(1));
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('dominant-baseline', 'central');
      label.setAttribute('font-size', size.toFixed(1));
      label.setAttribute('font-weight', '700');
      label.setAttribute('font-family', 'ui-monospace, Consolas, monospace');
      label.setAttribute('fill', colors.fill);
      label.setAttribute('stroke', 'rgba(0, 0, 0, 0.8)');
      label.setAttribute('stroke-width', (size * 0.22).toFixed(1));
      label.setAttribute('stroke-linejoin', 'round');
      label.setAttribute('paint-order', 'stroke');
      label.textContent = text;
      svg.appendChild(label);
    }
  }

  function drawArrows() {
    const ov = ensureOverlay();
    if (!ov) return;
    const rect = ov.board.getBoundingClientRect();
    // Keep the eval bar glued to the board's left edge in case the board
    // moved (scroll, resize, chess.com re-rendering its layout).
    if (ov.evalBar && ov.evalBar.isConnected && ov.evalBar.style.display !== 'none') {
      if (ov.evalBar.parentElement !== document.body) mountEvalBar(ov);
      else positionEvalBar(ov);
    }
    ov.svg.setAttribute('viewBox', `0 0 ${Math.max(1, rect.width)} ${Math.max(1, rect.height)}`);
    ov.svg.replaceChildren();
    ov.label.replaceChildren();
    if (!enabled || !lastLines.length) {
      ov.evalBar.style.display = 'none';
      ov.evalText.style.display = 'none';
      if (statusText) {
        const span = document.createElement('span');
        span.className = 'status';
        span.textContent = statusText;
        ov.label.appendChild(span);
      }
      return;
    }

    updateEvalBar(ov);
    const square = Math.min(rect.width, rect.height) / 8;
    const occupied = [];
    lastLines.slice(0, hintCount(lastLines)).forEach((line, i) => {
      const uci = line.uci || '';
      if (uci.length < 4) return;
      const colors = COLORS[i % COLORS.length];
      addArrow(
        ov.svg,
        squareCenter(ov.board, rect, uci.slice(0, 2)),
        squareCenter(ov.board, rect, uci.slice(2, 4)),
        colors,
        square,
        uci,
        settings.showPercent ? `${winPercent(line)}%` : '',
        occupied
      );
    });
  }

  // --- wiring ----------------------------------------------------------

  function setStatus(text) {
    if (statusText === text) return;
    statusText = text;
    drawArrows();
  }

  setInterval(() => {
    if (!enabled) return;
    if (!findBoard()) {
      setStatus('hints: board belum ketemu');
      return;
    }
    const fen = normalizeFen(fenFromGame() || fenFromDom());
    if (!fen || fen === lastFen) return;
    // Only analyze once the position has settled, so quick updates
    // (animations, clicking around) don't keep restarting the search.
    if (fen !== pendingFen) {
      pendingFen = fen;
      pendingSince = Date.now();
      return;
    }
    if (Date.now() - pendingSince < SETTLE_MS) return;
    lastFen = fen;
    if (!engineReady) {
      setStatus('hints: engine siap-siap...');
      initEngine();
      return;
    }
    setStatus('hints: engine mikir...');
    requestAnalysis(fen);
  }, POLL_MS);

  window.addEventListener('resize', () => {
    if (lastLines.length) drawArrows();
    if (overlay && overlay.evalBar && overlay.evalBar.style.display !== 'none') positionEvalBar(overlay);
  });
  // Layout changes (sidebar toggles, board resize, scroll) also move the
  // board; keep the bar glued to its left edge.
  window.addEventListener('scroll', () => {
    const ov = overlay;
    if (ov && ov.evalBar && ov.evalBar.style.display !== 'none') positionEvalBar(ov);
  }, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      const ov = overlay;
      if (ov && ov.evalBar && ov.evalBar.style.display !== 'none') {
        positionEvalBar(ov);
        if (lastLines.length) drawArrows();
      }
    }).observe(document.documentElement);
  }

  // --- settings (popup "Lolok Chees") ----------------------------------
  const hasStorage = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;

  function applySettings(next) {
    const prevLevel = clampLevel(settings.level);
    const prevSearch = clampSearch(settings.searchMode);
    Object.assign(settings, DEFAULTS, next);
    settings.level = clampLevel(settings.level);
    settings.searchMode = clampSearch(settings.searchMode);
    const on = !!settings.enabled;
    if (on !== enabled) {
      enabled = on;
      if (enabled) {
        lastFen = null;
        pendingFen = null;
      } else {
        lastLines = [];
        drawArrows();
      }
    } else if (settings.level !== prevLevel || settings.searchMode !== prevSearch) {
      // Level or search scope changed: re-run the engine on the same position
      // with the new depth/movetime/nodes so the hints actually change.
      if (enabled) {
        clearTimeout(retryTimer);
        retryTimer = null;
        retriedFen = null;
        if (analyzing && worker) {
          // Cut the old search short; the poll loop will re-send the position
          // with the new level once the engine acknowledges the stop.
          try {
            worker.postMessage('stop');
          } catch {
            /* worker already gone */
          }
        }
        lastFen = null;
        pendingFen = null;
      }
      drawArrows();
    } else {
      // Only visual options changed: redraw from the lines already computed.
      drawArrows();
    }
  }

  if (hasStorage) {
    chrome.storage.local.get(DEFAULTS, (stored) => applySettings(stored || {}));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const patch = {};
      for (const k of Object.keys(DEFAULTS)) {
        if (changes[k]) patch[k] = changes[k].newValue;
      }
      if (Object.keys(patch).length) applySettings({ ...settings, ...patch });
    });
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.altKey || e.key.toLowerCase() !== 'h') return;
      e.preventDefault();
      const next = !enabled;
      // Keep the popup in sync: the storage listener applies the change.
      if (hasStorage) chrome.storage.local.set({ enabled: next });
      else applySettings({ ...settings, enabled: next });
    },
    true
  );

  initEngine();
})();
