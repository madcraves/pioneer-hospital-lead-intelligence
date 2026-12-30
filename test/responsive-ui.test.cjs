'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('mobile layout stays expanded when a desktop collapsed-sidebar preference is saved', () => {
  const css = read('styles.css');
  const mobile = css.slice(css.lastIndexOf('/* Mobile safeguard:'));
  assert.match(mobile, /@media\(max-width:760px\)/);
  assert.match(mobile, /body\.sidebar-collapsed \.sidebar\{[^}]*width:auto/);
  assert.match(mobile, /body\.sidebar-collapsed main\{margin:0/);
  assert.match(mobile, /body\.sidebar-collapsed \.navLabel\{display:inline!important\}/);
  assert.match(mobile, /body\.sidebar-collapsed \.brandText\{display:block!important/);
  assert.match(mobile, /\.sidebarToggle\{display:none!important\}/, 'mobile navigation should not show a desktop collapse control');
});

test('form controls do not use invalid font shorthand declarations', () => {
  const css = read('styles.css');
  assert.doesNotMatch(css, /font\s*:\s*[^;{}]*\b\d+(?:\.\d+)?px\s+inherit\s*;/);
});

test('main UI document exposes a page title and named navigation landmarks', () => {
  const html = read('index.html');
  assert.ok(html.includes('<h1 class="srOnly">Pioneer Billing Lead Intelligence</h1>'));
  assert.match(html, /<nav aria-label="Primary navigation">/);
  assert.match(html, /<aside class="sidebar" aria-label="Application sidebar">/);
});

test('navigation marks the selected view for assistive technology', () => {
  const renderer = read('renderer.js');
  assert.match(renderer, /setAttribute\('aria-current', 'page'\)/);
  assert.match(renderer, /removeAttribute\('aria-current'\)/);
});

test('main UI document has unique element IDs', () => {
  const html = read('index.html');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size, 'index.html must not contain duplicate IDs');
});
