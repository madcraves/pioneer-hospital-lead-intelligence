'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNppesLeadRow, isValidNppesLeadRecord } = require('../src/nppes-leads.cjs');

test('captures official NPPES enumeration and last-updated dates', () => {
  const record = normalizeNppesLeadRow({
    number: '1234567890', enumeration_type: 'NPI-1',
    basic: { first_name: 'Jane', last_name: 'Datecheck', enumeration_date: '2020-04-15', last_updated: '2026-11-20' },
    addresses: [{ address_purpose: 'LOCATION', city: 'Austin', state: 'TX' }],
    taxonomies: [{ primary: true, code: '207Q00000X', desc: 'Family Medicine' }]
  }, 'TX', '2026-12-24T00:00:00.000Z');
  assert.equal(record.enumeration_date, '2020-04-15');
  assert.equal(record.npi_last_updated_date, '2026-11-20');
});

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

test('captures only explicit NPPES Sole Proprietor Yes/No values', () => {
  const base = { number: '1234567890', enumeration_type: 'NPI-1', addresses: [{ address_purpose: 'LOCATION', city: 'Austin', state: 'TX' }], taxonomies: [{ primary: true, code: '207Q00000X', desc: 'Family Medicine' }] };
  const yes = normalizeNppesLeadRow({ ...base, basic: { first_name: 'Alex', last_name: 'One', sole_proprietor: 'YES' } }, 'TX', '2026-12-24T00:00:00.000Z');
  const no = normalizeNppesLeadRow({ ...base, basic: { first_name: 'Alex', last_name: 'Two', sole_proprietor: 'NO' } }, 'TX', '2026-12-24T00:00:00.000Z');
  const unknown = normalizeNppesLeadRow({ ...base, basic: { first_name: 'Alex', last_name: 'Three' } }, 'TX', '2026-12-24T00:00:00.000Z');
  assert.equal(yes.sole_proprietor, 'YES');
  assert.equal(no.sole_proprietor, 'NO');
  assert.equal(unknown.sole_proprietor, '');
});

test('normalizes nationwide NPPES records using the returned practice state', () => {
  const record = normalizeNppesLeadRow({ number: '1234567890', enumeration_type: 'NPI-1', basic: { first_name: 'Jane', last_name: 'Nationwide' }, addresses: [{ address_purpose: 'LOCATION', city: 'Austin', state: 'TX' }], taxonomies: [{ primary: true, code: '207Q00000X', desc: 'Family Medicine' }] }, '', '2026-12-24T00:00:00.000Z');
  assert.equal(record.state, 'TX');
  assert.equal(isValidNppesLeadRecord(record), true);
});

test('rejects incomplete NPPES leads', () => {
  assert.equal(normalizeNppesLeadRow({ number: '123', basic: {}, taxonomies: [] }, 'TX', 'now'), null);
  assert.equal(isValidNppesLeadRecord(null), false);
  assert.equal(isValidNppesLeadRecord({ facility_id: 'NPI-123', facility_name: 'A', state: 'TX' }), false);
});
