'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const { paths, ensureDir, assertSiteRoot } = require('./lib/paths');
const store = require('./lib/store');
const build = require('./lib/build');

// Создаём служебные папки ДО инициализации multer
assertSiteRoot();
ensureDir(paths.BACKUPS_DIR);
ensureDir(paths.UPLOADS_DIR);
ensureDir(paths.IMAGES_DIR);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(paths.PUBLIC_DIR));
app.use('/site', express.static(paths.SITE_ROOT));

// ── Хелперы ────────────────────────────────────────────────────────────────
function safeFileName(name) {
  const base = path.basename(String(name || ''));
  return base.replace(/[^\w.\-]+/g, '_');
}

function filmPath(file) {
  const f = safeFileName(file);
  if (!f.endsWith('.json')) throw new Error('Ожидается имя файла .json');
  return path.join(paths.LIBRARY_DIR, f);
}

function readFilmOr404(res, file) {
  const p = filmPath(file);
  if (!fs.existsSync(p)) {
    res.status(404).json({ error: 'Фильм не найден' });
    return null;
  }
  try {
    return { p, data: store.readFilm(p) };
  } catch (e) {
    res.status(500).json({ error: 'Ошибка чтения JSON: ' + e.message });
    return null;
  }
}

function findImagesFolder(file, data) {
  const fileFolder = safeFileName(String(file).replace(/\.json$/, ''));
  const candidates = [];
  if (data && data.id) candidates.push(String(data.id));
  candidates.push(fileFolder);
  for (const c of candidates) {
    const found = build.findFolder(paths.IMAGES_DIR, build.folderVariants(c));
    if (found) return found;
  }
  return fileFolder;
}

function resolveMovieImages(file, movie) {
  const folder = findImagesFolder(file, movie);
  const errors = [];
  movie.poster = build.resolveImagePath(paths.IMAGES_DIR, folder, movie.poster || '', errors, file);
  movie.screenshots = (movie.screenshots || []).map(s =>
    build.resolveImagePath(paths.IMAGES_DIR, folder, s, errors, file)
  );
  return movie;
}

// Надёжный перенос файла (rename → copy+unlink)
function moveFile(src, dest) {
  try {
    fs.renameSync(src, dest);
    return;
  } catch (e) {
    if (e.code !== 'EXDEV' && e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
  }
  fs.copyFileSync(src, dest);
  try { fs.unlinkSync(src); } catch (e) { /* не критично */ }
}

// ── Meta ───────────────────────────────────────────────────────────────────
app.get('/api/meta', (req, res) => {
  res.json({
    siteRoot: paths.SITE_ROOT,
    libraryDir: paths.LIBRARY_DIR,
    imagesDir: paths.IMAGES_DIR,
    libraryJs: paths.LIBRARY_JS,
    newsJs: paths.NEWS_JS,
    filmsCount: store.listFilmFiles().length,
    hasLibraryJs: fs.existsSync(paths.LIBRARY_JS),
    hasNewsJs: fs.existsSync(paths.NEWS_JS),
  });
});

// ── Фильмы ─────────────────────────────────────────────────────────────────
app.get('/api/films', (req, res) => {
  const files = store.listFilmFiles();
  const out = files.map(p => {
    const file = path.basename(p);
    try {
      const data = store.readFilm(p);
      return { file, data, error: null, folder: findImagesFolder(file, data) };
    } catch (e) {
      return { file, data: null, error: e.message, folder: file.replace(/\.json$/, '') };
    }
  });
  res.json({ films: out });
});

app.get('/api/films/:file', (req, res) => {
  const r = readFilmOr404(res, req.params.file);
  if (!r) return;
  const file = path.basename(r.p);
  res.json({ file, data: r.data, folder: findImagesFolder(file, r.data) });
});

app.post('/api/films', (req, res) => {
  try {
    const data = req.body || {};
    const rawId = String(data.id || '').trim();
    if (!rawId) return res.status(400).json({ error: 'Не указан id' });
    const file = safeFileName(rawId);
    if (!file) return res.status(400).json({ error: 'Некорректный id' });
    const p = filmPath(file.endsWith('.json') ? file : file + '.json');
    if (fs.existsSync(p)) return res.status(409).json({ error: 'Фильм с таким id уже существует' });
    data.id = file.replace(/\.json$/, '');
    store.writeFilm(p, data);
    res.status(201).json({ file: path.basename(p), data, folder: findImagesFolder(path.basename(p), data) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/films/:file', (req, res) => {
  try {
    const r = readFilmOr404(res, req.params.file);
    if (!r) return;
    const oldFile = path.basename(r.p);
    const data = req.body || {};

    const newId = String(data.id || oldFile.replace(/\.json$/, '')).trim();
    const newFile = safeFileName(newId) + '.json';

    store.writeFilm(r.p, data);

    if (newFile !== oldFile) {
      const newPath = filmPath(newFile);
      if (fs.existsSync(newPath)) {
        return res.status(409).json({ error: `Файл ${newFile} уже существует` });
      }
      moveFile(r.p, newPath);
      data.id = newFile.replace(/\.json$/, '');
      store.writeFilm(newPath, data);
    }

    res.json({ file: newFile, data, folder: findImagesFolder(newFile, data) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/films/:file', (req, res) => {
  try {
    const p = filmPath(req.params.file);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'Фильм не найден' });
    store.deleteFilmFile(p);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/films/:file/duplicate', (req, res) => {
  try {
    const r = readFilmOr404(res, req.params.file);
    if (!r) return;
    const base = path.basename(r.p, '.json');
    let n = 1;
    let newId = `${base}-copy`;
    while (fs.existsSync(filmPath(newId + '.json'))) {
      n++;
      newId = `${base}-copy-${n}`;
    }
    const copy = JSON.parse(JSON.stringify(r.data));
    copy.id = newId;
    store.writeFilm(filmPath(newId + '.json'), copy);
    res.status(201).json({ file: newId + '.json', data: copy, folder: findImagesFolder(newId + '.json', copy) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Сборка library.js ──────────────────────────────────────────────────────
app.post('/api/build', (req, res) => {
  try {
    const result = build.buildLibrary();
    res.json({
      stats: result.stats,
      errors: result.errors.map(([p, msg]) => ({
        file: path.basename(p),
        message: msg,
      })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Новости ────────────────────────────────────────────────────────────────
app.get('/api/news', (req, res) => {
  try {
    res.json({ news: store.readNews() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/news', (req, res) => {
  try {
    const arr = Array.isArray(req.body) ? req.body : req.body?.news;
    if (!Array.isArray(arr)) return res.status(400).json({ error: 'Ожидается массив новостей' });
    store.writeNews(arr);
    res.json({ news: arr });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Загрузка картинок ──────────────────────────────────────────────────────
const upload = multer({
  dest: paths.UPLOADS_DIR,
  limits: { fileSize: 50 * 1024 * 1024, files: 20 },
});

app.post('/api/upload/:file', (req, res) => {
  upload.array('files', 20)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: 'Ошибка multer: ' + err.message, code: err.code || 'MULTER' });
    }
    try {
      const p = filmPath(req.params.file);
      let data = null;
      try { data = fs.existsSync(p) ? store.readFilm(p) : null; } catch (e) { data = null; }

      const folder = findImagesFolder(req.params.file, data);
      const targetDir = path.join(paths.IMAGES_DIR, folder);
      ensureDir(targetDir);

      const saved = (req.files || []).map(f => {
        const name = safeFileName(f.originalname);
        const dest = path.join(targetDir, name);
        moveFile(f.path, dest);
        return name;
      });

      res.json({ uploaded: saved, folder });
    } catch (e) {
      res.status(500).json({ error: 'Не удалось сохранить файлы: ' + e.message, code: e.code || 'SAVE' });
    }
  });
});

// ── Предпросмотр ───────────────────────────────────────────────────────────
function previewShell(title, bodyHtml, extraHead = '') {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<link rel="stylesheet" href="/site/css/style.css">
<link rel="stylesheet" href="/site/css/remasters.css">
${extraHead}
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function previewFilmBody(movie, backLabel = 'Назад') {
  const descHtml = (movie.description || '')
    .split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => `<p class="desc movie-desc">${escHtml(l)}</p>`).join('');

  const trackers = (movie.rutracker || movie.nnmclub)
    ? `<div class="movie-trackers">
        ${movie.rutracker ? `<a class="btn btn-tracker" href="${escHtml(movie.rutracker)}" target="_blank" rel="noopener">rutracker</a>` : ''}
        ${movie.nnmclub ? `<a class="btn btn-tracker" href="${escHtml(movie.nnmclub)}" target="_blank" rel="noopener">nnmclub</a>` : ''}
      </div>`
    : '';

  const v = movie.video || {};
  const audioList = Array.isArray(movie.audio) ? movie.audio : [];
  const audioHtml = audioList.length ? audioList.map((t, i) => {
    const a = Array.isArray(t)
      ? { codec: t[0], bitrate: t[1], channels: t[2], dubType: t[3], dubStudio: t[4], language: t[5] }
      : (t || {});
    return `<div class="audio-track">
      <p class="audio-track-title"><strong>Аудио ${i + 1}:</strong></p>
      <p><strong>Кодек:</strong> ${escHtml(a.codec || '—')}</p>
      <p><strong>Битрейт:</strong> ${escHtml(a.bitrate || '—')}</p>
      <p><strong>Каналов:</strong> ${escHtml(a.channels || '—')}</p>
      <p><strong>Тип дубляжа:</strong> ${escHtml(a.dubType || '—')}</p>
      <p><strong>Язык:</strong> ${escHtml(a.language || '—')}</p>
      ${a.dubStudio ? `<p><strong>Студия:</strong> ${escHtml(a.dubStudio)}</p>` : ''}
    </div>`;
  }).join('') : '<p>Данные не указаны</p>';

  const shots = (movie.screenshots || []).length
    ? `<h2 class="movie-shots-title">Кадры из фильма</h2>
       <div class="movie-shots">
         ${movie.screenshots.map((s, i) => `<a class="movie-shot" href="/site/${escHtml(s)}" target="_blank" rel="noopener"><img src="/site/${escHtml(s)}" alt="Кадр ${i+1}" loading="lazy"></a>`).join('')}
       </div>`
    : '';

  return `<div class="page">
    <a class="movie-back" href="#" onclick="window.close();return false;">
      <svg viewBox="0 0 24 24"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
      <span>${escHtml(backLabel)}</span>
    </a>
    <div class="movie-hero">
      <div class="movie-poster"><img src="/site/${escHtml(movie.poster || '')}" alt="Постер"></div>
      <div>
        <h1 class="movie-title">${escHtml(movie.titleRu || movie.title || movie.id || '')}</h1>
        <div class="movie-title-ru">${escHtml(movie.title || '')}</div>
        <div class="movie-meta">
          <span class="remaster-tag year">${escHtml(movie.year || '')}</span>
          ${(movie.country || []).map(c => `<span class="remaster-tag">${escHtml(c)}</span>`).join('')}
          ${(movie.genres || []).map(g => `<span class="remaster-tag">${escHtml(g)}</span>`).join('')}
        </div>
        ${descHtml}
        ${trackers}
      </div>
    </div>
    <details class="movie-details" open>
      <summary>Технические данные</summary>
      <div class="movie-details-content">
        <div class="video-block">
          <p class="video-block-title"><strong>Видео</strong></p>
          <p><strong>Разрешение:</strong> ${escHtml(v.resolution || '—')}</p>
          <p><strong>Цветовой диапазон:</strong> ${escHtml(v.hdr || '—')}</p>
          <p><strong>Кодек:</strong> ${escHtml(v.codec || '—')}</p>
          <p><strong>Битрейт:</strong> ${escHtml(v.bitrate || '—')}</p>
        </div>
        <div>
          <h3>Аудио</h3>
          ${audioHtml}
        </div>
      </div>
    </details>
    <p class="movie-director"><span>Режиссёр:</span> ${(movie.director || []).map(escHtml).join(', ') || 'Данные не указаны'}</p>
    <p class="movie-actors"><span>В ролях:</span> ${(movie.actors || []).map(escHtml).join(', ') || 'Данные не указаны'}</p>
    ${shots}
  </div>`;
}

app.get('/preview/film/:file', (req, res) => {
  try {
    const p = filmPath(req.params.file);
    if (!fs.existsSync(p)) return res.status(404).send('Фильм не найден');
    const movie = store.readFilm(p);
    resolveMovieImages(path.basename(p), movie);
    res.send(previewShell(`${escHtml(movie.titleRu || movie.id)} — предпросмотр`, previewFilmBody(movie)));
  } catch (e) {
    res.status(500).send('Ошибка предпросмотра: ' + e.message);
  }
});

app.get('/preview/card/:file', (req, res) => {
  try {
    const p = filmPath(req.params.file);
    if (!fs.existsSync(p)) return res.status(404).send('Фильм не найден');
    const movie = store.readFilm(p);
    resolveMovieImages(path.basename(p), movie);
    const cardHtml = `<div class="remaster-list" style="max-width:820px;margin:40px auto;padding:0 20px">
      <article class="remaster-card">
        <a class="remaster-poster"><img src="/site/${escHtml(movie.poster || '')}" alt="Постер"></a>
        <div class="remaster-info">
          <h3 class="remaster-title">${escHtml(movie.titleRu || '')}</h3>
          <div class="remaster-title-ru">${escHtml(movie.title || '')}</div>
          ${movie.quality ? `<div class="remaster-quality">Качество: ${escHtml(movie.quality)}</div>` : ''}
          <div class="remaster-meta">
            <span class="remaster-tag year">${escHtml(movie.year || '')}</span>
            ${(movie.genres || []).map(g => `<span class="remaster-tag">${escHtml(g)}</span>`).join('')}
          </div>
          <p class="desc remaster-desc">${escHtml(movie.description || '')}</p>
          <div class="remaster-actions">
            <span class="btn btn-more">Подробнее</span>
          </div>
        </div>
      </article>
    </div>`;
    res.send(previewShell(`${escHtml(movie.titleRu || movie.id)} — карточка`, cardHtml));
  } catch (e) {
    res.status(500).send('Ошибка предпросмотра: ' + e.message);
  }
});

app.listen(PORT, () => {
  console.log(`\n  remaster-admin запущен`);
  console.log(`  Сайт:  ${paths.SITE_ROOT}`);
  console.log(`  Адрес: http://localhost:${PORT}\n`);
});