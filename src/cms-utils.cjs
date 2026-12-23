'use strict';
function pick(row, keys) {
  const normalized = new Map(Object.entries(row || {}).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ''), value]));
  for (const key of keys) {
    const value = normalized.get(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
    if (value !== null && value !== undefined && String(value).trim() !== '') return String(value).trim();
  }
  return '';
}
function normalizeCmsRow(row) {
  return {
    facility_id: pick(row, ['Facility ID','CCN','provider_id','facility_id']),
    facility_name: pick(row, ['Facility Name','facility_name','hospital_name']),
    address: pick(row, ['Address','address']),
    city: pick(row, ['City/Town','CityTown','city']),
    state: pick(row, ['State','state']),
    zip_code: pick(row, ['ZIP Code','zip_code','zip']),
    county: pick(row, ['County/Parish','CountyParish','county']),
    phone: pick(row, ['Telephone Number','telephone_number','phone']),
    hospital_type: pick(row, ['Hospital Type','hospital_type']),
    ownership: pick(row, ['Hospital Ownership','hospital_ownership','ownership']),
    rating: pick(row, ['Hospital overall rating','Overall Rating','overall_rating']),
    website: pick(row, ['Website','website'])
  };
}
function extractRows(payload) {
  if (Array.isArray(payload)) return payload;
  for (const key of ['data','results','result','rows','records']) if (Array.isArray(payload?.[key])) return payload[key];
  return [];
}
function isValidHospitalRecord(record) {
  return Boolean(record?.facility_id && record?.facility_name && /^[A-Z]{2}$/.test(record.state || ''));
}
module.exports = { pick, normalizeCmsRow, extractRows, isValidHospitalRecord };
