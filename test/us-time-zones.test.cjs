'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('src/index.html', 'utf8');
const renderer = fs.readFileSync('src/renderer.js', 'utf8');
const css = fs.readFileSync('src/styles.css', 'utf8');

test('dashboard shows only local, Pacific, Mountain, Central and Eastern live clocks', () => {
  const zones = ['local','America/Los_Angeles','America/Denver','America/Chicago','America/New_York'];
  assert.match(html, /id="usTimeZones"/);
  assert.match(html, /Time Zone Map/);
  assert.match(html, /Scheduling across time zones made easy/);
  for (const zone of zones) {
    assert.ok(html.includes('data-clock-time="' + zone + '"'), 'missing clock for ' + zone);
    assert.ok(html.includes('data-clock-date="' + zone + '"'), 'missing date for ' + zone);
  }
  assert.equal((html.match(/data-clock-time=/g) || []).length, 5, 'should show exactly five clocks');
  assert.match(renderer, /function updateUsTimeZones\(\)/);
  assert.match(renderer, /Intl\.DateTimeFormat/);
  assert.match(renderer, /resolvedOptions\(\)\.timeZone/);
  assert.match(renderer, /setInterval\(updateUsTimeZones, 30000\)/);
  assert.match(css, /\.usClockGrid/);
});

test('lead rows and CRM cards show live location-specific time zones',()=>{assert.match(renderer,/US_STATE_TIME_ZONES/);assert.match(renderer,/function leadTimeZone\(city, state\)/);assert.match(renderer,/function leadLocationTime\(city, state\)/);assert.match(renderer,/data-lead-zone/);assert.match(renderer,/updateLeadLocalTimes/);assert.match(renderer,/leadLocationTime\(r\.city, r\.state\)/);assert.match(renderer,/leadLocationTime\(row\.city, row\.state\)/);assert.match(renderer,/leadLocationTime\(lead\.city, lead\.state\)/);});


test('dashboard clock panel and sidebar can collapse and expand with preferences', () => {
  assert.match(html, /id="toggleClockPanel"/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /id="sidebarToggle"/);
  assert.match(html, /class="navIcon"/);
  assert.match(html, /class="navLabel"/);
  assert.match(renderer, /function applySidebarCollapsed\(collapsed\)/);
  assert.match(renderer, /function applyClockCollapsed\(collapsed\)/);
  assert.match(renderer, /pioneer\.sidebarCollapsed/);
  assert.match(renderer, /pioneer\.clockCollapsed/);
  assert.match(css, /body\.sidebar-collapsed \.sidebar/);
  assert.match(css, /body\.sidebar-collapsed \.navIcon/);
  assert.match(css, /\.usClockPanel\.clock-collapsed \.usClockGrid/);
});


test('Healthcare Leads overview metrics can collapse and expand with a saved preference', () => {
  assert.match(html, /id="dashboardStats"/);
  assert.match(html, /Healthcare Leads Overview/);
  assert.match(html, /id="dashboardStatsGrid"/);
  assert.match(html, /id="toggleDashboardStats"[^>]*aria-expanded="true"/);
  for (const metric of ['total','states','lastImport','highPotential','followUpsToday']) assert.ok(html.includes('id="' + metric + '"'), 'missing dashboard metric ' + metric);
  assert.match(renderer, /function applyDashboardStatsCollapsed\(collapsed\)/);
  assert.match(renderer, /pioneer\.dashboardStatsCollapsed/);
  assert.match(renderer, /toggleDashboardStats.*applyDashboardStatsCollapsed/);
  assert.match(css, /\.dashboardStatsPanel\.stats-collapsed \.statsGrid\{display:none\}/);
});

test('dashboard renders every US state as a keyboard-accessible, time-zone-colored map region', () => {
  const codes = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
  assert.match(html,/id="usMapMount"/);
  assert.match(html,/id="usMapDetails"/);
  for (const code of codes) assert.match(html,new RegExp('data-state="'+code+'"'));
  assert.equal((html.match(/data-state="[A-Z]{2}"/g)||[]).length,51,'50 states plus DC should be interactive');
  assert.match(renderer,/function initializeUsStateMap\(\)/);
  assert.match(renderer,/document\.createElementNS\('http:\/\/www\.w3\.org\/2000\/svg','text'\)/);
  assert.match(renderer,/class','usStateLabel'/);
  assert.match(renderer,/function updateUsMapDetails\(code\)/);
  assert.match(renderer,/function formatUsStateClock\(code\)/);
  assert.match(renderer,/US_TIME_ZONE_COLORS/);
  assert.match(renderer,/US_SPLIT_TIME_ZONE_NOTES/);
  assert.match(renderer,/Intl\.DateTimeFormat\('en-US',\{timeZone:zone/);
  assert.match(css,/\.usStateSvg \.us-map-state:hover/);
  assert.match(css,/\.usMapLayout/);
});

test('interactive state map SVG is well-formed at the root namespace level', () => {
  const root = html.match(/<svg[^>]*class="usStateSvg"[^>]*>/)?.[0] || '';
  assert.ok(root);
  assert.equal((root.match(/xmlns=/g)||[]).length,1,'SVG root must declare its namespace exactly once');
  assert.match(root,/viewBox="174 100 959 593"/);
  assert.equal((html.match(/class="us-map-state"/g)||[]).length,51,'50 state shapes plus DC must be interactive');
});

test('time-zone section collapse controls both clock cards and the US map together', () => {
  assert.match(html,/id="usTimeZones"[^>]*class="usClockPanel"/);
  assert.match(html,/id="toggleClockPanel"[^>]*aria-expanded="true"/);
  assert.match(html,/class="usMapLayout"/);
  assert.match(css,/\.usClockPanel\.clock-collapsed \.usClockGrid,[\s\S]*?\.usClockPanel\.clock-collapsed \.usMapLayout\{display:none\}/);
  assert.match(renderer,/function applyClockCollapsed\(collapsed\)/);
  assert.match(renderer,/panel\.classList\.toggle\('clock-collapsed', collapsed\)/);
  assert.match(renderer,/setCollapsedPreference\('pioneer\.clockCollapsed', collapsed\)/);
});
