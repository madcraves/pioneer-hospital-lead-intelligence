'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('Google Maps results expose calling, email discovery and saved-place actions', () => {
  const html = read('index.html'); const renderer = read('renderer.js'); const main = read('main.cjs'); const preload = read('preload.cjs');
  assert.match(html, /id="showSavedPlacesBtn"/);
  assert.match(html, /id="savedPlacesResults"/);
  assert.match(renderer, /const MAPS_RESULTS_PER_PAGE = 200/);
  assert.match(renderer, /places.length < MAPS_RESULTS_PER_PAGE/);
  assert.match(renderer, /Next 200 results/);
  for (const selector of ['.callPlace', '.findPlaceEmail', '.savePlace', '.mapOpen']) assert.ok(renderer.includes(selector), 'Maps UI should include ' + selector);
  for (const channel of ['places:set-saved', 'places:list-saved', 'places:discover-emails']) assert.ok(main.includes(channel), 'Main process should implement ' + channel);
  for (const method of ['setPlaceSaved', 'listSavedPlaces', 'discoverPlaceEmails']) assert.ok(preload.includes(method), 'Preload should expose ' + method);
  assert.match(main, /CREATE TABLE IF NOT EXISTS google_saved_places\s*\(\s*place_id TEXT PRIMARY KEY/);
  assert.match(main, /X-Goog-FieldMask': 'id,displayName,formattedAddress/);
  assert.match(main, /const emails = \[\.\.\.found\]\.slice\(0, 30\);[\s\S]*?for \(const email of emails\) saveEmailLead\(\{email, name:input\?\.name, organization:input\?\.name, phone:input\?\.phone, address:input\?\.address, city:input\?\.city, state:input\?\.state, website:start\.origin, mapsUrl:input\?\.mapsUrl, placeId:input\?\.placeId, source:'Google Maps public website email discovery',sourceUrl\}\);[\s\S]*?return \{ emails, pagesChecked: visited\.size, sourceUrl \};/);
});
