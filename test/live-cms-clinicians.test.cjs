'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchCmsCliniciansPage, normalizeCmsClinicianRow, isValidCmsClinicianRecord } = require('../src/cms-clinicians-source.cjs');

test('CMS Doctors and Clinicians API returns Texas physician records', async () => {
  const result = await fetchCmsCliniciansPage({ state: 'TX', size: 5 });
  assert.ok(Array.isArray(result.rows), 'CMS API did not return a data array');
  assert.ok(result.rows.length > 0, 'CMS API returned no Texas clinicians');
  const records = result.rows.map(row => normalizeCmsClinicianRow(row)).filter(isValidCmsClinicianRecord);
  assert.ok(records.length > 0, 'CMS clinician fields did not normalize. Fields: ' + Object.keys(result.rows[0] || {}).join(', '));
  assert.ok(records.some(record => record.state === 'TX'), 'CMS clinician records were not filtered to Texas');
});
