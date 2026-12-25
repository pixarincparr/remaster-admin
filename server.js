'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const { paths, ensureDir, assertSiteRoot } = require('./lib/paths');
const store = require('./lib/store');
const build = require('./lib/build');

assertSiteRoot();
ensureDir(paths.BACKUPS_DIR);
ensureDir(paths.UPLOADS_DIR);
ensureDir(paths.IMAGES_DIR);
ensureDir(paths.NEWS_DIR);
ensureDir(paths.NEWS_IMAGES_DIR);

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

function newsPath(file) {
  const f = safeFileName(file);
  if (!f.endsWith('.json')) throw new Error('Ожидается имя файла .json');
  return path.join(paths.NEWS_DIR, f);
}

function readFilmOr404(res, file) {
  const p = filmPath(file);
  if (!fs.existsSync(p)) { res.status(404).json({ error: 'Фильм не найден' }); return null; }
  try { return { p, data: store.readFilm(p) }; }
  catch (e) { res.status(500).json({ error: 'Ошибка чтения JSON: ' + e.message }); return null; }
}

function readNewsOr404(res, file) {
  const p = newsPath(file);
  if (!fs.existsSync(p)) { res.status(404).json({ error: 'Новость не найдена' }); return null; }
  try { return { p, data: store.readNewsFile(p) }; }
  catch (e) { res.status(500).json({ error: 'Ошибка чтения JSON: ' + e.message }); return null; }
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

function moveFile(src, dest) {
  try { fs.renameSync(src, dest); return; }
  catch (e) {
    if (e.code !== 'EXDEV' && e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
  }
  fs.copyFileSync(src, dest);
  try { fs.unlinkSync(src); } catch (e) { /* не критично */ }
}

// Читает ширину/высоту PNG, JPEG, WEBP, GIF без внешних зависимостей
function readImageSize(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const b = buf.subarray(0, bytesRead);

    // PNG
    if (b.length >= 24 &&
        b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    }

    // GIF
    if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
      return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    }

    // JPEG
    if (b.length >= 4 && b[0] === 0xFF && b[1] === 0xD8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xFF) { i++; continue; }
        const marker = b[i + 1];
        if (marker === 0xD8 || marker === 0xD9 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
        const len = b.readUInt16BE(i + 2);
        if (marker >= 0xC0 && marker <= 0xC2) {
          return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }

    // WEBP
    if (b.length >= 30 &&
        b.toString('ascii', 0, 4) === 'RIFF' &&
        b.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8 ' && b.length >= 30) {
        const w = b.readUInt16LE(26) & 0x3FFF;
        const h = b.readUInt16LE(28) & 0x3FFF;
        return { width: w, height: h };
      }
      if (chunk === 'VP8L' && b.length >= 25) {
        const bits = b.readUInt32LE(21);
        const w = (bits & 0x3FFF) + 1;
        const h = ((bits >> 14) & 0x3FFF) + 1;
        return { width: w, height: h };
      }
      if (chunk === 'VP8X' && b.length >= 30) {
        const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
        const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
        return { width: w, height: h };
      }
    }
  } catch (e) { /* не удалось */ }
  return null;
}

function tryBuildLibrary() {
  try {
    const r = build.buildLibrary();
    return {
      ok: true,
      stats: r.stats,
      errors: r.errors.map(([p, msg]) => ({ file: path.basename(p), message: msg })),
    };
  } catch (e) {
    console.error('[buildLibrary] ERROR:', e);
    return { ok: false, error: e.message, errors: [], stats: null };
  }
}

function tryBuildNews() {
  try {
    const r = build.buildNews();
    return {
      ok: true,
      stats: r.stats,
      errors: r.errors.map(([p, msg]) => ({ file: path.basename(p), message: msg })),
    };
  } catch (e) {
    console.error('[buildNews] ERROR:', e);
    return { ok: false, error: e.message, errors: [], stats: null };
  }
}

// ── Meta ───────────────────────────────────────────────────────────────────
app.get('/api/meta', (req, res) => {
  res.json({
    siteRoot: paths.SITE_ROOT,
    libraryDir: paths.LIBRARY_DIR,
    newsDir: paths.NEWS_DIR,
    imagesDir: paths.IMAGES_DIR,
    newsImagesDir: paths.NEWS_IMAGES_DIR,
    filmsCount: store.listFilmFiles().filter(p => !build.isDraftFile(p)).length,
    newsCount: store.listNewsFiles().filter(p => !build.isDraftFile(p)).length,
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
    const draftId = '_draft-' + Date.now();
    const p = filmPath(draftId + '.json');
    data.id = '';
    store.writeFilm(p, data);
    const buildResult = tryBuildLibrary();
    res.status(201).json({ file: path.basename(p), data, folder: draftId, build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/films/:file', (req, res) => {
  try {
    const r = readFilmOr404(res, req.params.file);
    if (!r) return;
    const oldFile = path.basename(r.p);
    const data = req.body || {};

    let newId = String(data.id || '').trim();
    const isDraft = oldFile.startsWith('_draft-');

    if (!newId && (isDraft || !oldFile.replace(/\.json$/, '').trim())) {
      newId = build.filmIdFromTitle(data.title || '');
      if (!newId) newId = build.filmIdFromTitle(data.titleRu || '');
      if (!newId) newId = build.slugify(data.titleRu || '');
    }
    if (!newId) newId = oldFile.replace(/\.json$/, '');
    newId = safeFileName(newId);
    if (!newId) return res.status(400).json({ error: 'Не удалось сформировать id' });

    let finalId = newId;
    const existsOther = (candidate) => {
      const candFile = candidate + '.json';
      return candFile !== oldFile && fs.existsSync(filmPath(candFile));
    };
    if (existsOther(finalId)) finalId = build.uniqueId(finalId, existsOther);

    const newFile = finalId + '.json';
    data.id = finalId;

    if (newFile === oldFile) {
      store.writeFilm(r.p, data);
      const buildResult = tryBuildLibrary();
      return res.json({ file: oldFile, data, folder: findImagesFolder(oldFile, data), build: buildResult });
    }

    const newPath = filmPath(newFile);
    store.writeFilm(newPath, data);
    if (fs.existsSync(r.p)) store.deleteFile(r.p);

    if (isDraft) {
      const draftFolder = path.join(paths.IMAGES_DIR, oldFile.replace(/\.json$/, ''));
      const finalFolder = path.join(paths.IMAGES_DIR, finalId);
      if (fs.existsSync(draftFolder) && !fs.existsSync(finalFolder)) {
        try { fs.renameSync(draftFolder, finalFolder); } catch (e) { /* не критично */ }
      }
    }

    const buildResult = tryBuildLibrary();
    res.json({ file: newFile, data, folder: findImagesFolder(newFile, data), build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/films/:file', (req, res) => {
  try {
    const p = filmPath(req.params.file);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'Фильм не найден' });
    store.deleteFilmFile(p);
    const buildResult = tryBuildLibrary();
    res.json({ ok: true, build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/films/:file/duplicate', (req, res) => {
  try {
    const r = readFilmOr404(res, req.params.file);
    if (!r) return;
    const base = path.basename(r.p, '.json');
    const newId = build.uniqueId(base + '-copy', c => fs.existsSync(filmPath(c + '.json')));
    const copy = JSON.parse(JSON.stringify(r.data));
    copy.id = newId;
    store.writeFilm(filmPath(newId + '.json'), copy);
    const buildResult = tryBuildLibrary();
    res.status(201).json({ file: newId + '.json', data: copy, folder: findImagesFolder(newId + '.json', copy), build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Новости ────────────────────────────────────────────────────────────────
app.get('/api/news', (req, res) => {
  const files = store.listNewsFiles();
  const out = files.map(p => {
    const file = path.basename(p);
    try { return { file, data: store.readNewsFile(p), error: null }; }
    catch (e) { return { file, data: null, error: e.message }; }
  });
  res.json({ news: out });
});

app.get('/api/news/:file', (req, res) => {
  const r = readNewsOr404(res, req.params.file);
  if (!r) return;
  res.json({ file: path.basename(r.p), data: r.data });
});

app.post('/api/news', (req, res) => {
  try {
    const data = req.body || {};
    const draftId = '_draft-' + Date.now();
    const p = newsPath(draftId + '.json');
    data.id = '';
    data.date = String(data.date || new Date().toISOString().slice(0, 10)).trim();
    data.title = String(data.title || '');
    data.text = String(data.text || '');
    data.tags = Array.isArray(data.tags) ? data.tags : [];
    data.image = String(data.image || '');
    data.link = String(data.link || '');
    data.linkText = String(data.linkText || '');
    store.writeNewsFile(p, data);
    const buildResult = tryBuildNews();
    res.status(201).json({ file: path.basename(p), data, build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/news/:file', (req, res) => {
  try {
    const r = readNewsOr404(res, req.params.file);
    if (!r) return;
    const oldFile = path.basename(r.p);
    const data = req.body || {};

    let newId = String(data.id || '').trim();
    const isDraft = oldFile.startsWith('_draft-');

    if (!newId && isDraft) {
      const date = String(data.date || new Date().toISOString().slice(0, 10)).trim();
      newId = build.newsIdFrom(date, data.title || '');
    }
    if (!newId) newId = oldFile.replace(/\.json$/, '');
    newId = safeFileName(newId);
    if (!newId) return res.status(400).json({ error: 'Не удалось сформировать id' });

    let finalId = newId;
    const existsOther = (candidate) => {
      const candFile = candidate + '.json';
      return candFile !== oldFile && fs.existsSync(newsPath(candFile));
    };
    if (existsOther(finalId)) finalId = build.uniqueId(finalId, existsOther);

    const newFile = finalId + '.json';
    data.id = finalId;

    if (newFile === oldFile) {
      store.writeNewsFile(r.p, data);
      const buildResult = tryBuildNews();
      return res.json({ file: oldFile, data, build: buildResult });
    }

    const newPath = newsPath(newFile);
    store.writeNewsFile(newPath, data);
    if (fs.existsSync(r.p)) store.deleteNewsFile(r.p);

    const buildResult = tryBuildNews();
    res.json({ file: newFile, data, build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/news/:file', (req, res) => {
  try {
    const p = newsPath(req.params.file);
    if (!fs.existsSync(p)) return res.status(404).json({ error: 'Новость не найдена' });
    store.deleteNewsFile(p);
    const buildResult = tryBuildNews();
    res.json({ ok: true, build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/news/:file/duplicate', (req, res) => {
  try {
    const r = readNewsOr404(res, req.params.file);
    if (!r) return;
    const base = path.basename(r.p, '.json');
    const newId = build.uniqueId(base + '-copy', c => fs.existsSync(newsPath(c + '.json')));
    const copy = JSON.parse(JSON.stringify(r.data));
    copy.id = newId;
    store.writeNewsFile(newsPath(newId + '.json'), copy);
    const buildResult = tryBuildNews();
    res.status(201).json({ file: newId + '.json', data: copy, build: buildResult });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Загрузка картинок ──────────────────────────────────────────────────────
const upload = multer({
  dest: paths.UPLOADS_DIR,
  limits: { fileSize: 50 * 1024 * 1024, files: 20 },
});

app.post('/api/upload/:file', (req, res) => {
  upload.array('files', 20)(req, res, (err) => {
    if (err) return res.status(400).json({ error: 'Ошибка multer: ' + err.message, code: err.code || 'MULTER' });
    try {
      const p = filmPath(req.params.file);
      let data = null;
      try { data = fs.existsSync(p) ? store.readFilm(p) : null; } catch (e) { data = null; }

      const folder = findImagesFolder(req.params.file, data);
      const targetDir = path.join(paths.IMAGES_DIR, folder);
      ensureDir(targetDir);

      const saved = [];
      const sizes = [];

      (req.files || []).forEach(f => {
        const name = safeFileName(f.originalname);
        const dim = readImageSize(f.path);
        const dest = path.join(targetDir, name);
        moveFile(f.path, dest);
        saved.push(name);
        if (dim) sizes.push({ name, width: dim.width, height: dim.height });
      });

      res.json({ uploaded: saved, folder, sizes });
    } catch (e) {
      res.status(500).json({ error: 'Не удалось сохранить файлы: ' + e.message, code: e.code || 'SAVE' });
    }
  });
});

app.post('/api/upload-news', (req, res) => {
  upload.array('files', 10)(req, res, (err) => {
    if (err) return res.status(400).json({ error: 'Ошибка multer: ' + err.message, code: err.code || 'MULTER' });
    try {
      ensureDir(paths.NEWS_IMAGES_DIR);
      const saved = (req.files || []).map(f => {
        const name = safeFileName(f.originalname);
        moveFile(f.path, path.join(paths.NEWS_IMAGES_DIR, name));
        return name;
      });
      res.json({ uploaded: saved });
    } catch (e) {
      res.status(500).json({ error: 'Не удалось сохранить картинки новостей: ' + e.message, code: e.code || 'SAVE' });
    }
  });
});

// ── Предпросмотр ───────────────────────────────────────────────────────────
function previewShell(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<link rel="stylesheet" href="/site/css/style.css">
<link rel="stylesheet" href="/site/css/remasters.css">
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function previewFilmBody(movie) {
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
      <span>Назад</span>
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
  } catch (e) { res.status(500).send('Ошибка предпросмотра: ' + e.message); }
});

app.listen(PORT, () => {
  console.log(`\n  remaster-admin запущен`);
  console.log(`  Сайт:  ${paths.SITE_ROOT}`);
  console.log(`  Адрес: http://localhost:${PORT}\n`);
});