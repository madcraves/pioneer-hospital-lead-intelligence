'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('downloaded desktop updates install and restart automatically without a click', () => {
  const main = read('main.cjs');
  const renderer = read('renderer.js');
  const html = read('index.html');
  assert.match(main, /autoUpdater\.on\('update-downloaded'[\s\S]*?setTimeout\([\s\S]*?autoUpdater\.quitAndInstall\(false, true\)[\s\S]*?\}, 10000\)/);
  assert.match(renderer, /update\.status === 'downloaded'[\s\S]*?Restarting automatically[\s\S]*?showUpdateModal\(\)/);
  assert.doesNotMatch(html, /Restart & install(?: update)?/);
  assert.match(html, /id="installUpdateBtn"[^>]*class="primary hidden"/);
});
