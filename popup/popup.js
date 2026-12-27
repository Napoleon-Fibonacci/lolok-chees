(() => {
  'use strict';

  const DEFAULTS = {
    enabled: true,
    showEvalBar: true,
    showPercent: true,
    knightL: true,
    maxHints: 5, // 5 = auto (1-5 sesuai keunggulan)
    level: 2 // 0 = Human, 1 = Low, 2 = Mid, 3 = High
  };
  const LEVEL_LABELS = { 0: 'Human', 1: 'Low', 2: 'Mid', 3: 'High' };
  const LEVEL_IDS = [0, 1, 2, 3];
  const clampLevel = (v) => {
    const n = Number(v);
    return LEVEL_IDS.includes(n) ? n : 2;
  };

  const ids = ['enabled', 'showEvalBar', 'showPercent', 'knightL', 'maxHints'];
  const el = {};
  ids.forEach((id) => { el[id] = document.getElementById(id); });
  // Current hint level (1-3); kept in a variable because the level UI is a
  // row of buttons, not an <input>.
  let currentLevel = DEFAULTS.level;

  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const maxHintsVal = document.getElementById('maxHintsVal');
  const levelVal = document.getElementById('levelVal');
  const levelBtns = Array.from(document.querySelectorAll('.seg-btn'));
  const resetBtn = document.getElementById('resetBtn');

  function applyToUi(settings) {
    el.enabled.checked = !!settings.enabled;
    el.showEvalBar.checked = !!settings.showEvalBar;
    el.showPercent.checked = !!settings.showPercent;
    el.knightL.checked = !!settings.knightL;
    el.maxHints.value = String(settings.maxHints || 5);
    maxHintsVal.textContent = Number(el.maxHints.value) >= 5 ? 'Auto' : el.maxHints.value;

    const level = clampLevel(settings.level);
    currentLevel = level;
    levelVal.textContent = LEVEL_LABELS[level];
    levelBtns.forEach((b) => {
      const on = Number(b.dataset.level) === level;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    // Sub-options are meaningless while Hints is off.
    const off = !settings.enabled;
    ['showEvalBar', 'showPercent', 'knightL', 'maxHints'].forEach((k) => { el[k].disabled = off; });
    levelBtns.forEach((b) => { b.disabled = off; });
    statusDot.classList.toggle('off', off);
    statusText.textContent = off
      ? 'Hints nonaktif — tekan Alt+H untuk nyalakan'
      : `Hints aktif · level ${LEVEL_LABELS[level]} — buka game di chess.com`;
  }

  chrome.storage.local.get(DEFAULTS, (stored) => {
    applyToUi({ ...DEFAULTS, ...stored });
  });

  function save(patch) {
    chrome.storage.local.set(patch, () => {
      maxHintsVal.textContent = Number(patch.maxHints ?? el.maxHints.value) >= 5 ? 'Auto' : String(patch.maxHints ?? el.maxHints.value);
    });
  }

  ['enabled', 'showEvalBar', 'showPercent', 'knightL'].forEach((k) => {
    el[k].addEventListener('change', () => {
      save({ [k]: el[k].checked });
      if (k === 'enabled') applyToUi({ ...readAll(), [k]: el[k].checked });
    });
  });

  el.maxHints.addEventListener('input', () => {
    maxHintsVal.textContent = Number(el.maxHints.value) >= 5 ? 'Auto' : el.maxHints.value;
    save({ maxHints: Number(el.maxHints.value) });
  });

  levelBtns.forEach((b) => {
    b.addEventListener('click', () => {
      if (b.disabled) return;
      currentLevel = clampLevel(b.dataset.level);
      save({ level: currentLevel });
      applyToUi({ ...readAll(), level: currentLevel });
    });
  });

  resetBtn.addEventListener('click', () => {
    chrome.storage.local.set(DEFAULTS, () => applyToUi(DEFAULTS));
  });

  // Keep the panel in sync when Alt+H (or another tab) changes the state.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const cur = readAll();
    let touched = false;
    for (const k of ids) {
      if (changes[k]) {
        cur[k] = changes[k].newValue;
        touched = true;
      }
    }
    if (changes.level) {
      cur.level = changes.level.newValue;
      touched = true;
    }
    if (touched) applyToUi(cur);
  });

  function readAll() {
    const s = { level: currentLevel };
    ids.forEach((k) => {
      if (k === 'maxHints') s[k] = Number(el.maxHints.value);
      else s[k] = el[k].checked;
    });
    return s;
  }
})();
