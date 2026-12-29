'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNppesLeadRow, isValidNppesLeadRecord } = require('../src/nppes-leads.cjs');

test('normalizes an individual physician and practice phone from NPPES', () => {
  const record = normalizeNppesLeadRow({
    number: '1234567890', enumeration_type: 'NPI-1',
    basic: { first_name: 'Jane', middle_name: 'A', last_name: 'Smith', credential: 'MD' },
    addresses: [{ address_purpose: 'LOCATION', address_1: '1 Clinic Way', city: 'Austin', state: 'TX', postal_code: '78701', telephone_number: '5125550100' }],
    taxonomies: [{ primary: true, code: '207Q00000X', desc: 'Family Medicine' }]
  }, 'TX', '2026-12-24T00:00:00.000Z');
  assert.equal(record.facility_id, 'NPI-1234567890');
  assert.equal(record.facility_name, 'Jane A Smith, MD');
  assert.equal(record.ownership, 'NPI-1');
  assert.equal(record.phone, '5125550100');
  assert.equal(record.hospital_type, 'Family Medicine');
  assert.equal(record.taxonomy_code, '207Q00000X');
  assert.equal(isValidNppesLeadRecord(record), true);
});

test('normalizes a clinic organization and practice phone from NPPES', () => {
  const record = normalizeNppesLeadRow({
    number: '1234567890', enumeration_type: 'NPI-2',
    basic: { organization_name: 'Austin Family Clinic' },
    addresses: [{ address_purpose: 'LOCATION', city: 'Austin', state: 'TX', telephone_number: '5125550101' }],
    taxonomies: [{ primary: true, code: '261Q00000X', desc: 'Clinic/Center' }]
  }, 'TX', '2026-12-24T00:00:00.000Z');
  assert.equal(record.facility_name, 'Austin Family Clinic');
  assert.equal(record.ownership, 'NPI-2');
  assert.equal(record.taxonomy_code, '261Q00000X');
  assert.equal(record.phone, '5125550101');
  assert.equal(isValidNppesLeadRecord(record), true);
});

test('rejects incomplete NPPES leads', () => {
  assert.equal(normalizeNppesLeadRow({ number: '123', basic: {}, taxonomies: [] }, 'TX', 'now'), null);
  assert.equal(isValidNppesLeadRecord(null), false);
  assert.equal(isValidNppesLeadRecord({ facility_id: 'NPI-123', facility_name: 'A', state: 'TX' }), false);
});
