'use strict';

const path = require('path');
const fs = require('fs');

// Корень приложения (remaster-admin/)
const APP_ROOT = path.resolve(__dirname, '..');

// Корень сайта. По умолчанию — соседняя папка pixarincparr.github.io
const SITE_ROOT = process.env.ADMIN_SITE_ROOT
  ? path.resolve(process.env.ADMIN_SITE_ROOT)
  : path.resolve(APP_ROOT, '..', 'pixarincparr.github.io');

const paths = {
  APP_ROOT,
  SITE_ROOT,

  // Данные сайта
  LIBRARY_DIR:   path.join(SITE_ROOT, 'library'),
  IMAGES_DIR:    path.join(SITE_ROOT, 'images', 'screenshots'),
  DATA_DIR:      path.join(SITE_ROOT, 'data'),
  LIBRARY_JS:    path.join(SITE_ROOT, 'data', 'library.js'),
  NEWS_JS:       path.join(SITE_ROOT, 'data', 'news.js'),

  // Служебные папки приложения
  BACKUPS_DIR:   path.join(APP_ROOT, 'backups'),
  UPLOADS_DIR:   path.join(APP_ROOT, 'uploads'),
  PUBLIC_DIR:    path.join(APP_ROOT, 'public'),
};

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// Проверка, что сайт вообще на месте (иначе сервер не стартует)
function assertSiteRoot() {
  const mustExist = [
    [paths.SITE_ROOT, 'корень сайта'],
    [paths.LIBRARY_DIR, 'папка library/'],
    [paths.IMAGES_DIR, 'папка images/screenshots/'],
    [paths.DATA_DIR, 'папка data/'],
  ];
  const missing = mustExist.filter(([p]) => !fs.existsSync(p));
  if (missing.length) {
    const list = missing.map(([p, label]) => `  - ${label}: ${p}`).join('\n');
    throw new Error(
      `Не найден сайт. Проверьте путь ADMIN_SITE_ROOT.\n` +
      `Ожидался корень: ${paths.SITE_ROOT}\nОтсутствует:\n${list}`
    );
  }
}

module.exports = { paths, ensureDir, assertSiteRoot };