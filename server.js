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

function readImageSize(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const b = buf.subarray(0, bytesRead);

    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    }
    if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
      return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    }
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
    if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8 ' && b.length >= 30) {
        return { width: b.readUInt16LE(26) & 0x3FFF, height: b.readUInt16LE(28) & 0x3FFF };
      }
      if (chunk === 'VP8L' && b.length >= 25) {
        const bits = b.readUInt32LE(21);
        return { width: (bits & 0x3FFF) + 1, height: ((bits >> 14) & 0x3FFF) + 1 };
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

// ── Общие словари ──────────────────────────────────────────────────────────
const LANG_RU = {
  'Русский': 'Русский', 'Английский': 'Английский', 'Украинский': 'Украинский',
  'Французский': 'Французский', 'Немецкий': 'Немецкий', 'Испанский': 'Испанский',
  'Итальянский': 'Итальянский', 'Японский': 'Японский', 'Китайский': 'Китайский',
  'Польский': 'Польский', 'Корейский': 'Корейский',
  Russian: 'Русский', English: 'Английский', Ukrainian: 'Украинский',
  French: 'Французский', German: 'Немецкий', Spanish: 'Испанский',
  Italian: 'Итальянский', Japanese: 'Японский', Chinese: 'Китайский',
  Polish: 'Польский', Korean: 'Корейский',
};
const DUB_RU = {
  'Dub': 'Дубляж', 'Полный дубляж': 'Дубляж',
  'Многоголосый': 'Многоголосый', 'Двухголосый': 'Двухголосый',
  'Одноголосый': 'Одноголосый', 'Авторский': 'Авторский',
  'Оригинал': 'Оригинал', 'Original': 'Оригинал',
};

function normalizeAudioList(audio) {
  return (Array.isArray(audio) ? audio : []).map(raw => {
    const a = Array.isArray(raw)
      ? { codec: raw[0], bitrate: raw[1], channels: raw[2], dubType: raw[3], dubStudio: raw[4], language: raw[5] }
      : (raw || {});
    return {
      codec: String(a.codec || '').trim(),
      bitrate: String(a.bitrate || '').trim(),
      channels: String(a.channels || '').trim(),
      dubType: String(a.dubType || '').trim(),
      dubStudio: String(a.dubStudio || '').trim(),
      language: String(a.language || '').trim(),
    };
  });
}

function calcAspectRatio(resolution) {
  const m = String(resolution || '').match(/^(\d+)\s*[x×]\s*(\d+)$/i);
  if (!m) return '';
  const w = parseInt(m[1], 10), h = parseInt(m[2], 10);
  if (!w || !h) return '';
  const ratio = w / h;
  const standards = [
    [2.39, '2.39:1'], [2.35, '2.35:1'], [2.00, '2.00:1'],
    [1.85, '1.85:1'], [1.78, '16:9'], [1.66, '1.66:1'],
    [1.33, '4:3'],
  ];
  for (const [r, label] of standards) {
    if (Math.abs(ratio - r) < 0.03) return label;
  }
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(w, h);
  return `${w / g}:${h / g}`;
}

function calcKbpsAvg(bitrate) {
  const s = String(bitrate || '').trim();
  const m = s.match(/^([\d.,]+)\s*([A-Za-z]+)?/);
  if (!m) return '';
  const num = parseFloat(m[1].replace(',', '.'));
  const unit = (m[2] || '').toLowerCase();
  if (!Number.isFinite(num)) return '';
  if (unit === 'mbps' || unit === 'm') return `${Math.round(num * 1000)} kbps avg`;
  if (unit === 'kbps' || unit === 'k') return `${Math.round(num)} kbps avg`;
  return `${Math.round(num)} kbps avg`;
}

// Время раздачи: с / до (общий хвост всегда одинаковый). Используется только для NNM.
function buildSeedTimeLine(t, wrap = true) {
  const from = String(t.seedTimeFrom || '').trim();
  const to = String(t.seedTimeTo || '').trim();

  let text;
  if (from && to) text = `${from} до ${to}`;
  else if (from) text = `с ${from}`;
  else if (to) text = `до ${to}`;
  else text = '9:00 до 20:30';

  text += ' (минимум до появления первых 3-5 скачавших)';

  const line = `[b]Время раздачи:[/b] ${text}`;
  return wrap ? `[size=11]${line}[/size]` : line;
}

// Заголовок для Rutracker
function buildRutrackerTitle(t) {
  const v = t.video || {};
  const qMap = { 'UHD 4K': '2160p', 'QHD 2K': '2160p', 'FHD 1080p': '1080p', 'HD 720p': '720p', 'SD 480p': '480p' };
  const qTag = qMap[t.quality] || '2160p';

  const genres = (t.genres || []).map(g => String(g).toLowerCase()).filter(Boolean).join(', ');
  const releaseBase = t.releaseType || 'BDRip';
  const aiTag = t.remaster ? ' AI Upscale' : '';
  const shortQ = /2160/i.test(v.resolution || '') || qTag === '2160p' ? '4K' : (qTag === '1080p' ? 'FHD' : qTag);
  const hdr = v.hdr || 'SDR';

  const parts = [];
  if (t.year) parts.push(String(t.year));
  if (genres) parts.push(genres);
  if (releaseBase) parts.push(releaseBase);
  parts.push(`${shortQ}${aiTag}`.trim());
  if (hdr) parts.push(hdr);
  if (qTag) parts.push(qTag);

  const inside = parts.filter(Boolean).join(', ');
  const left = [t.titleRu || '', t.title || ''].filter(Boolean).join(' / ');
  return `${left} [${inside}]`;
}

// ── Экспорт релиза NNM-Club ────────────────────────────────────────────────
function buildNnmPost(movie) {
  const t = movie;
  const v = t.video || {};
  const normAudio = normalizeAudioList(t.audio);
  const subsList = Array.isArray(t.subtitlesList) ? t.subtitlesList : [];
  const shots = Array.isArray(t.screenshots) ? t.screenshots : [];

  const qMap = { 'UHD 4K': '2160p', 'QHD 2K': '2160p', 'FHD 1080p': '1080p', 'HD 720p': '720p', 'SD 480p': '480p' };
  const qTag = qMap[t.quality] || '2160p';
  const codecTag = /H\.?265|HEVC/i.test(v.codec || '') ? 'H.265'
    : (/H\.?264|AVC/i.test(v.codec || '') ? 'H.264' : (v.codec || 'H.265'));
  const shortQ = /2160/i.test(v.resolution || '') || qTag === '2160p' ? '4K'
    : (qTag === '1080p' ? 'FHD' : qTag);
  const hdr = v.hdr || 'SDR';
  const bit = v.bitDepth || '10-bit';

  const releaseType = t.releaseType || 'BDRip';
  const studios = Array.isArray(t.studios) && t.studios.length ? t.studios.join(', ') : '';
  const ageRating = t.ageRating || '';
  const mpaa = t.mpaa || '';
  const kp = t.kp || '';
  const imdb = t.imdb || '';
  const sampleUrl = t.sampleUrl || '';

  let audioLanguages = Array.isArray(t.audioLanguages) ? t.audioLanguages.join(', ') : '';
  if (!audioLanguages) {
    const seen = new Set();
    const langs = [];
    normAudio.forEach(a => {
      if (!a.language) return;
      const ru = LANG_RU[a.language] || a.language;
      if (!seen.has(ru)) { seen.add(ru); langs.push(ru); }
    });
    audioLanguages = langs.join(', ');
  }

  const groups = new Map();
  normAudio.forEach(a => {
    if (!a.dubType && !a.dubStudio) return;
    const typeRaw = DUB_RU[a.dubType] || a.dubType || 'Перевод';
    if (/^оригинал$/i.test(typeRaw) || /^original$/i.test(typeRaw)) return;
    const typeRu = typeRaw[0].toUpperCase() + typeRaw.slice(1);
    if (!groups.has(typeRu)) groups.set(typeRu, new Set());
    if (a.dubStudio) groups.get(typeRu).add(a.dubStudio);
  });
  const translationParts = [];
  groups.forEach((studiosSet, typeRu) => {
    const list = [...studiosSet].join(', ');
    translationParts.push(list ? `${typeRu} (${list})` : typeRu);
  });
  const translation = translationParts.join(', ');

  const subLines = subsList.map(s => {
    const langRaw = (s && s.language) || '';
    const langRu = LANG_RU[langRaw] || langRaw;
    const type = (s && s.type) || '';
    if (!langRu && !type) return '';
    return type ? `${langRu} (${type})` : langRu;
  }).filter(Boolean);
  const subtitlesStr = subLines.join(', ');

  const audioLines = normAudio.map((a, i) => {
    const langRu = LANG_RU[a.language] || a.language || '';
    const dubRu = DUB_RU[a.dubType] || a.dubType || '';
    let suffix = '';
    const details = [];
    if (dubRu) details.push(dubRu[0].toUpperCase() + dubRu.slice(1));
    if (a.dubStudio) details.push(a.dubStudio);
    if (details.length) suffix = ` (${details.join(', ')})`;

    let line = `[b]Аудио ${i + 1}:[/b] ${a.codec}, ${a.channels} ch, ${a.bitrate} Kbps`;
    if (langRu) line += ` - ${langRu}${suffix}`;
    else if (suffix) line += ` -${suffix}`;
    return line;
  }).join('\n');

  const remasterSuffix = t.remaster ? ' [handmade upscale AI]' : '';
  const titleLine = `${t.titleRu} / ${t.title} (${t.year}) ${releaseType} [${codecTag}/${qTag}] [${shortQ}, ${hdr}, ${bit}]${remasterSuffix}`;

  const countries = (t.country || []).join(', ');
  const genres = (t.genres || []).join(', ');
  const directors = (t.director || []).join(', ');
  const actors = (t.actors || []).join(', ');

  const nnmShots = String(t.nnmScreenshots || '').trim();
  const shotLines = nnmShots
    ? nnmShots
    : (shots.length ? shots.map(s => `[URL=${s}][IMG]${s}[/IMG][/URL]`).join(' ') : '');

  const posterSrc = t.posterExternalUrl || t.poster || '';

  const ratingsBlock = [
    `${kp ? `[kp]${kp}[/kp]` : ''}${imdb ? ` ${imdb ? `[imdb]${imdb}[/imdb]` : ''}` : ''}`.trim(),
    ageRating ? `[size=11][b]Возраст:[/b] [color=#008000][b]${ageRating}[/b][/color][/size]` : '',
    mpaa ? `[size=11][b]Рейтинг MPAA:[/b] [color=#006400][b]${mpaa}[/b][/color][/size]` : '',
  ].filter(Boolean).join('\n');

  const mediaInfo = String(t.mediaInfo || '').trim();
  const mediaInfoBlock = mediaInfo
    ? `\n\n[spoiler=MediaInfo:][pre]\n${mediaInfo}\n[/pre][/spoiler]`
    : '';

  return `${titleLine}

[align=center][color=#006699][size=20][b] ${t.titleRu} / ${t.title} (${t.year}) ${releaseType} [${codecTag}/${qTag}] [/b][/size][/color][/align][hr]
[poster=right]${posterSrc}[/poster]

[b]Производство:[/b] ${countries}${studios ? ' / ' + studios : ''}
[b]Жанр:[/b] ${genres.toLowerCase()}

[b]Режиссер:[/b] ${directors}
[b]Актёры:[/b] ${actors}

[b]Описание:[/b]
${t.description || ''}

${ratingsBlock}

[b]Релиз от:[/b] [color=#0000BF]pixarincparr[/color]

[b]Продолжительность:[/b] ${t.duration || '00:00:00'}
[b]Качество видео:[/b] ${releaseType}${sampleUrl ? ` [url=${sampleUrl}][simg]forum/images/channel/sample_light_nnm.png[/simg][/url]` : ''}
${translation ? `[b]Перевод:[/b] ${translation}\n` : ''}${audioLanguages ? `[b]Язык озвучки:[/b] ${audioLanguages}\n` : ''}${subtitlesStr ? `[b]Субтитры:[/b] ${subtitlesStr}\n` : ''}
[b]Видео:[/b] ${v.codec || ''}, ${v.resolution || ''}, ~${v.bitrate || ''}
${audioLines}${mediaInfoBlock}

[brc][center][b]Скриншоты:[/b][/center]
[center]${shotLines}[/center]

[center][url=https://nnmclub.to/?q=${encodeURIComponent(t.title || '')}+${t.year}&w=title][size=16][color=#800000][b]Все одноименные релизы в Клубе[/b][/color][/size][/url][/center]

${buildSeedTimeLine(t)}`;
}

// ── Экспорт релиза Rutracker ───────────────────────────────────────────────
function buildRutrackerPost(movie) {
  const t = movie;
  const v = t.video || {};
  const normAudio = normalizeAudioList(t.audio);
  const subsList = Array.isArray(t.subtitlesList) ? t.subtitlesList : [];

  const qMap = { 'UHD 4K': '2160p', 'QHD 2K': '2160p', 'FHD 1080p': '1080p', 'HD 720p': '720p', 'SD 480p': '480p' };
  const qTag = qMap[t.quality] || '2160p';

  const countries = (t.country || []).join(', ');
  const studios = Array.isArray(t.studios) && t.studios.length ? t.studios.join(', ') : '';
  const genres = (t.genres || []).join(', ');
  const directors = (t.director || []).join(', ');
  const actors = (t.actors || []).join(', ');

  const posterSrc = t.posterExternalUrl || t.poster || '';
  const posterBlock = posterSrc ? `[img=right]${posterSrc}[/img]` : '';

  const translationMap = {
    'Dub': 'Профессиональный (дублированный)',
    'Полный дубляж': 'Профессиональный (дублированный)',
    'Многоголосый': 'Профессиональный (многоголосый закадровый)',
    'Двухголосый': 'Профессиональный (двухголосый закадровый)',
    'Одноголосый': 'Профессиональный (одноголосый закадровый)',
    'Авторский': 'Авторский (одноголосый закадровый)',
    'Оригинал': 'Оригинал',
    'Original': 'Оригинал',
  };
  const rusTranslations = [];
  const origLangs = [];
  normAudio.forEach(a => {
    const isRus = /^русск/i.test(a.language);
    const isOrig = /оригинал/i.test(a.dubType || '') || /original/i.test(a.dubType || '');
    if (isOrig && !isRus) {
      if (a.language) origLangs.push(LANG_RU[a.language] || a.language);
      return;
    }
    if (isRus || a.dubType) {
      const tr = translationMap[a.dubType] || a.dubType || '';
      if (tr) rusTranslations.push(a.dubStudio ? `${tr} ${a.dubStudio}` : tr);
    }
  });
  const translationStr = [...new Set(rusTranslations)].join(', ') || '—';
  const origAudioStr = [...new Set(origLangs)].join(', ');

  const subLangs = [];
  subsList.forEach(s => {
    const lang = s && s.language ? (LANG_RU[s.language] || s.language) : '';
    if (lang) subLangs.push(lang);
  });
  const subsStr = [...new Set(subLangs)].join(', ');
  const subsLine = `[b]Субтитры[/b]: ${subsStr || 'Отсутствуют'}\n`;

  const codecStr = v.codec || '';
  const formatProfileStr = v.formatProfile ? ` ${v.formatProfile}` : '';
  const resStr = v.resolution || '';
  const aspectStr = calcAspectRatio(v.resolution);
  const fpsStr = v.frameRate ? `${v.frameRate} fps` : '';
  const bitrateStr = calcKbpsAvg(v.bitrate);

  const videoParts = [];
  if (codecStr || formatProfileStr) {
    videoParts.push(`${codecStr}${formatProfileStr}`.trim());
  }
  if (resStr) videoParts.push(resStr);
  if (aspectStr) videoParts.push(aspectStr);
  if (fpsStr) videoParts.push(fpsStr);
  if (bitrateStr) videoParts.push(`~${bitrateStr}`);
  const videoLine = videoParts.join(', ');

  const audioItems = normAudio.map(a => {
    const langRu = LANG_RU[a.language] || a.language || '';
    const tr = translationMap[a.dubType] || a.dubType || '';
    const parts = [];
    if (langRu) parts.push(langRu);
    if (a.codec) parts.push(a.codec);
    if (a.channels) parts.push(`${a.channels} ch`);
    if (a.bitrate) parts.push(`${a.bitrate} Kbps`);
    let line = parts.join(', ');
    if (tr || a.dubStudio) {
      const tags = [tr, a.dubStudio].filter(Boolean).join(' - ');
      line += ` | ${tags}`;
    }
    return line;
  });

  let audioLines;
  if (audioItems.length === 1) {
    audioLines = `[b]Аудио[/b]: ${audioItems[0]}`;
  } else {
    audioLines = audioItems.map((line, i) => `[b]Аудио ${i + 1}:[/b] ${line}`).join('\n');
  }

  // Сравнение с оригиналом — по 2 картинки в строке: «картинка пробел картинка», затем перевод строки
  const compareScreensRaw = String(t.rutrackerCompareScreens || '').trim();
  const compareItems = [];
  if (compareScreensRaw) {
    const reCompare = /\[URL=[^\]]+\]\s*\[(?:IMG|img)\][^\[]+\[\/(?:IMG|img)\]\s*\[\/URL\]/gi;
    let mm;
    while ((mm = reCompare.exec(compareScreensRaw)) !== null) {
      compareItems.push(mm[0]);
    }
  }

  let compareSpoiler = '';
  if (compareItems.length) {
    const lines = [];
    for (let i = 0; i < compareItems.length; i += 2) {
      const left = compareItems[i] || '';
      const right = compareItems[i + 1] || '';
      lines.push(right ? `${left} ${right}` : left);
    }
    compareSpoiler = `\n\n[spoiler="Сравнение с оригиналом"]\n${lines.join('\n')}\n[/spoiler]`;
  }

  const mediaInfo = String(t.mediaInfo || '').trim();
  const mediaInfoSpoiler = mediaInfo ? `\n\n[spoiler="MediaInfo"]\n${mediaInfo}\n[/spoiler]` : '';
  const nnmShots = String(t.nnmScreenshots || '').trim();
  const shotsSpoiler = nnmShots ? `\n\n[spoiler="Скриншоты"]\n${nnmShots}\n[/spoiler]` : '';

  const releaseBase = t.releaseType || 'BDRip';
  const aiTag = t.remaster ? ' AI Upscale' : '';
  const qualityLine = `${releaseBase}${aiTag} ${qTag}`;

  const upscaleProgram = t.upscaleProgram || '';
  const sourceInfo = t.sourceInfo || '';
  const sourceUrl = String(t.sourceUrl || '').trim();
  const whatDone = t.whatDone || '';

  const sourceLine = sourceInfo
    ? `[b]Исходник[/b]: ${sourceInfo}${sourceUrl ? ` [url=${sourceUrl}]ссылка[/url]` : ''}\n`
    : (sourceUrl ? `[b]Исходник[/b]: [url=${sourceUrl}]ссылка[/url]\n` : '');

  const rutrackerTitle = buildRutrackerTitle(t);

  return `[size=24]${rutrackerTitle}[/size]
${posterBlock}

[b]Год выпуска[/b]: ${t.year}
[b]Страна[/b]: ${countries}
[b]Студия[/b]: ${studios}
[b]Жанр[/b]: ${genres.toLowerCase()}
[b]Продолжительность[/b]: ${t.duration || '00:00:00'}

[b]Перевод[/b]: ${translationStr}
${origAudioStr ? `[b]Оригинальная аудиодорожка[/b]: ${origAudioStr}\n` : ''}${subsLine}
[hr]

[b]Режиссёр[/b]: ${directors}
[b]Роли озвучивали[/b]: ${actors}

[hr]

[b]Описание[/b]: ${t.description || ''}

${t.kp ? `[url=http://www.kinopoisk.ru/level/1/film/${t.kp}/][img]http://www.kinopoisk.ru/rating/${t.kp}.gif[/img][/url] ` : ''}${t.imdb ? `[url=http://www.imdb.com/title/${t.imdb}/][img]https://static.rutracker.cc/pic/buttons/imdb.png[/img][/url] ` : ''}${t.sampleUrl ? `[url=${t.sampleUrl}][img]https://i7.imageban.ru/out/2026/10/01/7aab4d8b70098484df552e413e0bdf63.gif[/img][/url]` : ''}

[hr]

${upscaleProgram ? `[b]Программа для масштабирования:[/b] ${upscaleProgram}\n` : ''}[b]Качество[/b]: ${qualityLine}
${sourceLine}${whatDone ? `[b]Что сделано[/b]: ${whatDone}\n` : ''}
[hr]

[b]Контейнер[/b]: MKV

[b]Видео[/b]: ${videoLine}
${audioLines}${mediaInfoSpoiler}${shotsSpoiler}${compareSpoiler}`;
}

app.post('/api/export-nnm', (req, res) => {
  try {
    const data = req.body && req.body.data ? req.body.data : req.body;
    if (!data || typeof data !== 'object') return res.status(400).json({ error: 'Нет данных карточки' });
    const text = buildNnmPost(data);
    res.json({ text });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/export-rutracker', (req, res) => {
  try {
    const data = req.body && req.body.data ? req.body.data : req.body;
    if (!data || typeof data !== 'object') return res.status(400).json({ error: 'Нет данных карточки' });
    const text = buildRutrackerPost(data);
    res.json({ text });
  } catch (e) { res.status(500).json({ error: e.message }); }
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
          <p><strong>Глубина цвета:</strong> ${escHtml(v.bitDepth || '—')}</p>
          <p><strong>Кодек:</strong> ${escHtml(v.codec || '—')}</p>
          <p><strong>Format profile:</strong> ${escHtml(v.formatProfile || '—')}</p>
          <p><strong>Частота кадров:</strong> ${escHtml(v.frameRate ? v.frameRate + ' fps' : '—')}</p>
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