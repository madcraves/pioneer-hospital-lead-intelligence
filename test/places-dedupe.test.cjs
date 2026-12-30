'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectUnseenPlaces, dedupeSavedPlaces } = require('../src/places-dedupe.cjs');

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

test('Saved Places removes same business saved under different Google Place IDs', () => {
  const result = dedupeSavedPlaces([
    { id: 'place_00000001', name: 'Northside Family Clinic', address: '100 Main St, Austin, TX', phone: '(512) 555-0100' },
    { id: 'place_00000002', name: 'NORTHSIDE FAMILY CLINIC', address: '100 Main St Austin TX', phone: '5125550100' },
    { id: 'place_00000003', name: 'Southside Medical', address: '200 Main St, Austin, TX', phone: '5125550200' }
  ]);
  assert.deepEqual(result.uniquePlaces.map(place => place.id), ['place_00000001', 'place_00000003']);
  assert.deepEqual(result.duplicateIds, ['place_00000002']);
});

test('Saved Places uses phone with business name when address is unavailable', () => {
  const result = dedupeSavedPlaces([
    { id: 'place_00000001', name: 'Central Clinic', address: '', phone: '+1 (512) 555-0100' },
    { id: 'place_00000002', name: 'Central Clinic', address: '', phone: '5125550100' }
  ]);
  assert.equal(result.uniquePlaces.length, 1);
  assert.deepEqual(result.duplicateIds, ['place_00000002']);
});

test('Saved Places does not merge different businesses at different addresses', () => {
  const result = dedupeSavedPlaces([
    { id: 'place_00000001', name: 'Family Clinic', address: '10 Oak St' },
    { id: 'place_00000002', name: 'Family Clinic', address: '20 Oak St' }
  ]);
  assert.equal(result.uniquePlaces.length, 2);
});
