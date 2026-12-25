'use strict';

const fs = require('fs');
const path = require('path');
const { paths, ensureDir } = require('./paths');
const store = require('./store');

// ──────────────────────────────────────────────────────────────────────────────
// КОНСТАНТЫ ВАЛИДАЦИИ (как в build.py)
// ──────────────────────────────────────────────────────────────────────────────
const REQUIRED_FIELDS = ['id', 'title', 'titleRu', 'year', 'description', 'poster'];
const ARRAY_FIELDS    = ['country', 'genres', 'director', 'actors', 'screenshots'];
const OBJECT_FIELDS   = ['video'];
const OPTIONAL_FIELDS = { rutracker: '', nnmclub: '', quality: '' };

// ──────────────────────────────────────────────────────────────────────────────
// УТИЛИТЫ
// ──────────────────────────────────────────────────────────────────────────────

function cleanKeys(data) {
  if (Array.isArray(data)) return data.map(cleanKeys);
  if (data && typeof data === 'object') {
    const out = {};
    for (const k of Object.keys(data)) {
      out[k.trim()] = cleanKeys(data[k]);
    }
    return out;
  }
  if (typeof data === 'string') return data.trim();
  return data;
}

function resolveImagePath(imagesRoot, folderName, rawPath, errors, jsonPath) {
  if (!rawPath) return '';
  rawPath = String(rawPath).trim();
  if (rawPath.startsWith('images/')) return rawPath;

  const filename = path.basename(rawPath);
  let targetDir = path.join(imagesRoot, folderName);

  if (!fs.existsSync(targetDir) && fs.existsSync(imagesRoot)) {
    for (const d of fs.readdirSync(imagesRoot, { withFileTypes: true })) {
      if (d.isDirectory() && d.name.toLowerCase() === folderName.toLowerCase()) {
        targetDir = path.join(imagesRoot, d.name);
        break;
      }
    }
  }

  if (!fs.existsSync(targetDir)) {
    errors.push([jsonPath, `Папка скриншотов не найдена: ${targetDir}`]);
    return `images/screenshots/${folderName}/${filename}`;
  }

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

  return `images/screenshots/${path.basename(targetDir)}/${path.basename(candidate)}`;
}

// ──────────────────────────────────────────────────────────────────────────────
// ВАЛИДАЦИЯ ОДНОГО ЭЛЕМЕНТА
// ──────────────────────────────────────────────────────────────────────────────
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
  if (data.audio !== undefined && data.audio !== null && !Array.isArray(data.audio)) {
    errors.push([jsonPath, `Поле 'audio' не массив — оставлено как есть`]);
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// СБОРКА БИБЛИОТЕКИ
// ──────────────────────────────────────────────────────────────────────────────
function buildLibrary() {
  ensureDir(paths.LIBRARY_DIR);
  ensureDir(paths.DATA_DIR);

  const jsonFiles = store.listFilmFiles();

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

    const folderName = path.basename(jsonPath, '.json');

    data.poster = resolveImagePath(paths.IMAGES_DIR, folderName, data.poster || '', errors, jsonPath);
    data.screenshots = (data.screenshots || []).map(s =>
      resolveImagePath(paths.IMAGES_DIR, folderName, s, errors, jsonPath)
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

module.exports = {
  REQUIRED_FIELDS,
  ARRAY_FIELDS,
  OPTIONAL_FIELDS,
  cleanKeys,
  resolveImagePath,
  validateItem,
  buildLibrary,
};