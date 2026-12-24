'use strict';

function isValidFacilityId(value) {
  const id = String(value ?? '').trim();
  // CMS CCNs and NPPES NPIs are numeric/prefixed, but other valid CMS
  // facility identifiers may contain letters and safe separators.
  return id.length > 0 && id.length <= 100 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id);
}

module.exports = { isValidFacilityId };
