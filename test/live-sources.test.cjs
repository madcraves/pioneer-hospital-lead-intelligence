'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('CMS Hospital General Information metadata resolves the current datastore and returns facility records', async () => {
  const metadataUrl = 'https://data.cms.gov/provider-data/api/1/metastore/schemas/dataset/items/xubh-q36u?show-reference-ids';
  const metadataResponse = await fetch(metadataUrl, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(25000) });
  assert.equal(metadataResponse.ok, true, `CMS metadata returned HTTP ${metadataResponse.status}`);
  const metadata = await metadataResponse.json();
  const distribution = (metadata.distribution || []).find(item => item?.identifier || item?.['@id']);
  const distributionId = distribution?.identifier || distribution?.['@id'];
  assert.ok(distributionId, 'CMS metadata did not include a datastore distribution ID');

  const url = new URL(`https://data.cms.gov/provider-data/api/1/datastore/query/${encodeURIComponent(distributionId)}`);
  url.searchParams.set('limit', '2');
  url.searchParams.set('offset', '0');
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `CMS datastore returned HTTP ${response.status}`);
  const payload = await response.json();
  const rows = Array.isArray(payload) ? payload : (payload.results || payload.data || payload.rows || []);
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
  const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(25000) });
  assert.equal(response.ok, true, `NPPES returned HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(Array.isArray(payload.results), 'NPPES response did not contain results array');
  assert.ok(payload.results.length > 0, 'NPPES returned no Texas hospital organizations for taxonomy_description=Hospital');
  assert.ok(payload.results.some(item => (item.taxonomies || []).some(t => String(t.desc || '').toLowerCase().includes('hospital'))), 'NPPES results did not contain hospital taxonomy');
});
