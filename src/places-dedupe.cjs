'use strict';

function selectUnseenPlaces(places, existingIds) {
  const seen = new Set(existingIds);
  const freshPlaces = [];
  let duplicateCount = 0;
  for (const place of places) {
    if (!place || typeof place.id !== 'string' || !place.id) continue;
    if (seen.has(place.id)) {
      duplicateCount++;
      continue;
    }
    seen.add(place.id);
    freshPlaces.push(place);
  }
  return { freshPlaces, duplicateCount };
}

function savedPlaceIdentity(place) {
  const normalize = value => String(value || '').normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]/g, '');
  const name = normalize(place?.name);
  const address = normalize(place?.address);
  let phone = String(place?.phone || '').replace(/\D/g, '');
  if (phone.length === 11 && phone.startsWith('1')) phone = phone.slice(1);
  if (name && address) return 'name-address:' + name + '|' + address;
  if (name && phone.length >= 7) return 'name-phone:' + name + '|' + phone;
  return 'place-id:' + String(place?.id || '');
}

function dedupeSavedPlaces(places) {
  const seen = new Set();
  const uniquePlaces = [];
  const duplicateIds = [];
  for (const place of places || []) {
    const identity = savedPlaceIdentity(place);
    if (seen.has(identity)) {
      if (place?.id) duplicateIds.push(place.id);
      continue;
    }
    seen.add(identity);
    uniquePlaces.push(place);
  }
  return { uniquePlaces, duplicateIds };
}

module.exports = { selectUnseenPlaces, dedupeSavedPlaces };
