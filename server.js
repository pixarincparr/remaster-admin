(function () {
'use strict';

const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const baseName = p => String(p || '').replace(/\\/g, '/').split('/').pop().trim();

let films = [];
let currentFile = null;
let currentData = null;
let news = [];
let newsLoaded = false;

const toastEl = $('#toast');
function toast(msg) {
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
$('#btn-theme').addEventListener('click', () => {
  const next = document.body.classList.contains('light') ? 'dark' : 'light';
  localStorage.setItem('adminTheme', next);
  applyTheme(next);
});

// ── Мета ──────────────────────────────────────────────────────────────────
async function loadMeta() {
  try {
    const m = await api('/api/meta');
    $('#site-path').textContent = m.siteRoot;
  } catch (e) { /* не критично */ }
}

// ── Вкладки ───────────────────────────────────────────────────────────────
function showTab(tab) {
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  if (tab === 'news') {
    $('#editor-empty').hidden = true;
    $('#film-form').hidden = true;
    $('#news-section').hidden = false;
    if (!newsLoaded) { loadNews(); newsLoaded = true; }
  } else {
    $('#news-section').hidden = true;
    if (currentData) { $('#film-form').hidden = false; $('#editor-empty').hidden = true; }
    else { $('#film-form').hidden = true; $('#editor-empty').hidden = false; }
  }
}

$$('.tab').forEach(t => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ── Список фильмов ────────────────────────────────────────────────────────
async function loadFilms() {
  const r = await api('/api/films');
  films = r.films;
  renderFilmList();
}

function renderFilmList() {
  const q = ($('#f-search').value || '').toLowerCase().trim();
  const rem = $('#f-remaster').value;
  const sort = $('#f-sort').value;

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
  $('#film-count').textContent = `Всего: ${films.length}`;
}

$('#film-list').addEventListener('click', e => {
  const item = e.target.closest('.film-item');
  if (!item) return;
  openFilm(item.dataset.file);
});

['#f-search', '#f-remaster', '#f-sort'].forEach(sel => {
  $(sel).addEventListener('input', renderFilmList);
  $(sel).addEventListener('change', renderFilmList);
});

// ── Открытие фильма ───────────────────────────────────────────────────────
async function openFilm(file) {
  try {
    const r = await api(`/api/films/${encodeURIComponent(file)}`);
    currentFile = r.file;
    currentData = r.data;
    fillForm(currentData);
    $('#editor-empty').hidden = true;
    $('#film-form').hidden = false;
    $('#news-section').hidden = true;
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === 'films'));
    $('#form-title').textContent = `Редактирование: ${currentData.titleRu || currentData.id || file}`;
    $('#form-error').hidden = true;
    renderFilmList();
  } catch (e) {
    toast('Ошибка: ' + e.message);
  }
}

function fillForm(d) {
  const form = $('#film-form');

  ['id','title','titleRu','year','description','rutracker','nnmclub'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = d[k] ?? '';
  });

  // постер — короткое имя
  const posterEl = form.elements['poster'];
  if (posterEl) posterEl.value = d.poster ? baseName(d.poster) : '';

  // quality — select
  const qEl = form.elements['quality'];
  if (qEl) {
    const val = d.quality ?? '';
    if (val && ![...qEl.options].some(o => o.value === val)) {
      const opt = document.createElement('option');
      opt.value = val; opt.textContent = val;
      qEl.appendChild(opt);
    }
    qEl.value = val;
  }

  ['country','genres','director','actors'].forEach(k => {
    const el = form.elements[k];
    if (el) el.value = Array.isArray(d[k]) ? d[k].join(', ') : '';
  });

  // скриншоты — короткие имена
  const sc = form.elements['screenshots'];
  if (sc) sc.value = Array.isArray(d.screenshots) ? d.screenshots.map(baseName).join('\n') : '';

  const rm = form.elements['remaster'];
  if (rm) rm.checked = Boolean(d.remaster);

  const v = d.video || {};
  ['resolution','codec','bitrate','colorSpace','hdr'].forEach(k => {
    const el = form.elements['video.' + k];
    if (el) el.value = v[k] ?? '';
  });

  form._audioWasArray = Array.isArray(d.audio?.[0]);
  renderAudio(d.audio || []);
}

function renderAudio(audio) {
  const list = $('#audio-list');
  list.innerHTML = '';
  audio.forEach((t, i) => list.appendChild(audioRow(t, i)));
}

function audioToObj(t) {
  if (Array.isArray(t)) {
    const [codec, bitrate, channels, dubType, dubStudio, language] = t;
    return { codec, bitrate, channels, dubType, dubStudio, language };
  }
  return t && typeof t === 'object' ? { ...t } : {};
}

function audioRow(track, i) {
  const t = audioToObj(track);
  const div = document.createElement('div');
  div.className = 'audio-item';
  div.dataset.audioIndex = i;
  div.innerHTML = `
    <div class="audio-head"><span>Дорожка ${i + 1}</span><button type="button" class="btn btn-danger btn-remove-audio">Удалить</button></div>
    <div class="grid-2">
      <label class="field"><span>Кодек</span><input class="input" data-a="codec" value="${esc(t.codec ?? '')}"></label>
      <label class="field"><span>Битрейт</span><input class="input" data-a="bitrate" value="${esc(t.bitrate ?? '')}"></label>
      <label class="field"><span>Каналы</span><input class="input" data-a="channels" value="${esc(t.channels ?? '')}"></label>
      <label class="field"><span>Тип дубляжа</span><input class="input" data-a="dubType" value="${esc(t.dubType ?? '')}"></label>
      <label class="field"><span>Студия</span><input class="input" data-a="dubStudio" value="${esc(t.dubStudio ?? '')}"></label>
      <label class="field"><span>Язык</span><input class="input" data-a="language" value="${esc(t.language ?? '')}"></label>
    </div>`;
  div.querySelector('.btn-remove-audio').addEventListener('click', () => div.remove());
  return div;
}

$('#btn-add-audio').addEventListener('click', () => {
  const list = $('#audio-list');
  list.appendChild(audioRow({}, list.children.length));
});

function collectForm() {
  const form = $('#film-form');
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
  ['resolution','codec','bitrate','colorSpace','hdr'].forEach(k => {
    const el = form.elements['video.' + k];
    if (el) d.video[k] = el.value.trim();
  });

  const rows = $$('#audio-list .audio-item');
  const wasArray = form._audioWasArray === true;
  d.audio = rows.map(row => {
    const t = {};
    row.querySelectorAll('[data-a]').forEach(inp => { t[inp.dataset.a] = inp.value.trim(); });
    return t;
  }).filter(t => Object.values(t).some(v => v))
    .map(t => wasArray
      ? [t.codec || '', t.bitrate || '', t.channels || '', t.dubType || '', t.dubStudio || '', t.language || '']
      : t);

  return d;
}

$('#film-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#form-error');
  errEl.hidden = true;
  try {
    const d = collectForm();
    if (!d.id) throw new Error('Не указан id');
    const r = await api(`/api/films/${encodeURIComponent(currentFile)}`, {
      method: 'PUT',
      body: JSON.stringify(d),
    });
    currentFile = r.file;
    currentData = r.data;
    await loadFilms();
    await openFilm(r.file);
    toast('Сохранено ✓');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  }
});

$('#btn-new').addEventListener('click', async () => {
  const id = prompt('id нового фильма (латиницей, без пробелов):');
  if (!id) return;
  try {
    await api('/api/films', { method: 'POST', body: JSON.stringify({ id: id.trim() }) });
    await loadFilms();
    await openFilm(id.trim() + '.json');
    toast('Создан ✓');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-duplicate').addEventListener('click', async () => {
  if (!currentFile) return;
  try {
    const r = await api(`/api/films/${encodeURIComponent(currentFile)}/duplicate`, { method: 'POST' });
    await loadFilms();
    await openFilm(r.file);
    toast('Дублировано ✓');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-delete').addEventListener('click', async () => {
  if (!currentFile) return;
  if (!confirm(`Удалить ${currentFile}?`)) return;
  try {
    await api(`/api/films/${encodeURIComponent(currentFile)}`, { method: 'DELETE' });
    currentFile = null; currentData = null;
    $('#film-form').hidden = true;
    $('#editor-empty').hidden = false;
    await loadFilms();
    toast('Удалено');
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-preview')?.addEventListener('click', () => {
  if (!currentFile) return toast('Сначала откройте фильм');
  window.open(`/preview/film/${encodeURIComponent(currentFile)}`, '_blank');
});

$('#btn-upload').addEventListener('click', async () => {
  const input = $('#upload-files');
  if (!input.files.length) return toast('Выберите файлы');
  if (!currentFile) return toast('Сначала откройте фильм');
  const fd = new FormData();
  [...input.files].forEach(f => fd.append('files', f));
  try {
    const res = await fetch(`/api/upload/${encodeURIComponent(currentFile)}`, { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка загрузки');
    const sc = $('#film-form').elements['screenshots'];
    const lines = sc.value.split('\n').map(s => s.trim()).filter(Boolean);
    data.uploaded.forEach(p => lines.push(p));
    sc.value = lines.join('\n');
    input.value = '';
    toast(`Загружено: ${data.uploaded.length} ✓`);
  } catch (e) { toast('Ошибка: ' + e.message); }
});

$('#btn-build').addEventListener('click', async () => {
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
  news = r.news;
  renderNews();
}
function renderNews() {
  const list = $('#news-list');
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

$('#btn-news-add').addEventListener('click', () => {
  news.push({ id: '', date: new Date().toISOString().slice(0, 10), title: '', text: '', tags: [], image: '', link: '', linkText: '' });
  renderNews();
});

$('#btn-news-save').addEventListener('click', async () => {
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