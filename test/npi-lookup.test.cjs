'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNpiLookupResult, lookupNpi } = require('../src/npi-lookup.cjs');

const fixture = {
  number: '1234567890', enumeration_type: 'NPI-1',
  basic: { first_name: 'Jane', middle_name: 'A', last_name: 'Smith', credential: 'MD', status: 'A', enumeration_date: '2010-01-01', last_updated: '2025-01-01' },
  addresses: [{ address_purpose: 'LOCATION', address_1: '1 Clinic Way', city: 'Austin', state: 'TX', postal_code: '78701', telephone_number: '5125550100' }],
  taxonomies: [{ code: '207Q00000X', desc: 'Family Medicine', primary: true, license: 'A123', state: 'TX' }]
};

test('normalizes an individual NPI with addresses, phone and taxonomy', () => {
  const record = normalizeNpiLookupResult(fixture);
  assert.equal(record.npi, '1234567890');
  assert.equal(record.name, 'Jane A Smith');
  assert.equal(record.credential, 'MD');
  assert.equal(record.addresses[0].phone, '5125550100');
  assert.equal(record.taxonomies[0].description, 'Family Medicine');
  assert.equal(record.status, 'A');
});

test('lookup validates NPI and fetches the exact registry record', async () => {
  let requested;
  const record = await lookupNpi('123-456-7890', async url => {
    requested = new URL(url);
    return { ok: true, json: async () => ({ results: [fixture] }) };
  });
  assert.equal(requested.searchParams.get('number'), '1234567890');
  assert.equal(record.npi, '1234567890');
  await assert.rejects(() => lookupNpi('12345', async () => { throw new Error('should not fetch'); }), /10-digit/);
});

test('reports an empty registry result clearly', async () => {
  await assert.rejects(() => lookupNpi('1234567890', async () => ({ ok: true, json: async () => ({ results: [] }) })), /No NPI record/);
});
