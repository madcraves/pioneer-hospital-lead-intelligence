'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const renderer = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');

test('runs CMS and NPPES sync automatically after the initial database load', () => {
  assert.match(renderer, /refresh\(true\)[\s\S]*?\.then\(\(\) => runStartupBackgroundSync\(\)\)/);
  assert.match(renderer, /async function runStartupBackgroundSync\(\)/);
  assert.match(renderer, /await window\.pioneer\.importCms\(\)/);
  assert.match(renderer, /await window\.pioneer\.importNppes\(\)/);
});

test('keeps startup synchronization in the background and prevents manual overlap', () => {
  assert.match(renderer, /setSyncIndicator\('running', 'Automatic background sync in progress'\)/);
  assert.match(renderer, /setSyncIndicator\(syncFailed \? 'error' : 'done'/);
  assert.doesNotMatch(renderer, /Background sync started|Automatic background sync finished/);
  assert.match(renderer, /if \(busy \|\| autoSyncRunning\) return;/);
  assert.match(renderer, /autoSyncRunning = false;/);
});
