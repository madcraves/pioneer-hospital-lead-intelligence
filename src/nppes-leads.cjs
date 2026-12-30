'use strict';

function normalizeNppesLeadRow(item, fallbackState, importedAt) {
  const taxonomies = Array.isArray(item?.taxonomies) ? item.taxonomies : [];
  const taxonomy = taxonomies.find(t => t.primary) || taxonomies[0] || {};
  const addresses = Array.isArray(item?.addresses) ? item.addresses : [];
  const address = addresses.find(a => a.address_purpose === 'LOCATION') || addresses.find(a => a.address_purpose === 'PRIMARY') || addresses[0] || {};
  const npi = String(item?.number || '');
  const individual = item?.enumeration_type === 'NPI-1' || (!item?.basic?.organization_name && item?.basic?.last_name);
  const basic = item?.basic || {};
  const name = individual
    ? [basic.name_prefix, basic.first_name, basic.middle_name, basic.last_name, basic.name_suffix].filter(Boolean).join(' ').trim() + (basic.credential ? ', ' + String(basic.credential).trim() : '')
    : String(basic.organization_name || '').trim();
  if (!/^\d{10}$/.test(npi) || !name || !taxonomy.desc) return null;
  return {
    facility_id: `NPI-${npi}`,
    facility_name: name,
    address: [address.address_1, address.address_2].filter(Boolean).join(', '),
    city: address.city || '',
    state: address.state || fallbackState || '',
    zip_code: String(address.postal_code || '').slice(0, 10),
    county: '',
    phone: address.telephone_number || '',
    hospital_type: String(taxonomy.desc || (individual ? 'Physician' : 'Healthcare Organization')),
    taxonomy_code: String(taxonomy.code || ''),
    sole_proprietor: String(basic.sole_proprietor || '').trim().toUpperCase() === 'YES' ? 'YES' : (String(basic.sole_proprietor || '').trim().toUpperCase() === 'NO' ? 'NO' : ''),
    ownership: individual ? 'NPI-1' : 'NPI-2',
    rating: '',
    website: '',
    enumeration_date: String(basic.enumeration_date || ''),
    npi_last_updated_date: String(basic.last_updated || ''),
    source_updated_at: importedAt
  };
}

function isValidNppesLeadRecord(record) {
  return Boolean(record && /^NPI-\d{10}$/.test(record.facility_id || '')
    && record.facility_name && /^[A-Z]{2}$/.test(record.state || ''));
}

module.exports = { normalizeNppesLeadRow, isValidNppesLeadRecord };
