'use strict';

const path = require('path');
const fs = require('fs');

const APP_ROOT = path.resolve(__dirname, '..');

const SITE_ROOT = process.env.ADMIN_SITE_ROOT
  ? path.resolve(process.env.ADMIN_SITE_ROOT)
  : path.resolve(APP_ROOT, '..', 'pixarincparr.github.io');

const paths = {
  APP_ROOT,
  SITE_ROOT,

  LIBRARY_DIR:   path.join(SITE_ROOT, 'library'),
  NEWS_DIR:      path.join(SITE_ROOT, 'news'),
  IMAGES_DIR:    path.join(SITE_ROOT, 'images', 'screenshots'),
  NEWS_IMAGES_DIR: path.join(SITE_ROOT, 'images', 'news'),
  DATA_DIR:      path.join(SITE_ROOT, 'data'),
  LIBRARY_JS:    path.join(SITE_ROOT, 'data', 'library.js'),
  NEWS_JS:       path.join(SITE_ROOT, 'data', 'news.js'),

  BACKUPS_DIR:   path.join(APP_ROOT, 'backups'),
  UPLOADS_DIR:   path.join(APP_ROOT, 'uploads'),
  PUBLIC_DIR:    path.join(APP_ROOT, 'public'),
};

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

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
  // news/ и images/news/ создаём, если их ещё нет
  ensureDir(paths.NEWS_DIR);
  ensureDir(paths.NEWS_IMAGES_DIR);
}

module.exports = { paths, ensureDir, assertSiteRoot };