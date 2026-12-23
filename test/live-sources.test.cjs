'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('CMS Hospital General Information endpoint returns facility records', async () => {
  const url = new URL('https://data.cms.gov/data-api/v1/dataset/xubh-q36u/data');
  url.searchParams.set('size', '2');
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `CMS returned HTTP ${response.status}`);
  const payload = await response.json();
  const rows = Array.isArray(payload) ? payload : (payload.data || payload.results || payload.rows || []);
  assert.ok(Array.isArray(rows) && rows.length > 0, 'CMS response did not contain rows');
  const row = rows[0];
  assert.ok(row.facility_id || row['Facility ID'], 'CMS response did not include a facility ID');
  assert.ok(row.facility_name || row['Facility Name'], 'CMS response did not include a facility name');
});

test('NPPES API supports state-filtered hospital organization lookup', async () => {
  const url = new URL('https://npiregistry.cms.hhs.gov/api/');
  url.searchParams.set('version', '2.1');
  url.searchParams.set('enumeration_type', 'NPI-2');
  url.searchParams.set('taxonomy_description', 'Hospital');
  url.searchParams.set('state', 'TX');
  url.searchParams.set('limit', '5');
  url.searchParams.set('skip', '0');
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `NPPES returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.results), 'NPPES response did not contain results array');
  assert.ok(payload.results.length > 0, 'NPPES returned no Texas hospital organizations for taxonomy_description=Hospital');
  assert.ok(payload.results.some(item => (item.taxonomies || []).some(t => String(t.desc || '').toLowerCase().includes('hospital'))), 'NPPES results did not contain hospital taxonomy');
});
