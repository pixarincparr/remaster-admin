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
let news = [];
let newsLoaded = false;

const toastEl = $('#toast');
function toast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), 2200);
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

// ── Тема ──────────────────────────────────────────────────────────────────
function applyTheme(t) { document.body.classList.toggle('light', t === 'light'); }
const savedTheme = localStorage.getItem('adminTheme') || 'dark';
applyTheme(savedTheme);
$('#btn-theme')?.addEventListener('click', () => {
  const next = document.body.classList.contains('light') ? 'dark' : 'light';
  localStorage.setItem('adminTheme', next);
  applyTheme(next);
});

// ── Мета ──────────────────────────────────────────────────────────────────
async function loadMeta() {
  try {
    const m = await api('/api/meta');
    const el = $('#site-path');
    if (el) el.textContent = m.siteRoot;
  } catch (e) { /* не критично */ }
}

// ── Вкладки ───────────────────────────────────────────────────────────────
function showTab(tab) {
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  const filmsPane = $('#pane-films');
  const newsPane  = $('#pane-news');
  if (tab === 'news') {
    if (filmsPane) filmsPane.style.display = 'none';
    if (newsPane) newsPane.style.display  = 'block';
    if (!newsLoaded) { loadNews(); newsLoaded = true; }
  } else {
    if (newsPane) newsPane.style.display  = 'none';
    if (filmsPane) filmsPane.style.display = 'block';
  }
}

$$('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ── Список фильмов ────────────────────────────────────────────────────────
async function loadFilms() {
  const r = await api('/api/films');
  films = r.films || [];
  renderFilmList();
}

function renderFilmList() {
  const q = ($('#f-search')?.value || '').toLowerCase().trim();
  const rem = $('#f-remaster')?.value || '';
  const sort = $('#f-sort')?.value || 'id';

  let list = films.filter(f => {
    const d = f.data || {};
    if (q && !(String(d.id || '') + ' ' + String(d.titleRu || '') + ' ' + String(d.title || '')).toLowerCase().includes(q)) return false;
    if (rem === 'true' && !d.remaster) return false;
    if (rem === 'false' && d.remaster) return false;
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
      const err = f.error ? ' <span style="color:#ff9a9a">⚠</span>' : '';
      return `<div class="film-item${active}" data-file="${esc(f.file)}">
        <div class="fi-title">${esc(d.titleRu || d.id || f.file)}${badge}${err}</div>
        <div class="fi-sub">${esc(f.file)} · ${esc(d.year || '—')}${d.quality ? ' · ' + esc(d.quality) : ''}</div>
      </div>`;
    }).join('');
  }
  const cnt = $('#film-count');
  if (cnt) cnt.textContent = `Всего: ${films.length}`;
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

// ── Открытие фильма ───────────────────────────────────────────────────────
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
  } catch (e) {
    toast('Ошибка: ' + e.message);
  }
}

function imgUrl(name) {
  if (!name) return '';
  const clean = baseName(name);
  return `/site/images/screenshots/${encodeURIComponent(currentFolder || '')}/${encodeURIComponent(clean)}`;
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

// Безопасная проверка, что это <select> с options
function isSelect(el) {
  return !!el && el.tagName === 'SELECT' && el.options;
}
function hasOption(sel, value) {
  if (!isSelect(sel)) return false;
  const opts = Array.from(sel.options || []);
  return opts.some(o => o.value === value);
}

// Установить значение в select; если такого нет — добавить опцию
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

// Цветовой диапазон: массив строк ⇄ чекбоксы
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

  $$('#video-hdr-checks input[type="checkbox"]').forEach(c => {
    c.checked = arr.includes(c.value);
  });
  syncHdrHidden();
}
function syncHdrHidden() {
  const val = getHdrValues().join(', ');
  const hidden = $('#video-hdr-value');
  if (hidden) hidden.value = val;
}
$('#video-hdr-checks')?.addEventListener('change', syncHdrHidden);

function fillForm(d) {
  const form = $('#film-form');
  if (!form || !d) return;

  ['id','title','titleRu','year','description','rutracker','nnmclub'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = d[k] ?? '';
  });

  const posterEl = form.elements['poster'];
  if (posterEl) posterEl.value = d.poster ? baseName(d.poster) : '';
  renderPosterPreview(posterEl ? posterEl.value : '');

  setSelectValue(form.elements['quality'], d.quality ?? '');

  ['country','genres','director','actors'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = Array.isArray(d[k]) ? d[k].join(', ') : '';
  });

  const sc = form.elements['screenshots'];
  if (sc) {
    sc.value = Array.isArray(d.screenshots) ? d.screenshots.map(baseName).join('\n') : '';
    renderShotsPreview(sc.value.split('\n').map(s => s.trim()).filter(Boolean));
  }

  const rm = form.elements['remaster'];
  if (rm) rm.checked = Boolean(d.remaster);

  const v = d.video || {};

  // video.resolution — input
  const resEl = form.elements['video.resolution'];
  if (resEl) resEl.value = v.resolution ?? '';

  // video.codec, video.colorSpace — select
  setSelectValue(form.elements['video.codec'], v.codec ?? '');
  setSelectValue(form.elements['video.colorSpace'], v.colorSpace ?? '');

  // цветовой диапазон (мультивыбор)
  setHdrValues(v.hdr ?? '');

  // видео-битрейт
  const br = parseBitrate(v.bitrate, 'Mbps');
  const brValEl = form.elements['video.bitrate.value'];
  const brUnitEl = form.elements['video.bitrate.unit'];
  if (brValEl) brValEl.value = br.value;
  setSelectValue(brUnitEl, br.unit);

  form._audioWasArray = Array.isArray(d.audio?.[0]);
  renderAudio(d.audio || []);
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
const LANGUAGES = ['Russian','English','French','German','Spanish','Italian','Japanese','Chinese','Ukrainian','Polish','Korean'];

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
        <select class="input" data-a="codec">${optionsHtml(AUDIO_CODECS, t.codec)}</select>
      </label>
      <label class="field"><span>Битрейт</span>
        <div class="input-group">
          <input class="input" data-a="bitrate" type="number" min="0" step="1" value="${esc(bitrateNum)}" placeholder="448">
          <span class="input-unit input-unit-fixed">kbps</span>
        </div>
      </label>
      <label class="field"><span>Каналов (1–10)</span>
        <input class="input" data-a="channels" type="number" min="1" max="10" step="1" value="${esc(channelsVal)}">
      </label>
      <label class="field"><span>Тип дубляжа</span>
        <select class="input" data-a="dubType">${optionsHtml(DUB_TYPES, t.dubType)}</select>
      </label>
      <label class="field"><span>Студия</span>
        <input class="input" data-a="dubStudio" value="${esc(t.dubStudio ?? '')}">
      </label>
      <label class="field"><span>Язык</span>
        <select class="input" data-a="language">${optionsHtml(LANGUAGES, t.language)}</select>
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

function collectForm() {
  const form = $('#film-form');
  if (!form) return {};
  const d = JSON.parse(JSON.stringify(currentData || {}));

  ['id','title','titleRu','year','description','rutracker','nnmclub'].forEach(k => {
    const el = form.elements[k];
    if (el) d[k] = el.value.trim();
  });

  const posterEl = form.elements['poster'];
  if (posterEl) d.poster = baseName(posterEl.value);

  const qEl = form.elements['quality'];
  if (qEl) d.quality = qEl.value;

  ['country','genres','director','actors'].forEach(k => {
    const el = form.elements[k];
    if (el) d[k] = el.value.split(',').map(s => s.trim()).filter(Boolean);
  });

  const sc = form.elements['screenshots'];
  if (sc) d.screenshots = sc.value.split('\n').map(s => baseName(s)).filter(Boolean);

  const rm = form.elements['remaster'];
  if (rm) d.remaster = rm.checked;

  d.video = d.video || {};
  const resEl = form.elements['video.resolution'];
  if (resEl) d.video.resolution = resEl.value.trim();
  const codecEl = form.elements['video.codec'];
  if (codecEl) d.video.codec = codecEl.value;
  const csEl = form.elements['video.colorSpace'];
  if (csEl) d.video.colorSpace = csEl.value;

  d.video.hdr = getHdrValues().join(', ');

  const brValEl = form.elements['video.bitrate.value'];
  const brUnitEl = form.elements['video.bitrate.unit'];
  const brVal = brValEl ? brValEl.value.trim() : '';
  const brUnit = brUnitEl ? brUnitEl.value : 'Mbps';
  d.video.bitrate = brVal ? `${brVal} ${brUnit}` : '';

  // audio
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

  return d;
}

$('#film-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#form-error');
  if (errEl) errEl.hidden = true;
  try {
    const d = collectForm();
    if (!d.id) throw new Error('Не указан id');
    const r = await api(`/api/films/${encodeURIComponent(currentFile)}`, {
      method: 'PUT',
      body: JSON.stringify(d),
    });
    currentFile = r.file;
    currentData = r.data;
    currentFolder = r.folder || currentFolder;
    await loadFilms();
    await openFilm(r.file);
    toast('Сохранено ✓');
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } else {
      toast('Ошибка: ' + err.message);
    }
  }
});

$('#film-form')?.elements['poster']?.addEventListener('input', (e) => {
  renderPosterPreview(baseName(e.target.value));
});
$('#film-form')?.elements['screenshots']?.addEventListener('input', (e) => {
  renderShotsPreview(e.target.value.split('\n').map(s => baseName(s)).filter(Boolean));
});

$('#btn-new')?.addEventListener('click', async () => {
  const id = prompt('id нового фильма (латиницей, без пробелов):');
  if (!id) return;
  try {
    await api('/api/films', { method: 'POST', body: JSON.stringify({ id: id.trim() }) });
    await loadFilms();
    await openFilm(id.trim() + '.json');
    toast('Создан ✓');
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
  if (!confirm(`Удалить ${currentFile}?`)) return;
  try {
    await api(`/api/films/${encodeURIComponent(currentFile)}`, { method: 'DELETE' });
    currentFile = null; currentData = null; currentFolder = null;
    const form = $('#film-form');
    const empty = $('#editor-empty');
    if (form) form.hidden = true;
    if (empty) empty.hidden = false;
    await loadFilms();
    toast('Удалено');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-preview')?.addEventListener('click', () => {
  if (!currentFile) return toast('Сначала откройте фильм');
  window.open(`/preview/film/${encodeURIComponent(currentFile)}`, '_blank');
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
    return data.uploaded || [];
  } catch (e) {
    toast('Ошибка: ' + e.message);
    return null;
  }
}

$('#btn-upload-poster')?.addEventListener('click', async () => {
  const input = $('#upload-poster-file');
  if (!input || !input.files.length) return toast('Выберите файл постера');
  const uploaded = await uploadFiles(input.files);
  if (!uploaded) return;
  const name = uploaded[0];
  const posterEl = $('#film-form')?.elements['poster'];
  if (posterEl) posterEl.value = name;
  renderPosterPreview(name);
  input.value = '';
  toast('Постер загружен ✓');
});

$('#btn-upload')?.addEventListener('click', async () => {
  const input = $('#upload-files');
  if (!input || !input.files.length) return toast('Выберите файлы');
  const uploaded = await uploadFiles(input.files);
  if (!uploaded) return;
  const sc = $('#film-form')?.elements['screenshots'];
  if (!sc) return;
  const lines = sc.value.split('\n').map(s => s.trim()).filter(Boolean);
  uploaded.forEach(p => lines.push(p));
  sc.value = lines.join('\n');
  renderShotsPreview(lines);
  input.value = '';
  toast(`Загружено: ${uploaded.length} ✓`);
});

$('#btn-build')?.addEventListener('click', async () => {
  try {
    const r = await api('/api/build', { method: 'POST' });
    const msg = `Собрано: ${r.stats.total} (ремастеров: ${r.stats.remasters})` +
      (r.errors.length ? `, ошибок: ${r.errors.length}` : '');
    toast(msg);
    if (r.errors.length) {
      alert('Ошибки:\n' + r.errors.map(e => `${e.file}: ${e.message}`).join('\n'));
    }
  } catch (e) { toast('Ошибка: ' + e.message); }
});

// ── Новости ───────────────────────────────────────────────────────────────
async function loadNews() {
  const r = await api('/api/news');
  news = r.news || [];
  renderNews();
}
function renderNews() {
  const list = $('#news-list');
  if (!list) return;
  list.innerHTML = news.map((n, i) => `
    <div class="news-item" data-news-index="${i}">
      <label class="field"><span>id</span><input class="input" data-n="id" value="${esc(n.id ?? '')}"></label>
      <div class="grid-2">
        <label class="field"><span>date</span><input class="input" data-n="date" value="${esc(n.date ?? '')}"></label>
        <label class="field"><span>image</span><input class="input" data-n="image" value="${esc(n.image ?? '')}"></label>
      </div>
      <label class="field"><span>title</span><input class="input" data-n="title" value="${esc(n.title ?? '')}"></label>
      <label class="field"><span>text</span><textarea class="input" data-n="text" rows="3">${esc(n.text ?? '')}</textarea></label>
      <label class="field"><span>tags (через запятую)</span><input class="input" data-n="tags" value="${esc((n.tags || []).join(', '))}"></label>
      <div class="grid-2">
        <label class="field"><span>link</span><input class="input" data-n="link" value="${esc(n.link ?? '')}"></label>
        <label class="field"><span>linkText</span><input class="input" data-n="linkText" value="${esc(n.linkText ?? '')}"></label>
      </div>
      <button type="button" class="btn btn-danger btn-remove-news">Удалить</button>
    </div>
  `).join('');
  $$('.btn-remove-news').forEach(btn => btn.addEventListener('click', () => {
    const idx = +btn.closest('.news-item').dataset.newsIndex;
    news.splice(idx, 1);
    renderNews();
  }));
}

function collectNews() {
  return $$('#news-list .news-item').map(item => {
    const n = {};
    item.querySelectorAll('[data-n]').forEach(inp => {
      const k = inp.dataset.n;
      n[k] = k === 'tags' ? inp.value.split(',').map(s => s.trim()).filter(Boolean) : inp.value.trim();
    });
    return n;
  });
}

$('#btn-news-add')?.addEventListener('click', () => {
  news.push({ id: '', date: new Date().toISOString().slice(0, 10), title: '', text: '', tags: [], image: '', link: '', linkText: '' });
  renderNews();
});

$('#btn-news-save')?.addEventListener('click', async () => {
  try {
    const arr = collectNews();
    await api('/api/news', { method: 'PUT', body: JSON.stringify(arr) });
    news = arr;
    toast('Новости сохранены ✓');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

// ── Старт ─────────────────────────────────────────────────────────────────
loadMeta();
loadFilms();
showTab('films');
})();