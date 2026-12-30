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
function normalizeNppesRow(item, fallbackState, importedAt) {
  const taxonomies = Array.isArray(item?.taxonomies) ? item.taxonomies : [];
  const taxonomy = taxonomies.find(t => t.primary && String(t.desc || '').toLowerCase().includes('hospital'))
    || taxonomies.find(t => String(t.desc || '').toLowerCase().includes('hospital'));
  const addresses = Array.isArray(item?.addresses) ? item.addresses : [];
  const address = addresses.find(a => a.address_purpose === 'LOCATION') || addresses[0] || {};
  const npi = String(item?.number || '');
  const name = String(item?.basic?.organization_name || '').trim();
  if (!/^\d{10}$/.test(npi) || !name || !taxonomy) return null;
  return {
    facility_id: `NPI-${npi}`, facility_name: name,
    address: [address.address_1, address.address_2].filter(Boolean).join(', '),
    city: address.city || '', state: address.state || fallbackState || '',
    zip_code: String(address.postal_code || '').slice(0, 10),
    county: '', phone: address.telephone_number || '',
    hospital_type: taxonomy.desc || 'Hospital', ownership: '', rating: '', website: '',
    enumeration_date: String(item?.basic?.enumeration_date || ''),
    npi_last_updated_date: String(item?.basic?.last_updated || ''),
    source_updated_at: importedAt
  };
}
function isValidNppesHospitalRecord(record) {
  return Boolean(record && /^NPI-\d{10}$/.test(record.facility_id || '')
    && record.facility_name && /^[A-Z]{2}$/.test(record.state || ''));
}
module.exports = { pick, normalizeCmsRow, extractRows, isValidHospitalRecord, normalizeNppesRow, isValidNppesHospitalRecord };
