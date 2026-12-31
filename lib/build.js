'use strict';

const fs = require('fs');
const path = require('path');
const { paths, ensureDir } = require('./paths');
const store = require('./store');

const REQUIRED_FIELDS = ['id', 'title', 'titleRu', 'year', 'description', 'poster'];

const ARRAY_FIELDS = [
  'country', 'genres', 'director', 'actors', 'screenshots',
  'studios', 'audioLanguages'
];

const OBJECT_FIELDS = ['video'];

const OPTIONAL_FIELDS = {
  rutracker: '', nnmclub: '', quality: '', duration: '',
  releaseType: '', ageRating: '', mpaa: '', kp: '', imdb: '',
  sampleUrl: '', posterExternalUrl: '', nnmScreenshots: '', mediaInfo: '',
  upscaleProgram: '', sourceInfo: '', whatDone: '',
  rutrackerCompareScreens: ''
};

function cleanKeys(data) {
  if (Array.isArray(data)) return data.map(cleanKeys);
  if (data && typeof data === 'object') {
    const out = {};
    for (const k of Object.keys(data)) out[k.trim()] = cleanKeys(data[k]);
    return out;
  }
  if (typeof data === 'string') return data.trim();
  return data;
}

const TRANSLIT = {
  а:'a', б:'b', в:'v', г:'g', д:'d', е:'e', ё:'e', ж:'zh', з:'z', и:'i', й:'y',
  к:'k', л:'l', м:'m', н:'n', о:'o', п:'p', р:'r', с:'s', т:'t', у:'u', ф:'f',
  х:'h', ц:'c', ч:'ch', ш:'sh', щ:'sch', ъ:'', ы:'y', ь:'', э:'e', ю:'yu', я:'ya'
};

function translit(str) {
  return String(str || '').toLowerCase().split('').map(ch => TRANSLIT[ch] ?? ch).join('');
}

function slugify(str) {
  return translit(str).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function filmIdFromTitle(title) {
  const s = String(title || '').trim();
  if (!s) return '';
  const parts = s
    .replace(/['’`]/g, '')
    .replace(/[^A-Za-z0-9А-Яа-яЁё]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(w => {
      if (/^[A-Za-z0-9]+$/.test(w)) return w[0].toUpperCase() + w.slice(1);
      const t = slugify(w);
      return t ? t[0].toUpperCase() + t.slice(1) : '';
    })
    .filter(Boolean);
  return parts.join('-');
}

function newsIdFrom(date, title) {
  const d = String(date || '').trim().slice(0, 10);
  const t = slugify(title);
  return [d, t].filter(Boolean).join('-') || ('news-' + Date.now());
}

function uniqueId(base, existsFn) {
  if (!base) base = 'item';
  if (!existsFn(base)) return base;
  let n = 2;
  while (existsFn(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

function folderVariants(folderName) {
  const raw = String(folderName || '').trim();
  const set = new Set();
  const add = v => { const s = String(v || '').trim(); if (s) set.add(s); };
  add(raw);
  add(raw.replace(/-/g, '_'));
  add(raw.replace(/_/g, '-'));
  add(raw.replace(/[-\s]+/g, '_'));
  add(raw.replace(/[_\s]+/g, '-'));
  return [...set];
}

function findFolder(imagesRoot, candidates) {
  if (!fs.existsSync(imagesRoot)) return null;
  const dirs = fs.readdirSync(imagesRoot, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  for (const c of candidates) {
    if (dirs.includes(c)) return c;
  }
  const norm = s => String(s).toLowerCase().replace(/[-\s]+/g, '_');
  for (const c of candidates) {
    const nc = norm(c);
    const hit = dirs.find(d => norm(d) === nc);
    if (hit) return hit;
  }
  return null;
}

function resolveImagePath(imagesRoot, folderName, rawPath, errors, jsonPath) {
  if (!rawPath) return '';
  rawPath = String(rawPath).trim();
  if (rawPath.startsWith('images/')) return rawPath;

  const filename = path.basename(rawPath);
  const candidates = folderVariants(folderName);
  const foundDir = findFolder(imagesRoot, candidates);

  if (!foundDir) {
    errors.push([jsonPath, `Папка скриншотов не найдена: ${path.join(imagesRoot, folderName)} (варианты: ${candidates.join(', ')})`]);
    return `images/screenshots/${folderName}/${filename}`;
  }

  const targetDir = path.join(imagesRoot, foundDir);
  let candidate = path.join(targetDir, filename);

  if (!fs.existsSync(candidate)) {
    for (const f of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (f.isFile() && f.name.toLowerCase() === filename.toLowerCase()) {
        candidate = path.join(targetDir, f.name);
        break;
      }
    }
  }

  if (!fs.existsSync(candidate)) {
    errors.push([jsonPath, `Файл не найден: ${candidate}`]);
  }

  return `images/screenshots/${foundDir}/${path.basename(candidate)}`;
}

function resolveNewsImage(rawPath) {
  if (!rawPath) return '';
  rawPath = String(rawPath).trim();
  if (rawPath.startsWith('images/') || rawPath.startsWith('icons/')) return rawPath;
  const filename = path.basename(rawPath);
  return `images/news/${filename}`;
}

function normalizeVideoBitrate(video) {
  if (!video || typeof video !== 'object') return;
  if (video.bitrate && typeof video.bitrate === 'object') {
    const val = String(video.bitrate.value ?? '').trim();
    const unit = String(video.bitrate.unit ?? '').trim();
    video.bitrate = val ? (unit ? `${val} ${unit}` : val) : '';
  }
}

function validateItem(data, jsonPath, errors) {
  for (const k of REQUIRED_FIELDS) {
    if (!data[k]) errors.push([jsonPath, `Отсутствует обязательное поле: ${k}`]);
  }

  for (const k of ARRAY_FIELDS) {
    if (data[k] === undefined || data[k] === null) data[k] = [];
    else if (!Array.isArray(data[k])) {
      errors.push([jsonPath, `Поле '${k}' не массив — заменено на []`]);
      data[k] = [];
    }
  }

  for (const [k, def] of Object.entries(OPTIONAL_FIELDS)) {
    if (data[k] === undefined || data[k] === null) data[k] = def;
    else data[k] = String(data[k]).trim();
  }

  if (data.remaster === undefined || data.remaster === null) data.remaster = false;
  else data.remaster = Boolean(data.remaster);

  for (const k of OBJECT_FIELDS) {
    if (data[k] !== undefined && data[k] !== null && typeof data[k] !== 'object') {
      errors.push([jsonPath, `Поле '${k}' не объект — оставлено как есть`]);
    }
  }

  if (data.video && typeof data.video === 'object') {
    normalizeVideoBitrate(data.video);

    if (data.video.bitDepth !== undefined && data.video.bitDepth !== null) {
      const raw = String(data.video.bitDepth).trim();
      if (raw) {
        const m = raw.match(/(\d{1,2})/);
        data.video.bitDepth = m ? `${m[1]}-bit` : raw;
      } else {
        data.video.bitDepth = '';
      }
    }
  }

  if (data.duration !== undefined && data.duration !== null) {
    const dur = String(data.duration).trim();
    if (dur && !/^\d{2}:\d{2}:\d{2}$/.test(dur)) {
      errors.push([jsonPath, `Продолжительность не в формате ЧЧ:ММ:СС: ${dur}`]);
    }
    data.duration = dur;
  }

  if (data.audio !== undefined && data.audio !== null && !Array.isArray(data.audio)) {
    errors.push([jsonPath, `Поле 'audio' не массив — оставлено как есть`]);
  }

  if (data.subtitlesList !== undefined && data.subtitlesList !== null && !Array.isArray(data.subtitlesList)) {
    errors.push([jsonPath, `Поле 'subtitlesList' не массив — заменено на []`]);
    data.subtitlesList = [];
  }
}

function isDraftFile(p) {
  return path.basename(p).startsWith('_draft-');
}

function buildLibrary() {
  ensureDir(paths.LIBRARY_DIR);
  ensureDir(paths.DATA_DIR);

  const jsonFiles = store.listFilmFiles().filter(p => !isDraftFile(p));

  if (jsonFiles.length === 0) {
    store.writeFileAtomic(paths.LIBRARY_JS, 'const libraryData = [];\n');
    return { items: [], errors: [], stats: { total: 0, remasters: 0 }, wrote: true };
  }

  const items = [];
  const errors = [];
  const seenIds = new Map();

  for (const jsonPath of jsonFiles) {
    let data;
    try {
      data = store.readJsonFile(jsonPath);
    } catch (e) {
      errors.push([jsonPath, `Ошибка JSON: ${e.message}`]);
      continue;
    }

    data = cleanKeys(data);
    validateItem(data, jsonPath, errors);

    const itemId = data.id || data.title;
    if (seenIds.has(itemId)) {
      errors.push([jsonPath, `Дублирующийся id: ${itemId}`]);
    } else {
      seenIds.set(itemId, jsonPath);
    }

    const fileFolder = path.basename(jsonPath, '.json');

    let resolvedFolder = fileFolder;
    for (const c of [data.id, fileFolder].filter(Boolean)) {
      const found = findFolder(paths.IMAGES_DIR, folderVariants(c));
      if (found) { resolvedFolder = found; break; }
    }

    data.poster = resolveImagePath(paths.IMAGES_DIR, resolvedFolder, data.poster || '', errors, jsonPath);
    data.screenshots = (data.screenshots || []).map(s =>
      resolveImagePath(paths.IMAGES_DIR, resolvedFolder, s, errors, jsonPath)
    );

    items.push(data);
  }

  items.sort((a, b) =>
    String(a.id || a.title || '').toLowerCase()
      .localeCompare(String(b.id || b.title || '').toLowerCase())
  );

  const body = items
    .map(it => '  ' + JSON.stringify(it, null, 2).replace(/\n/g, '\n  '))
    .join(',\n');

  store.writeFileAtomic(paths.LIBRARY_JS, `const libraryData = [\n${body}\n];\n`);

  const remasters = items.filter(it => it.remaster).length;

  return {
    items,
    errors,
    stats: { total: items.length, remasters },
    wrote: true,
  };
}

function buildNews() {
  ensureDir(paths.NEWS_DIR);
  ensureDir(paths.DATA_DIR);

  const jsonFiles = store.listNewsFiles().filter(p => !isDraftFile(p));

  const items = [];
  const errors = [];
  const seenIds = new Map();

  for (const jsonPath of jsonFiles) {
    let data;
    try {
      data = store.readJsonFile(jsonPath);
    } catch (e) {
      errors.push([jsonPath, `Ошибка JSON: ${e.message}`]);
      continue;
    }

    data = cleanKeys(data);

    if (!data.id) data.id = path.basename(jsonPath, '.json');
    if (!data.date) data.date = new Date().toISOString().slice(0, 10);
    if (!data.title) errors.push([jsonPath, 'Отсутствует обязательное поле: title']);
    if (!data.text) errors.push([jsonPath, 'Отсутствует обязательное поле: text']);
    if (!Array.isArray(data.tags)) data.tags = [];

    data.image = resolveNewsImage(data.image || '');
    data.link = String(data.link || '').trim();
    data.linkText = String(data.linkText || '').trim();

    if (seenIds.has(data.id)) {
      errors.push([jsonPath, `Дублирующийся id: ${data.id}`]);
    } else {
      seenIds.set(data.id, jsonPath);
    }

    items.push(data);
  }

  items.sort((a, b) => {
    const da = String(a.date || '');
    const db = String(b.date || '');
    if (da !== db) return db.localeCompare(da);
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  const body = items
    .map(it => '  ' + JSON.stringify(it, null, 2).replace(/\n/g, '\n  '))
    .join(',\n');

  store.writeFileAtomic(paths.NEWS_JS, `const newsData = [\n${body}\n];\n`);

  return {
    items,
    errors,
    stats: { total: items.length },
    wrote: true,
  };
}

module.exports = {
  REQUIRED_FIELDS,
  ARRAY_FIELDS,
  OPTIONAL_FIELDS,
  cleanKeys,
  translit,
  slugify,
  filmIdFromTitle,
  newsIdFrom,
  uniqueId,
  folderVariants,
  findFolder,
  resolveImagePath,
  resolveNewsImage,
  normalizeVideoBitrate,
  validateItem,
  isDraftFile,
  buildLibrary,
  buildNews,
};