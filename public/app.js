(function () {
'use strict';

const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const baseName = p => String(p || '').replace(/\\/g, '/').split('/').pop().trim();

let films = [];
let currentFile = null;
let currentData = null;
let currentFolder = null;

let newsList = [];
let currentNewsFile = null;
let currentNewsData = null;
let newsLoaded = false;

const toastEl = $('#toast');
function toast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ── Нормализация списков ──────────────────────────────────────────────────
function titleCaseWords(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/(^|[\s\-–—])([a-zа-яё])/g, (m, sep, ch) => sep + ch.toUpperCase());
}

function uniqCaseInsensitive(arr) {
  const seen = new Set();
  const out = [];
  for (const v of arr) {
    const key = String(v).toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function normalizeCountryOrGenre(str) {
  const parts = String(str || '')
    .replace(/[;,]/g, ' ')
    .split(/\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  return uniqCaseInsensitive(parts.map(titleCaseWords)).join(', ');
}

function normalizePeople(str) {
  const raw = String(str || '').trim();
  if (!raw) return '';

  const hasDelims = /[,;\r\n]/.test(raw);
  let chunks = [];

  if (hasDelims) {
    chunks = raw.split(/[\r\n,;]+/)
      .map(s => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  } else {
    const words = raw.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += 2) {
      chunks.push(words.slice(i, i + 2).join(' '));
    }
  }

  const formatted = chunks.map(p => {
    const words = p.split(' ').filter(Boolean);
    return words.map(w => titleCaseWords(w)).join(' ');
  });

  return uniqCaseInsensitive(formatted).join(', ');
}

const NORM_LABELS = {
  country: 'Страны',
  studios: 'Студии',
  genres: 'Жанры',
  director: 'Режиссёры',
  actors: 'Актёры',
};

// ── Автомаска продолжительности ЧЧ:ММ:СС ──────────────────────────────────
function maskDurationInput(el) {
  if (!el) return;

  el.addEventListener('input', () => {
    const digits = String(el.value || '').replace(/\D/g, '').slice(0, 6);
    let out = '';
    if (digits.length <= 2) out = digits;
    else if (digits.length <= 4) out = digits.slice(0, 2) + ':' + digits.slice(2);
    else out = digits.slice(0, 2) + ':' + digits.slice(2, 4) + ':' + digits.slice(4);
    el.value = out;
  });

  el.addEventListener('blur', () => {
    const v = String(el.value || '').trim();
    if (v && !/^\d{2}:\d{2}:\d{2}$/.test(v)) {
      toast('Продолжительность должна быть в формате ЧЧ:ММ:СС (например 01:30:40)');
    }
  });
}

// ── Автомаска времени ЧЧ:ММ (для времени раздачи) ─────────────────────────
function maskTimeInput(el) {
  if (!el) return;

  el.addEventListener('input', () => {
    const digits = String(el.value || '').replace(/\D/g, '').slice(0, 4);
    let out = '';
    if (digits.length <= 2) out = digits;
    else out = digits.slice(0, 2) + ':' + digits.slice(2);
    el.value = out;
  });

  el.addEventListener('blur', () => {
    const v = String(el.value || '').trim();
    if (v && !/^\d{2}:\d{2}$/.test(v)) {
      toast('Время должно быть в формате ЧЧ:ММ (например 09:00)');
    }
  });
}

// ── Показ/скрытие блока ремастера ─────────────────────────────────────────
function toggleRemasterBlock() {
  const form = $('#film-form');
  const block = $('#remaster-block');
  const rm = form?.elements['remaster'];
  if (!block || !rm) return;
  block.style.display = rm.checked ? '' : 'none';
}

// ── Тема ──────────────────────────────────────────────────────────────────
function applyTheme(t) { document.body.classList.toggle('light', t === 'light'); }
const savedTheme = localStorage.getItem('adminTheme') || 'dark';
applyTheme(savedTheme);
$('#btn-theme')?.addEventListener('click', () => {
  const next = document.body.classList.contains('light') ? 'dark' : 'light';
  localStorage.setItem('adminTheme', next);
  applyTheme(next);
});

// ── Вкладки ───────────────────────────────────────────────────────────────
function showTab(tab) {
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  const filmsPane = $('#pane-films');
  const newsPane  = $('#pane-news');
  const sideFilms = $('#sidebar-films');
  const sideNews  = $('#sidebar-news');
  if (tab === 'news') {
    if (filmsPane) filmsPane.style.display = 'none';
    if (newsPane) newsPane.style.display  = 'block';
    if (sideFilms) sideFilms.style.display = 'none';
    if (sideNews) sideNews.style.display = 'flex';
    if (!newsLoaded) { loadNews(); newsLoaded = true; }
  } else {
    if (newsPane) newsPane.style.display  = 'none';
    if (filmsPane) filmsPane.style.display = 'block';
    if (sideNews) sideNews.style.display = 'none';
    if (sideFilms) sideFilms.style.display = 'flex';
  }
}

$$('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ══════════════════════════════════════════════════════════════════════════
// ФИЛЬМЫ
// ══════════════════════════════════════════════════════════════════════════

async function loadFilms() {
  const r = await api('/api/films');
  films = r.films || [];
  renderFilmList();
}

function imgUrl(name, folder) {
  if (!name) return '';
  const clean = baseName(name);
  const f = folder || currentFolder || '';
  return `/site/images/screenshots/${encodeURIComponent(f)}/${encodeURIComponent(clean)}`;
}

function renderFilmList() {
  const q = ($('#f-search')?.value || '').toLowerCase().trim();
  const rem = $('#f-remaster')?.value || 'false';
  const sort = $('#f-sort')?.value || 'id';

  let list = films.filter(f => {
    const d = f.data || {};
    if (q && !(String(d.id || '') + ' ' + String(d.titleRu || '') + ' ' + String(d.title || '')).toLowerCase().includes(q)) return false;
    if (rem === 'true' && !d.remaster) return false;
    return true;
  });

  list.sort((a, b) => {
    const A = a.data || {}, B = b.data || {};
    if (sort === 'titleRu') return String(A.titleRu || '').localeCompare(String(B.titleRu || ''), 'ru');
    if (sort === 'year') return String(A.year || '').localeCompare(String(B.year || ''));
    return String(A.id || a.file).localeCompare(String(B.id || b.file));
  });

  const el = $('#film-list');
  if (!el) return;
  if (!list.length) { el.innerHTML = '<div class="muted" style="padding:12px">Ничего не найдено</div>'; }
  else {
    el.innerHTML = list.map(f => {
      const d = f.data || {};
      const active = f.file === currentFile ? ' active' : '';
      const badge = d.remaster ? '<span class="fi-badge">ремастер</span>' : '';
      const draft = f.file.startsWith('_draft-') ? ' <span class="fi-badge" style="background:rgba(245,158,11,.2);color:#f59e0b">черновик</span>' : '';
      const err = f.error ? ' <span style="color:#ff9a9a">⚠</span>' : '';
      const thumb = d.poster ? `<div class="film-thumb"><img src="${imgUrl(d.poster, f.folder || f.file.replace(/\.json$/, ''))}" alt="" loading="lazy" onerror="this.style.opacity=.2"></div>` : '';
      return `<div class="film-item${active}" data-file="${esc(f.file)}">
        ${thumb}
        <div class="fi-text">
          <div class="fi-title">${esc(d.titleRu || d.id || f.file)}${badge}${draft}${err}</div>
          <div class="fi-sub">${esc(f.file)} · ${esc(d.year || '—')}${d.quality ? ' · ' + esc(d.quality) : ''}</div>
        </div>
      </div>`;
    }).join('');
  }
  const cnt = $('#film-count');
  if (cnt) cnt.textContent = String(list.length);
}

$('#film-list')?.addEventListener('click', e => {
  const item = e.target.closest('.film-item');
  if (!item) return;
  openFilm(item.dataset.file);
});

['#f-search', '#f-remaster', '#f-sort'].forEach(sel => {
  const el = $(sel);
  if (!el) return;
  el.addEventListener('input', renderFilmList);
  el.addEventListener('change', renderFilmList);
});

async function openFilm(file) {
  try {
    const r = await api(`/api/films/${encodeURIComponent(file)}`);
    currentFile = r.file;
    currentData = r.data;
    currentFolder = r.folder || r.file.replace(/\.json$/, '');
    fillForm(currentData);
    showTab('films');
    const empty = $('#editor-empty');
    const form = $('#film-form');
    if (empty) empty.hidden = true;
    if (form) form.hidden = false;
    const title = $('#form-title');
    if (title) title.textContent = `Редактирование: ${currentData.titleRu || currentData.id || file}`;
    const err = $('#form-error');
    if (err) err.hidden = true;
    renderFilmList();
  } catch (e) { toast('Ошибка: ' + e.message); }
}

function renderPosterPreview(name) {
  const wrap = $('#poster-preview');
  if (!wrap) return;
  if (!name) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="thumb-wrap">
      <img src="${imgUrl(name)}" alt="Постер" onerror="this.style.opacity=.2">
      <button type="button" class="thumb-remove" title="Удалить постер">✕</button>
    </div>`;
  wrap.querySelector('.thumb-remove')?.addEventListener('click', () => {
    const posterEl = $('#film-form')?.elements['poster'];
    if (posterEl) posterEl.value = '';
    renderPosterPreview('');
  });
}

function renderShotsPreview(names) {
  const wrap = $('#shots-preview');
  if (!wrap) return;
  if (!names.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = names.map((n, i) => `
    <div class="thumb-wrap" data-shot-index="${i}">
      <img src="${imgUrl(n)}" alt="${esc(n)}" onerror="this.style.opacity=.2">
      <button type="button" class="thumb-remove" title="Удалить">✕</button>
    </div>`).join('');
  wrap.querySelectorAll('.thumb-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = +btn.closest('.thumb-wrap').dataset.shotIndex;
      const sc = $('#film-form')?.elements['screenshots'];
      if (!sc) return;
      const lines = sc.value.split('\n').map(s => s.trim()).filter(Boolean);
      lines.splice(idx, 1);
      sc.value = lines.join('\n');
      renderShotsPreview(lines);
    });
  });
}

function parseNnmShots(text) {
  const s = String(text || '');
  const items = [];
  const re = /\[URL=([^\]]+)\]\s*\[(?:img|IMG)\]([^\[]+)\[\/(?:img|IMG)\]\s*\[\/URL\]/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    items.push({ url: m[1].trim(), img: m[2].trim(), raw: m[0] });
  }
  return items;
}

function renderNnmShotsPreviewInto(text, wrap) {
  if (!wrap) return;
  const items = parseNnmShots(text);
  if (!items.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = items.map((it, i) => `
    <div class="thumb-wrap" data-nnm-shot-index="${i}" title="${esc(it.url)}">
      <img src="${esc(it.img)}" alt="Кадр ${i + 1}" loading="lazy" onerror="this.style.opacity=.2">
      <button type="button" class="thumb-remove" title="Удалить BB-код">✕</button>
    </div>`).join('');
  wrap.querySelectorAll('.thumb-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = +btn.closest('.thumb-wrap').dataset.nnmShotIndex;
      const ta = $('#film-form')?.elements['nnmScreenshots'];
      if (!ta) return;
      const currentItems = parseNnmShots(ta.value);
      currentItems.splice(idx, 1);
      ta.value = currentItems.map(x => x.raw).join(' ');
      renderNnmShotsPreviewInto(ta.value, wrap);
    });
  });
}

function renderRutrackerComparePreviewInto(text, wrap) {
  if (!wrap) return;
  const items = parseNnmShots(text);
  if (!items.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = items.map((it, i) => `
    <div class="thumb-wrap" data-compare-shot-index="${i}" title="${esc(it.url)}">
      <img src="${esc(it.img)}" alt="Кадр ${i + 1}" loading="lazy" onerror="this.style.opacity=.2">
      <button type="button" class="thumb-remove" title="Удалить BB-код">✕</button>
    </div>`).join('');
  wrap.querySelectorAll('.thumb-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = +btn.closest('.thumb-wrap').dataset.compareShotIndex;
      const ta = $('#film-form')?.elements['rutrackerCompareScreens'];
      if (!ta) return;
      const currentItems = parseNnmShots(ta.value);
      currentItems.splice(idx, 1);
      ta.value = currentItems.map(x => x.raw).join(' ');
      renderRutrackerComparePreviewInto(ta.value, wrap);
    });
  });
}

function parseBitrate(value, fallbackUnit = 'Mbps') {
  if (value === null || value === undefined || String(value).trim() === '') {
    return { value: '', unit: fallbackUnit };
  }
  const s = String(value).trim();
  const m = s.match(/^([\d.,]+)\s*([A-Za-z]+)?/);
  if (!m) return { value: s, unit: fallbackUnit };
  const num = m[1].replace(',', '.');
  let unit = (m[2] || fallbackUnit).trim();
  const low = unit.toLowerCase();
  if (low === 'kbps' || low === 'k') unit = 'kbps';
  else if (low === 'mbps' || low === 'm') unit = 'Mbps';
  else if (low === 'gbps' || low === 'g') unit = 'Gbps';
  else unit = fallbackUnit;
  return { value: num, unit };
}

function parseAudioBitrate(value) {
  if (value === null || value === undefined || String(value).trim() === '') return '';
  return String(value).replace(/[^\d.,]/g, '').replace(',', '.');
}

function parseResolution(str) {
  const s = String(str ?? '').trim();
  if (!s) return { w: '', h: '' };
  const m = s.match(/^(\d+)\s*[x×*хХ]\s*(\d+)/i);
  if (m) return { w: m[1], h: m[2] };
  const nums = s.match(/\d+/g) || [];
  return { w: nums[0] || '', h: nums[1] || '' };
}

function isSelect(el) { return !!el && el.tagName === 'SELECT' && el.options; }
function hasOption(sel, value) {
  if (!isSelect(sel)) return false;
  return Array.from(sel.options || []).some(o => o.value === value);
}
function setSelectValue(sel, val) {
  if (!isSelect(sel)) return;
  const v = String(val ?? '');
  if (v && !hasOption(sel, v)) {
    const opt = document.createElement('option');
    opt.value = v; opt.textContent = v;
    sel.appendChild(opt);
  }
  sel.value = v;
}

function getHdrValues() {
  return $$('#video-hdr-checks input[type="checkbox"]:checked').map(c => c.value);
}
function setHdrValues(value) {
  const container = $('#video-hdr-checks');
  if (!container) return;
  const arr = String(value || '').split(',').map(s => s.trim()).filter(Boolean);
  const existing = $$('#video-hdr-checks input[type="checkbox"]').map(c => c.value);
  arr.forEach(v => {
    if (!existing.includes(v)) {
      const label = document.createElement('label');
      label.className = 'check';
      label.innerHTML = `<input type="checkbox" value="${esc(v)}"> ${esc(v)}`;
      container.appendChild(label);
    }
  });
  $$('#video-hdr-checks input[type="checkbox"]').forEach(c => { c.checked = arr.includes(c.value); });
  syncHdrHidden();
}
function syncHdrHidden() {
  const hidden = $('#video-hdr-value');
  if (hidden) hidden.value = getHdrValues().join(', ');
}
$('#video-hdr-checks')?.addEventListener('change', syncHdrHidden);

function fillForm(d) {
  const form = $('#film-form');
  if (!form || !d) return;

  ['id','title','titleRu','year','description','rutracker','nnmclub'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = d[k] ?? '';
  });

  const durEl = form.elements['duration'];
  if (durEl) durEl.value = d.duration ?? '';

  const posterEl = form.elements['poster'];
  if (posterEl) posterEl.value = d.poster ? baseName(d.poster) : '';
  renderPosterPreview(posterEl ? posterEl.value : '');

  setSelectValue(form.elements['quality'], d.quality ?? '');

  ['country','genres','director','actors'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = Array.isArray(d[k]) ? d[k].join(', ') : '';
  });

  ['releaseType','ageRating','mpaa'].forEach(k => {
    const el = form.elements[k];
    if (el) setSelectValue(el, d[k] ?? '');
  });

  ['kp','imdb','sampleUrl','posterExternalUrl','upscaleProgram','sourceInfo','sourceUrl','whatDone','seedTimeFrom','seedTimeTo'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = d[k] ?? '';
  });

  const studiosEl = form.elements['studios'];
  if (studiosEl) studiosEl.value = Array.isArray(d.studios) ? d.studios.join(', ') : '';

  const nnmShotsEl = form.elements['nnmScreenshots'];
  if (nnmShotsEl) {
    nnmShotsEl.value = d.nnmScreenshots || '';
    renderNnmShotsPreviewInto(nnmShotsEl.value, $('#nnm-shots-preview'));
  }

  const compareEl = form.elements['rutrackerCompareScreens'];
  if (compareEl) {
    compareEl.value = d.rutrackerCompareScreens || '';
    renderRutrackerComparePreviewInto(compareEl.value, $('#rutracker-compare-preview'));
  }

  const mediaInfoEl = form.elements['mediaInfo'];
  if (mediaInfoEl) mediaInfoEl.value = d.mediaInfo || '';

  const sc = form.elements['screenshots'];
  if (sc) {
    sc.value = Array.isArray(d.screenshots) ? d.screenshots.map(baseName).join('\n') : '';
    renderShotsPreview(sc.value.split('\n').map(s => s.trim()).filter(Boolean));
  }

  const rm = form.elements['remaster'];
  if (rm) rm.checked = Boolean(d.remaster);

  const v = d.video || {};

  const res = parseResolution(v.resolution);
  const resWEl = form.elements['video.resolution.width'];
  const resHEl = form.elements['video.resolution.height'];
  if (resWEl) resWEl.value = res.w;
  if (resHEl) resHEl.value = res.h;

  setSelectValue(form.elements['video.codec'], v.codec ?? '');
  setSelectValue(form.elements['video.bitDepth'], v.bitDepth ?? '');
  setSelectValue(form.elements['video.colorSpace'], v.colorSpace ?? '');
  setSelectValue(form.elements['video.frameRate'], v.frameRate ?? '');

  const fpEl = form.elements['video.formatProfile'];
  if (fpEl) fpEl.value = v.formatProfile ?? '';

  setHdrValues(v.hdr ?? '');

  const br = parseBitrate(v.bitrate, 'Mbps');
  const brValEl = form.elements['video.bitrate.value'];
  const brUnitEl = form.elements['video.bitrate.unit'];
  if (brValEl) brValEl.value = br.value;
  setSelectValue(brUnitEl, br.unit);

  form._audioWasArray = Array.isArray(d.audio?.[0]);
  renderAudio(d.audio || []);
  renderSubs(d.subtitlesList || []);

  toggleRemasterBlock();
}

function renderAudio(audio) {
  const list = $('#audio-list');
  if (!list) return;
  list.innerHTML = '';
  (audio || []).forEach((t, i) => list.appendChild(audioRow(t, i)));
}

function audioToObj(t) {
  if (Array.isArray(t)) {
    const [codec, bitrate, channels, dubType, dubStudio, language] = t;
    return { codec, bitrate, channels, dubType, dubStudio, language };
  }
  return t && typeof t === 'object' ? { ...t } : {};
}

const AUDIO_CODECS = ['AC-3','E-AC-3','DTS','TrueHD','DTS-HD MA','AAC','OPUS','FLAC','MP3','PCM','Vorbis','Dolby Digital Plus'];
const DUB_TYPES = ['Полный дубляж','Многоголосый','Двухголосый','Одноголосый','Авторский','Оригинал','Dub','Original'];

const LANGUAGES = ['Русский','Английский','Украинский','Французский','Немецкий','Испанский','Итальянский','Японский','Китайский','Польский','Корейский'];
const SUB_LANGS = ['Русский','Английский','Украинский','Французский','Немецкий','Испанский','Итальянский','Японский','Китайский','Польский','Корейский'];
const SUB_TYPES = ['Full','SDH','Forced','Signs & Songs','Commentary'];

function optionsHtml(list, current) {
  const arr = [...list];
  const cur = String(current ?? '');
  if (cur && !arr.includes(cur)) arr.push(cur);
  return `<option value="">— не указано —</option>` +
    arr.map(v => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(v)}</option>`).join('');
}

function audioRow(track, i) {
  const t = audioToObj(track);
  const bitrateNum = parseAudioBitrate(t.bitrate);
  const channelsVal = String(t.channels ?? '').replace(/[^\d]/g, '');

  const div = document.createElement('div');
  div.className = 'audio-item';
  div.dataset.audioIndex = i;
  div.innerHTML = `
    <div class="audio-head"><span>Дорожка ${i + 1}</span><button type="button" class="btn btn-danger btn-remove-audio">Удалить</button></div>
    <div class="grid-2">
      <label class="field"><span>Кодек</span>
        <select class="input" data-a="codec" required>${optionsHtml(AUDIO_CODECS, t.codec)}</select>
      </label>
      <label class="field"><span>Битрейт</span>
        <div class="input-group">
          <input class="input" data-a="bitrate" type="number" min="0" step="1" value="${esc(bitrateNum)}" required>
          <span class="input-unit input-unit-fixed">kbps</span>
        </div>
      </label>
      <label class="field"><span>Каналов (1–10)</span>
        <input class="input" data-a="channels" type="number" min="1" max="10" step="1" value="${esc(channelsVal)}" required>
      </label>
      <label class="field"><span>Тип дубляжа</span>
        <select class="input" data-a="dubType" required>${optionsHtml(DUB_TYPES, t.dubType)}</select>
      </label>
      <label class="field"><span>Студия</span>
        <input class="input" data-a="dubStudio" value="${esc(t.dubStudio ?? '')}">
      </label>
      <label class="field"><span>Язык</span>
        <select class="input" data-a="language" required>${optionsHtml(LANGUAGES, t.language)}</select>
      </label>
    </div>`;
  div.querySelector('.btn-remove-audio')?.addEventListener('click', () => div.remove());
  return div;
}

$('#btn-add-audio')?.addEventListener('click', () => {
  const list = $('#audio-list');
  if (!list) return;
  list.appendChild(audioRow({}, list.children.length));
});

function renderSubs(subs) {
  const list = $('#subs-list');
  if (!list) return;
  list.innerHTML = '';
  (subs || []).forEach((s, i) => list.appendChild(subRow(s, i)));
}

function subRow(sub, i) {
  const s = (sub && typeof sub === 'object') ? sub : {};
  const div = document.createElement('div');
  div.className = 'audio-item';
  div.dataset.subIndex = i;
  div.innerHTML = `
    <div class="audio-head"><span>Субтитр ${i + 1}</span><button type="button" class="btn btn-danger btn-remove-sub">Удалить</button></div>
    <div class="grid-2">
      <label class="field"><span>Язык субтитров</span>
        <select class="input" data-s="language" required>${optionsHtml(SUB_LANGS, s.language)}</select>
      </label>
      <label class="field"><span>Тип</span>
        <select class="input" data-s="type" required>${optionsHtml(SUB_TYPES, s.type)}</select>
      </label>
    </div>`;
  div.querySelector('.btn-remove-sub')?.addEventListener('click', () => div.remove());
  return div;
}

$('#btn-add-sub')?.addEventListener('click', () => {
  const list = $('#subs-list');
  if (!list) return;
  list.appendChild(subRow({}, list.children.length));
});

function collectForm() {
  const form = $('#film-form');
  if (!form) return {};
  const d = JSON.parse(JSON.stringify(currentData || {}));

  ['id','title','titleRu','year','description','rutracker','nnmclub'].forEach(k => {
    const el = form.elements[k];
    if (el) d[k] = el.value.trim();
  });

  const durEl = form.elements['duration'];
  if (durEl) d.duration = durEl.value.trim();

  const posterEl = form.elements['poster'];
  if (posterEl) d.poster = baseName(posterEl.value);

  const qEl = form.elements['quality'];
  if (qEl) d.quality = qEl.value;

  ['country','genres','director','actors'].forEach(k => {
    const el = form.elements[k];
    if (el) d[k] = el.value.split(',').map(s => s.trim()).filter(Boolean);
  });

  const studiosEl = form.elements['studios'];
  if (studiosEl) d.studios = studiosEl.value.split(',').map(s => s.trim()).filter(Boolean);

  ['releaseType','ageRating','mpaa','kp','imdb','sampleUrl','posterExternalUrl',
   'upscaleProgram','sourceInfo','sourceUrl','whatDone','seedTimeFrom','seedTimeTo'].forEach(k => {
    const el = form.elements[k];
    if (el) d[k] = el.value.trim();
  });

  const nnmShotsEl = form.elements['nnmScreenshots'];
  if (nnmShotsEl) d.nnmScreenshots = nnmShotsEl.value.trim();

  const compareEl = form.elements['rutrackerCompareScreens'];
  if (compareEl) d.rutrackerCompareScreens = compareEl.value.trim();

  const mediaInfoEl = form.elements['mediaInfo'];
  if (mediaInfoEl) d.mediaInfo = mediaInfoEl.value;

  const sc = form.elements['screenshots'];
  if (sc) d.screenshots = sc.value.split('\n').map(s => baseName(s)).filter(Boolean);

  const rm = form.elements['remaster'];
  if (rm) d.remaster = rm.checked;

  d.video = d.video || {};

  const resWEl = form.elements['video.resolution.width'];
  const resHEl = form.elements['video.resolution.height'];
  const w = resWEl ? resWEl.value.trim() : '';
  const h = resHEl ? resHEl.value.trim() : '';
  d.video.resolution = (w && h) ? `${w}x${h}` : (w || h || '');

  const codecEl = form.elements['video.codec'];
  if (codecEl) d.video.codec = codecEl.value;
  const bdEl = form.elements['video.bitDepth'];
  if (bdEl) d.video.bitDepth = bdEl.value;
  const csEl = form.elements['video.colorSpace'];
  if (csEl) d.video.colorSpace = csEl.value;
  const fpsEl = form.elements['video.frameRate'];
  if (fpsEl) d.video.frameRate = fpsEl.value;
  const fpEl = form.elements['video.formatProfile'];
  if (fpEl) d.video.formatProfile = fpEl.value.trim();

  d.video.hdr = getHdrValues().join(', ');

  const brValEl = form.elements['video.bitrate.value'];
  const brUnitEl = form.elements['video.bitrate.unit'];
  const brVal = brValEl ? brValEl.value.trim() : '';
  const brUnit = brUnitEl ? brUnitEl.value : 'Mbps';
  d.video.bitrate = brVal ? `${brVal} ${brUnit}` : '';

  const rows = $$('#audio-list .audio-item');
  const wasArray = form._audioWasArray === true;
  d.audio = rows.map(row => {
    const t = {};
    row.querySelectorAll('[data-a]').forEach(inp => { t[inp.dataset.a] = inp.value.trim(); });
    if (t.bitrate) {
      const n = Number(String(t.bitrate).replace(',', '.'));
      t.bitrate = Number.isFinite(n) && n > 0 ? n : t.bitrate;
    }
    if (t.channels) {
      const c = parseInt(String(t.channels).replace(/[^\d]/g, ''), 10);
      if (Number.isFinite(c)) t.channels = Math.min(10, Math.max(1, c));
    }
    return t;
  }).filter(t => Object.values(t).some(v => v))
    .map(t => wasArray
      ? [t.codec || '', t.bitrate ?? '', t.channels ?? '', t.dubType || '', t.dubStudio || '', t.language || '']
      : t);

  const subRows = $$('#subs-list .audio-item');
  d.subtitlesList = subRows.map(row => {
    const s = {};
    row.querySelectorAll('[data-s]').forEach(inp => { s[inp.dataset.s] = inp.value.trim(); });
    return s;
  }).filter(s => Object.values(s).some(v => v));

  return d;
}

$('#film-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#form-error');
  if (errEl) errEl.hidden = true;
  try {
    const d = collectForm();

    if (d.duration && !/^\d{2}:\d{2}:\d{2}$/.test(d.duration)) {
      throw new Error('Продолжительность должна быть в формате ЧЧ:ММ:СС (например 01:30:40)');
    }
    if (d.seedTimeFrom && !/^\d{2}:\d{2}$/.test(d.seedTimeFrom)) {
      throw new Error('Время раздачи «с» должно быть в формате ЧЧ:ММ (например 09:00)');
    }
    if (d.seedTimeTo && !/^\d{2}:\d{2}$/.test(d.seedTimeTo)) {
      throw new Error('Время раздачи «до» должно быть в формате ЧЧ:ММ (например 20:30)');
    }

    const r = await api(`/api/films/${encodeURIComponent(currentFile)}`, {
      method: 'PUT',
      body: JSON.stringify(d),
    });
    currentFile = r.file;
    currentData = r.data;
    currentFolder = r.folder || currentFolder;
    await loadFilms();
    await openFilm(r.file);
    if (!r.build) {
      toast('Сохранено, но ответ без данных сборки');
    } else if (r.build.ok === false) {
      toast('Сохранено, но сборка library.js упала: ' + r.build.error);
    } else if (r.build.errors && r.build.errors.length) {
      toast('Сохранено, но сборка с ошибками: ' + r.build.errors.length);
    } else {
      toast('Сохранено ✓ library.js пересобран');
    }
  } catch (err) {
    if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
    else toast('Ошибка: ' + err.message);
  }
});

$('#film-form')?.elements['poster']?.addEventListener('input', (e) => {
  renderPosterPreview(baseName(e.target.value));
});
$('#film-form')?.elements['screenshots']?.addEventListener('input', (e) => {
  renderShotsPreview(e.target.value.split('\n').map(s => baseName(s)).filter(Boolean));
});
$('#film-form')?.elements['nnmScreenshots']?.addEventListener('input', (e) => {
  renderNnmShotsPreviewInto(e.target.value, $('#nnm-shots-preview'));
});
$('#film-form')?.elements['rutrackerCompareScreens']?.addEventListener('input', (e) => {
  renderRutrackerComparePreviewInto(e.target.value, $('#rutracker-compare-preview'));
});

$('#film-form')?.elements['remaster']?.addEventListener('change', toggleRemasterBlock);

$$('[data-norm]').forEach(btn => {
  btn.addEventListener('click', () => {
    const form = $('#film-form');
    if (!form) return;
    const key = btn.dataset.norm;
    const el = form.elements[key];
    if (!el) return;

    const val = el.value;
    if (key === 'country' || key === 'genres' || key === 'studios') {
      el.value = normalizeCountryOrGenre(val);
    } else if (key === 'director' || key === 'actors') {
      el.value = normalizePeople(val);
    }
    toast('Нормализовано: ' + (NORM_LABELS[key] || key));
  });
});

$('#btn-new')?.addEventListener('click', async () => {
  try {
    const r = await api('/api/films', { method: 'POST', body: JSON.stringify({}) });
    await loadFilms();
    await openFilm(r.file);
    const titleEl = $('#film-form')?.elements['title'];
    if (titleEl) titleEl.focus();
    toast('Черновик создан. id появится после сохранения');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-duplicate')?.addEventListener('click', async () => {
  if (!currentFile) return;
  try {
    const r = await api(`/api/films/${encodeURIComponent(currentFile)}/duplicate`, { method: 'POST' });
    await loadFilms();
    await openFilm(r.file);
    toast('Дублировано ✓');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-delete')?.addEventListener('click', async () => {
  if (!currentFile) return;
  try {
    const r = await api(`/api/films/${encodeURIComponent(currentFile)}`, { method: 'DELETE' });
    currentFile = null; currentData = null; currentFolder = null;
    const form = $('#film-form');
    const empty = $('#editor-empty');
    if (form) form.hidden = true;
    if (empty) empty.hidden = false;
    await loadFilms();
    toast('Удалено' + (r.build ? ' ✓ library.js пересобран' : ''));
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-preview')?.addEventListener('click', () => {
  if (!currentFile) return toast('Сначала откройте фильм');
  window.open(`/preview/film/${encodeURIComponent(currentFile)}`, '_blank');
});

$('#btn-export-nnm')?.addEventListener('click', async () => {
  if (!currentData) return toast('Сначала откройте фильм');
  try {
    const r = await api('/api/export-nnm', {
      method: 'POST',
      body: JSON.stringify({ data: collectForm() }),
    });
    if (!r || !r.text) throw new Error('Пустой ответ');
    try {
      await navigator.clipboard.writeText(r.text);
      toast('Текст NNM скопирован в буфер ✓');
    } catch {
      const win = window.open('', '_blank');
      if (win) {
        win.document.write('<pre style="white-space:pre-wrap;font:13px/1.4 monospace;">'
          + r.text.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])) + '</pre>');
      }
      toast('Текст NNM открыт в новом окне');
    }
  } catch (e) { toast('Ошибка экспорта: ' + e.message); }
});

$('#btn-export-rutracker')?.addEventListener('click', async () => {
  if (!currentData) return toast('Сначала откройте фильм');
  try {
    const r = await api('/api/export-rutracker', {
      method: 'POST',
      body: JSON.stringify({ data: collectForm() }),
    });
    if (!r || !r.text) throw new Error('Пустой ответ');
    try {
      await navigator.clipboard.writeText(r.text);
      toast('Текст Rutracker скопирован в буфер ✓');
    } catch {
      const win = window.open('', '_blank');
      if (win) {
        win.document.write('<pre style="white-space:pre-wrap;font:13px/1.4 monospace;">'
          + r.text.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])) + '</pre>');
      }
      toast('Текст Rutracker открыт в новом окне');
    }
  } catch (e) { toast('Ошибка экспорта: ' + e.message); }
});

async function uploadFiles(files) {
  if (!currentFile) { toast('Сначала откройте фильм'); return null; }
  if (!files.length) { toast('Выберите файлы'); return null; }
  const fd = new FormData();
  [...files].forEach(f => fd.append('files', f));
  try {
    const res = await fetch(`/api/upload/${encodeURIComponent(currentFile)}`, { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error((data.error || 'Ошибка загрузки') + (data.code ? ` (${data.code})` : ''));
    if (data.folder) currentFolder = data.folder;
    return {
      uploaded: data.uploaded || [],
      sizes: data.sizes || [],
    };
  } catch (e) { toast('Ошибка: ' + e.message); return null; }
}

$('#btn-upload-poster')?.addEventListener('click', async () => {
  const input = $('#upload-poster-file');
  if (!input || !input.files.length) return toast('Выберите файл постера');
  const res = await uploadFiles(input.files);
  if (!res) return;
  const name = (res.uploaded || [])[0];
  if (!name) return toast('Файл не сохранён');
  const posterEl = $('#film-form')?.elements['poster'];
  if (posterEl) posterEl.value = name;
  renderPosterPreview(name);
  input.value = '';
  toast('Постер загружен ✓');
});

$('#btn-upload')?.addEventListener('click', async () => {
  const input = $('#upload-files');
  if (!input || !input.files.length) return toast('Выберите файлы');
  const res = await uploadFiles(input.files);
  if (!res) return;

  const sc = $('#film-form')?.elements['screenshots'];
  if (sc) {
    const lines = sc.value.split('\n').map(s => s.trim()).filter(Boolean);
    (res.uploaded || []).forEach(p => lines.push(p));
    sc.value = lines.join('\n');
    renderShotsPreview(lines);
  }

  const first = (res.sizes || []).find(s => s.width && s.height);
  if (first) {
    const wEl = $('#film-form')?.elements['video.resolution.width'];
    const hEl = $('#film-form')?.elements['video.resolution.height'];
    if (wEl) wEl.value = first.width;
    if (hEl) hEl.value = first.height;
    toast(`Загружено: ${(res.uploaded || []).length} ✓ Разрешение: ${first.width}x${first.height}`);
  } else {
    toast(`Загружено: ${(res.uploaded || []).length} ✓`);
  }

  input.value = '';
});

// ══════════════════════════════════════════════════════════════════════════
// НОВОСТИ
// ══════════════════════════════════════════════════════════════════════════

function newsImgUrl(name) {
  if (!name) return '';
  if (String(name).startsWith('images/') || String(name).startsWith('icons/')) return `/site/${name}`;
  return `/site/images/news/${encodeURIComponent(baseName(name))}`;
}

async function loadNews() {
  const r = await api('/api/news');
  newsList = r.news || [];
  renderNewsList();
}

function renderNewsList() {
  const q = ($('#n-search')?.value || '').toLowerCase().trim();
  const list = newsList.filter(n => {
    const d = n.data || {};
    if (q && !(String(d.title || '') + ' ' + String(d.id || '') + ' ' + String(d.text || '')).toLowerCase().includes(q)) return false;
    return true;
  });
  list.sort((a, b) => String((b.data || {}).date || '').localeCompare(String((a.data || {}).date || '')));

  const el = $('#news-file-list');
  if (!el) return;
  if (!list.length) { el.innerHTML = '<div class="muted" style="padding:12px">Новостей нет</div>'; }
  else {
    el.innerHTML = list.map(n => {
      const d = n.data || {};
      const active = n.file === currentNewsFile ? ' active' : '';
      const draft = n.file.startsWith('_draft-') ? ' <span class="fi-badge" style="background:rgba(245,158,11,.2);color:#f59e0b">черновик</span>' : '';
      const err = n.error ? ' <span style="color:#ff9a9a">⚠</span>' : '';
      const thumb = d.image ? `<div class="news-thumb"><img src="${newsImgUrl(d.image)}" alt="" loading="lazy" onerror="this.style.opacity=.2"></div>` : '';
      return `<div class="film-item${active}" data-file="${esc(n.file)}">
        ${thumb}
        <div class="fi-text">
          <div class="fi-title">${esc(d.title || d.id || n.file)}${draft}${err}</div>
          <div class="fi-sub">${esc(d.date || '—')} · ${esc(n.file)}</div>
        </div>
      </div>`;
    }).join('');
  }
  const cnt = $('#news-count');
  if (cnt) cnt.textContent = String(list.length);
}

$('#n-search')?.addEventListener('input', renderNewsList);

$('#news-file-list')?.addEventListener('click', e => {
  const item = e.target.closest('.film-item');
  if (!item) return;
  openNews(item.dataset.file);
});

function renderNewsImagePreview(name) {
  const wrap = $('#news-image-preview');
  if (!wrap) return;
  if (!name) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="thumb-wrap">
      <img src="${newsImgUrl(name)}" alt="Картинка новости" onerror="this.style.opacity=.2">
      <button type="button" class="thumb-remove" title="Удалить картинку">✕</button>
    </div>`;
  wrap.querySelector('.thumb-remove')?.addEventListener('click', () => {
    const imgEl = $('#news-form')?.elements['image'];
    if (imgEl) imgEl.value = '';
    renderNewsImagePreview('');
  });
}

async function openNews(file) {
  try {
    const r = await api(`/api/news/${encodeURIComponent(file)}`);
    currentNewsFile = r.file;
    currentNewsData = r.data;
    fillNewsForm(currentNewsData);
    const empty = $('#news-editor-empty');
    const form = $('#news-form');
    if (empty) empty.hidden = true;
    if (form) form.hidden = false;
    const title = $('#news-form-title');
    if (title) title.textContent = `Новость: ${currentNewsData.title || currentNewsFile}`;
    const err = $('#news-form-error');
    if (err) err.hidden = true;
    renderNewsList();
  } catch (e) { toast('Ошибка: ' + e.message); }
}

function fillNewsForm(d) {
  const form = $('#news-form');
  if (!form || !d) return;

  ['id','date','title','text','image','link','linkText'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = d[k] ?? '';
  });

  const tagsEl = form.elements['tags'];
  if (tagsEl) tagsEl.value = Array.isArray(d.tags) ? d.tags.join(', ') : '';

  renderNewsImagePreview(d.image ? baseName(d.image) : '');
}

function collectNewsForm() {
  const form = $('#news-form');
  if (!form) return {};
  const d = JSON.parse(JSON.stringify(currentNewsData || {}));

  ['id','date','title','text','link','linkText'].forEach(k => {
    const el = form.elements[k];
    if (el) d[k] = el.value.trim();
  });

  const tagsEl = form.elements['tags'];
  if (tagsEl) d.tags = tagsEl.value.split(',').map(s => s.trim()).filter(Boolean);

  const imgEl = form.elements['image'];
  if (imgEl) d.image = baseName(imgEl.value);

  return d;
}

$('#news-form')?.elements['image']?.addEventListener('input', (e) => {
  renderNewsImagePreview(baseName(e.target.value));
});

$('#news-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#news-form-error');
  if (errEl) errEl.hidden = true;
  try {
    const d = collectNewsForm();
    const r = await api(`/api/news/${encodeURIComponent(currentNewsFile)}`, {
      method: 'PUT',
      body: JSON.stringify(d),
    });
    currentNewsFile = r.file;
    currentNewsData = r.data;
    await loadNews();
    await openNews(r.file);
    if (!r.build) {
      toast('Сохранено, но ответ без данных сборки');
    } else if (r.build.ok === false) {
      toast('Сохранено, но сборка news.js упала: ' + r.build.error);
    } else if (r.build.errors && r.build.errors.length) {
      toast('Сохранено, но сборка с ошибками: ' + r.build.errors.length);
    } else {
      toast('Новость сохранена ✓ news.js пересобран');
    }
  } catch (err) {
    if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
    else toast('Ошибка: ' + err.message);
  }
});

$('#btn-news-new')?.addEventListener('click', async () => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const r = await api('/api/news', {
      method: 'POST',
      body: JSON.stringify({ id: '', date: today, title: '', text: '' }),
    });
    await loadNews();
    await openNews(r.file);
    const titleEl = $('#news-form')?.elements['title'];
    if (titleEl) titleEl.focus();
    toast('Черновик новости создан. id появится после сохранения');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-news-duplicate')?.addEventListener('click', async () => {
  if (!currentNewsFile) return;
  try {
    const r = await api(`/api/news/${encodeURIComponent(currentNewsFile)}/duplicate`, { method: 'POST' });
    await loadNews();
    await openNews(r.file);
    toast('Дублировано ✓');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-news-delete')?.addEventListener('click', async () => {
  if (!currentNewsFile) return;
  try {
    const r = await api(`/api/news/${encodeURIComponent(currentNewsFile)}`, { method: 'DELETE' });
    currentNewsFile = null; currentNewsData = null;
    const form = $('#news-form');
    const empty = $('#news-editor-empty');
    if (form) form.hidden = true;
    if (empty) empty.hidden = false;
    await loadNews();
    toast('Удалено' + (r.build ? ' ✓ news.js пересобран' : ''));
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-upload-news-image')?.addEventListener('click', async () => {
  const input = $('#upload-news-image-file');
  if (!input || !input.files.length) return toast('Выберите файл картинки');
  const fd = new FormData();
  [...input.files].forEach(f => fd.append('files', f));
  try {
    const res = await fetch('/api/upload-news', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error((data.error || 'Ошибка загрузки') + (data.code ? ` (${data.code})` : ''));
    const name = (data.uploaded || [])[0];
    if (!name) throw new Error('Файл не сохранён');
    const imgEl = $('#news-form')?.elements['image'];
    if (imgEl) imgEl.value = name;
    renderNewsImagePreview(name);
    input.value = '';
    toast('Картинка загружена ✓');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

// ── Старт ─────────────────────────────────────────────────────────────────
maskDurationInput($('#film-form')?.elements['duration']);
maskTimeInput($('#film-form')?.elements['seedTimeFrom']);
maskTimeInput($('#film-form')?.elements['seedTimeTo']);
loadFilms();
showTab('films');
})();