'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectUnseenPlaces } = require('../src/places-dedupe.cjs');

test('previously captured Google Place IDs are filtered and counted', () => {
  const places = [{ id: 'place_00000001' }, { id: 'place_00000002' }, { id: 'place_00000003' }];
  const result = selectUnseenPlaces(places, ['place_00000001', 'place_00000003']);
  assert.deepEqual(result.freshPlaces, [{ id: 'place_00000002' }]);
  assert.equal(result.duplicateCount, 2);
});

test('duplicate IDs within one API response are only returned once', () => {
  const places = [{ id: 'place_00000001' }, { id: 'place_00000001' }, { id: 'place_00000002' }];
  const result = selectUnseenPlaces(places, []);
  assert.deepEqual(result.freshPlaces, [{ id: 'place_00000001' }, { id: 'place_00000002' }]);
  assert.equal(result.duplicateCount, 1);
});

test('empty and invalid place results are ignored', () => {
  const result = selectUnseenPlaces([null, {}, { id: '' }, { id: 'place_00000001' }], []);
  assert.deepEqual(result.freshPlaces, [{ id: 'place_00000001' }]);
  assert.equal(result.duplicateCount, 0);
});
