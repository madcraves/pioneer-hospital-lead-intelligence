'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CMS_DATASET_PAGE, findCmsCsvUrl, parseCsv } = require('../src/cms-source.cjs');
const { normalizeCmsRow, isValidHospitalRecord } = require('../src/cms-utils.cjs');

test('CMS Hospital General Information resolves its official CSV and returns facility records', async () => {
  const headers = {
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)'
  };
  const pageResponse = await fetch(CMS_DATASET_PAGE, { headers, signal: AbortSignal.timeout(45000) });
  assert.equal(pageResponse.ok, true, `CMS dataset page returned HTTP ${pageResponse.status}`);
  const csvUrl = findCmsCsvUrl(await pageResponse.text());
  const csvResponse = await fetch(csvUrl, {
    headers: { Accept: 'text/csv,application/csv,text/plain;q=0.9,*/*;q=0.8', 'User-Agent': headers['User-Agent'] },
    signal: AbortSignal.timeout(90000)
  });
  assert.equal(csvResponse.ok, true, `CMS hospital CSV returned HTTP ${csvResponse.status}`);
  const rows = parseCsv(await csvResponse.text());
  assert.ok(rows.length > 1000, `CMS returned an unexpectedly small hospital dataset: ${rows.length} rows`);
  const normalized = rows.map(normalizeCmsRow);
  assert.ok(normalized.some(isValidHospitalRecord), 'CMS CSV rows did not normalize to valid facility ID/name/state fields. Headers: ' + Object.keys(rows[0] || {}).join(', '));
});

test('NPPES API supports state-filtered hospital organization lookup', async () => {
  const url = new URL('https://npiregistry.cms.hhs.gov/api/');
  url.searchParams.set('version', '2.1');
  url.searchParams.set('enumeration_type', 'NPI-2');
  url.searchParams.set('taxonomy_description', 'Hospital');
  url.searchParams.set('state', 'TX');
  url.searchParams.set('limit', '5');
  url.searchParams.set('skip', '0');
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `NPPES returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.results), 'NPPES response did not contain results array');
  assert.ok(payload.results.length > 0, 'NPPES returned no Texas hospital organizations for taxonomy_description=Hospital');
  assert.ok(payload.results.some(item => (item.taxonomies || []).some(t => String(t.desc || '').toLowerCase().includes('hospital'))), 'NPPES results did not contain hospital taxonomy');
});

test('NPPES API supports targeted clinic organization lookup', async () => {
  const url = new URL('https://npiregistry.cms.hhs.gov/api/');
  url.searchParams.set('version', '2.1');
  url.searchParams.set('enumeration_type', 'NPI-2');
  url.searchParams.set('taxonomy_description', 'Clinic/Center');
  url.searchParams.set('state', 'TX');
  url.searchParams.set('limit', '5');
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `NPPES clinic lookup returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.results), 'NPPES clinic response did not contain results');
  assert.ok(payload.results.some(item => item.enumeration_type === 'NPI-2' && (item.taxonomies || []).some(t => String(t.desc || '').toLowerCase().includes('clinic'))), 'No clinic organization taxonomy returned');
});

test('NPPES API supports targeted individual physician lookup', async () => {
  const url = new URL('https://npiregistry.cms.hhs.gov/api/');
  url.searchParams.set('version', '2.1');
  url.searchParams.set('enumeration_type', 'NPI-1');
  url.searchParams.set('taxonomy_description', 'Family Medicine');
  url.searchParams.set('state', 'TX');
  url.searchParams.set('limit', '5');
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `NPPES physician lookup returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.results), 'NPPES physician response did not contain results');
  assert.ok(payload.results.some(item => item.enumeration_type === 'NPI-1' && (item.taxonomies || []).some(t => String(t.desc || '').toLowerCase().includes('family medicine'))), 'No individual Family Medicine physician taxonomy returned');
});
