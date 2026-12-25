'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('dedicated NPI lookup view is connected to the official NPPES API', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const preload = read('preload.cjs');
  const main = read('main.cjs');
  assert.match(html, /data-view="npiLookup"/);
  assert.match(html, /id="npiLookupInput"/);
  assert.match(html, /id="npiLookupResults"/);
  assert.match(renderer, /window\.pioneer\.lookupNpi/);
  assert.match(preload, /lookupNpi: input => ipcRenderer\.invoke\('npi:lookup', input\)/);
  assert.match(main, /ipcMain\.handle\('npi:lookup'[\s\S]*?lookupNpiRecord/);
});
