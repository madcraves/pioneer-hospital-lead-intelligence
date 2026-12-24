'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('all desktop runtime JavaScript files parse without syntax errors', () => {
  const sourceDir = path.join(__dirname, '..', 'src');
  for (const file of ['main.cjs','preload.cjs','renderer.js','cms-source.cjs','cms-utils.cjs','database-safety.cjs','places-dedupe.cjs','nppes-leads.cjs','mailbox-service.cjs','record-id.cjs']) {
    const filePath = path.join(sourceDir, file);
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(filePath, 'utf8'), { filename: filePath }), file + ' must parse');
  }
});
