'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pick, normalizeCmsRow, extractRows, isValidHospitalRecord } = require('../src/cms-utils.cjs');

test('pick matches CMS field names independent of punctuation and case', () => {
  assert.equal(pick({ 'City/Town': 'Austin' }, ['citytown']), 'Austin');
});

test('normalizes a CMS hospital row', () => {
  const record = normalizeCmsRow({
    'Facility ID': '450123', 'Facility Name': 'Example Medical Center', Address: '100 Main St',
    'City/Town': 'Austin', State: 'TX', 'ZIP Code': '78701', 'Telephone Number': '5125550100',
    'Hospital Type': 'Acute Care Hospitals', 'Hospital Ownership': 'Voluntary non-profit - Private'
  });
  assert.equal(record.facility_id, '450123');
  assert.equal(record.facility_name, 'Example Medical Center');
  assert.equal(record.city, 'Austin');
  assert.equal(record.state, 'TX');
  assert.equal(isValidHospitalRecord(record), true);
});

test('rejects records without a CMS facility id, name, or two-letter state', () => {
  assert.equal(isValidHospitalRecord({ facility_id: '', facility_name: 'A', state: 'TX' }), false);
  assert.equal(isValidHospitalRecord({ facility_id: '1', facility_name: '', state: 'TX' }), false);
  assert.equal(isValidHospitalRecord({ facility_id: '1', facility_name: 'A', state: 'Texas' }), false);
});

test('extracts array payloads and common CMS response envelopes', () => {
  const rows = [{ id: 1 }];
  assert.deepEqual(extractRows(rows), rows);
  assert.deepEqual(extractRows({ data: rows }), rows);
  assert.deepEqual(extractRows({ results: rows }), rows);
  assert.deepEqual(extractRows({ unexpected: rows }), []);
});
