(() => {
  'use strict';

  const DEFAULTS = {
    enabled: true,
    showEvalBar: true,
    showPercent: true,
    knightL: true,
    maxHints: 5 // 5 = auto (1-5 sesuai keunggulan)
  };

  const ids = ['enabled', 'showEvalBar', 'showPercent', 'knightL', 'maxHints'];
  const el = {};
  ids.forEach((id) => { el[id] = document.getElementById(id); });

  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const maxHintsVal = document.getElementById('maxHintsVal');
  const resetBtn = document.getElementById('resetBtn');

  function applyToUi(settings) {
    el.enabled.checked = !!settings.enabled;
    el.showEvalBar.checked = !!settings.showEvalBar;
    el.showPercent.checked = !!settings.showPercent;
    el.knightL.checked = !!settings.knightL;
    el.maxHints.value = String(settings.maxHints || 5);
    maxHintsVal.textContent = Number(el.maxHints.value) >= 5 ? 'Auto' : el.maxHints.value;

    // Sub-options are meaningless while Hints is off.
    const off = !settings.enabled;
    ['showEvalBar', 'showPercent', 'knightL', 'maxHints'].forEach((k) => { el[k].disabled = off; });
    statusDot.classList.toggle('off', off);
    statusText.textContent = off
      ? 'Hints nonaktif — tekan Alt+H untuk nyalakan'
      : 'Hints aktif — buka game di chess.com';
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
    if (touched) applyToUi(cur);
  });

  function readAll() {
    const s = {};
    ids.forEach((k) => {
      s[k] = k === 'maxHints' ? Number(el.maxHints.value) : el[k].checked;
    });
    return s;
  }
})();
