'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('src/index.html', 'utf8');
const renderer = fs.readFileSync('src/renderer.js', 'utf8');
const css = fs.readFileSync('src/styles.css', 'utf8');

test('dashboard includes live clocks for all US time zones and territories', () => {
  const zones = [
    'America/New_York','America/Chicago','America/Denver','America/Los_Angeles',
    'America/Anchorage','Pacific/Honolulu','America/Adak','America/Puerto_Rico',
    'Pacific/Pago_Pago','Pacific/Guam'
  ];
  assert.match(html, /id="usTimeZones"/);
  for (const zone of zones) {
    assert.ok(html.includes('data-clock-time="' + zone + '"'), 'missing clock for ' + zone);
    assert.ok(html.includes('data-clock-date="' + zone + '"'), 'missing date for ' + zone);
  }
  assert.match(renderer, /function updateUsTimeZones\(\)/);
  assert.match(renderer, /Intl\.DateTimeFormat/);
  assert.match(renderer, /setInterval\(updateUsTimeZones, 1000\)/);
  assert.match(css, /\.usClockGrid/);
});
