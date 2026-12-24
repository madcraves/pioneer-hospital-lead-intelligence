'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidFacilityId } = require('../src/record-id.cjs');

test('accepts CMS and NPPES facility identifiers', () => {
  for (const id of ['123456', 'NPI-1234567890', 'ABC-12345', 'CMS.12345', 'A_123:45']) {
    assert.equal(isValidFacilityId(id), true, id);
  }
});

test('rejects empty, oversized, and unsafe identifiers', () => {
  for (const id of ['', '   ', '../12345', 'id with spaces', 'x'.repeat(101), ';DROP TABLE hospitals']) {
    assert.equal(isValidFacilityId(id), false, String(id));
  }
});
