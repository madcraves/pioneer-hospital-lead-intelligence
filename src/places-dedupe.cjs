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

module.exports = { selectUnseenPlaces };
