'use strict';

const fs = require('fs');
const path = require('path');
const { paths, ensureDir } = require('./paths');

// ── Атомарная запись ───────────────────────────────────────────────────────
function writeFileAtomic(file, content) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

// ── Бэкап ──────────────────────────────────────────────────────────────────
function backupFile(file) {
  if (!fs.existsSync(file)) return null;
  ensureDir(paths.BACKUPS_DIR);
  const rel = path.relative(paths.SITE_ROOT, file).replace(/[\\/]/g, '__');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(paths.BACKUPS_DIR, `${rel}.${stamp}.bak`);
  fs.copyFileSync(file, dest);
  return dest;
}

// ── JSON-файлы (общее) ─────────────────────────────────────────────────────
function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json') && f !== 'index.json')
    .map(f => path.join(dir, f))
    .sort();
}

function readJsonFile(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function writeJsonFile(file, data) {
  backupFile(file);
  writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
}

// ── Фильмы (library/*.json) ────────────────────────────────────────────────
function listFilmFiles() { return listJsonFiles(paths.LIBRARY_DIR); }
function readFilm(file)   { return readJsonFile(file); }
function writeFilm(file, data) { writeJsonFile(file, data); }
function filmFileById(id) { return path.join(paths.LIBRARY_DIR, `${id}.json`); }
function deleteFile(file) {
  backupFile(file);
  if (fs.existsSync(file)) fs.unlinkSync(file);
}
const deleteFilmFile = deleteFile;

// ── Новости (news/*.json) ──────────────────────────────────────────────────
function listNewsFiles() { return listJsonFiles(paths.NEWS_DIR); }
function readNewsFile(file) { return readJsonFile(file); }
function writeNewsFile(file, data) { writeJsonFile(file, data); }
function newsFileById(id) { return path.join(paths.NEWS_DIR, `${id}.json`); }
const deleteNewsFile = deleteFile;

// ── data/news.js и data/library.js — JS-файлы ──────────────────────────────
function readJsArray(file, varName) {
  if (!fs.existsSync(file)) return [];
  const src = fs.readFileSync(file, 'utf8');
  const re = new RegExp(`const\\s+${varName}\\s*=\\s*([\\s\\S]*?);\\s*$`);
  const m = src.match(re);
  if (!m) return [];
  try {
    // eslint-disable-next-line no-new-func
    return new Function(`return (${m[1]});`)();
  } catch (e) {
    throw new Error(`Не удалось разобрать ${path.basename(file)}: ${e.message}`);
  }
}

function writeJsArray(file, varName, arr) {
  backupFile(file);
  const body = JSON.stringify(arr, null, 2);
  writeFileAtomic(file, `const ${varName} = ${body};\n`);
}

// Для совместимости (если где-то ещё вызывается readNews/writeNews)
function readNews() { return readJsArray(paths.NEWS_JS, 'newsData'); }
function writeNews(arr) { writeJsArray(paths.NEWS_JS, 'newsData', arr); }

module.exports = {
  writeFileAtomic,
  backupFile,
  listJsonFiles,
  readJsonFile,
  writeJsonFile,
  listFilmFiles,
  readFilm,
  writeFilm,
  filmFileById,
  deleteFilmFile,
  deleteFile,
  listNewsFiles,
  readNewsFile,
  writeNewsFile,
  newsFileById,
  deleteNewsFile,
  readJsArray,
  writeJsArray,
  readNews,
  writeNews,
};