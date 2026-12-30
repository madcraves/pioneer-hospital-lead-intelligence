'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pick, normalizeCmsRow, extractRows, isValidHospitalRecord, normalizeNppesRow, isValidNppesHospitalRecord } = require('../src/cms-utils.cjs');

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

test('normalizes an NPPES hospital organization and primary practice address', () => {
  const record = normalizeNppesRow({
    number: '1234567890',
    basic: { organization_name: 'Example Regional Hospital' },
    addresses: [
      { address_purpose: 'LOCATION', address_1: '10 Hospital Way', city: 'Austin', state: 'TX', postal_code: '78701', telephone_number: '5125550100' },
      { address_purpose: 'MAILING', address_1: 'PO Box 1', city: 'Austin', state: 'TX' }
    ],
    taxonomies: [
      { primary: true, desc: 'General Acute Care Hospital' }
    ]
  }, 'TX', '2026-12-23T00:00:00.000Z');
  assert.equal(record.facility_id, 'NPI-1234567890');
  assert.equal(record.facility_name, 'Example Regional Hospital');
  assert.equal(record.address, '10 Hospital Way');
  assert.equal(record.hospital_type, 'General Acute Care Hospital');
  assert.equal(record.enumeration_date, '');
  assert.equal(record.npi_last_updated_date, '');
  assert.equal(isValidNppesHospitalRecord(record), true);
});

test('does not classify non-hospital NPPES organizations as hospitals', () => {
  const record = normalizeNppesRow({
    number: '1234567890', basic: { organization_name: 'Example Clinic' },
    addresses: [{ address_purpose: 'LOCATION', state: 'TX' }],
    taxonomies: [{ primary: true, desc: 'Clinic/Center' }]
  }, 'TX', '2026-12-23T00:00:00.000Z');
  assert.equal(record, null);
});

test('rejects malformed NPPES records', () => {
  assert.equal(isValidNppesHospitalRecord(null), false);
  assert.equal(isValidNppesHospitalRecord({ facility_id: 'NPI-123', facility_name: 'A', state: 'TX' }), false);
});
