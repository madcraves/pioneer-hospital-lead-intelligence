'use strict';

const NPPES_API = 'https://npiregistry.cms.hhs.gov/api/';

function normalizeNpiLookupResult(item) {
  if (!item || typeof item !== 'object') return null;
  const npi = String(item.number || '').trim();
  if (!/^\d{10}$/.test(npi)) return null;
  const basic = item.basic || {};
  const individual = item.enumeration_type === 'NPI-1';
  const providerName = individual
    ? [basic.name_prefix, basic.first_name, basic.middle_name, basic.last_name, basic.name_suffix].filter(Boolean).join(' ').trim()
    : String(basic.organization_name || '').trim();
  const addresses = (Array.isArray(item.addresses) ? item.addresses : []).map(address => ({
    purpose: String(address.address_purpose || ''),
    type: String(address.address_type || ''),
    address1: String(address.address_1 || ''),
    address2: String(address.address_2 || ''),
    city: String(address.city || ''),
    state: String(address.state || ''),
    postalCode: String(address.postal_code || ''),
    country: String(address.country_name || address.country_code || ''),
    phone: String(address.telephone_number || ''),
    fax: String(address.fax_number || '')
  }));
  const taxonomies = (Array.isArray(item.taxonomies) ? item.taxonomies : []).map(taxonomy => ({
    code: String(taxonomy.code || ''),
    description: String(taxonomy.desc || ''),
    specialty: String(taxonomy.desc || 'Specialty not reported'),
    primary: Boolean(taxonomy.primary),
    license: String(taxonomy.license || ''),
    state: String(taxonomy.state || '')
  }));
  const identifiers = (Array.isArray(item.identifiers) ? item.identifiers : []).map(identifier => ({
    identifier: String(identifier.identifier || ''),
    type: String(identifier.code || ''),
    issuer: String(identifier.issuer || ''),
    state: String(identifier.state || '')
  }));
  return {
    npi,
    enumerationType: String(item.enumeration_type || ''),
    providerType: individual ? 'Individual provider' : 'Organization',
    name: providerName || 'Name not reported',
    credential: String(basic.credential || ''),
    gender: String(basic.gender || ''),
    soleProprietor: String(basic.sole_proprietor || ''),
    status: String(basic.status || ''),
    enumerationDate: String(basic.enumeration_date || ''),
    lastUpdated: String(basic.last_updated || ''),
    certificationDate: String(basic.certification_date || ''),
    authorizedOfficial: [basic.authorized_official_first_name, basic.authorized_official_middle_name, basic.authorized_official_last_name].filter(Boolean).join(' '),
    authorizedOfficialTitle: String(basic.authorized_official_title_or_position || ''),
    authorizedOfficialPhone: String(basic.authorized_official_telephone_number || ''),
    addresses,
    taxonomies,
    identifiers
  };
}

async function lookupNpi(npi, fetchImpl = fetch) {
  const normalized = String(npi || '').replace(/\D/g, '');
  if (!/^\d{10}$/.test(normalized)) throw new Error('Enter a valid 10-digit NPI number.');
  const url = new URL(NPPES_API);
  url.searchParams.set('version', '2.1');
  url.searchParams.set('number', normalized);
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/1.0 (+https://pioneerbilling.com)' },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`NPPES Registry returned HTTP ${response.status}. Please try again.`);
  const payload = await response.json();
  const results = Array.isArray(payload.results) ? payload.results : [];
  if (!results.length) throw new Error('No NPI record was found. Check the number and try again.');
  const record = normalizeNpiLookupResult(results[0]);
  if (!record) throw new Error('The registry returned an invalid NPI record.');
  return record;
}

module.exports = { NPPES_API, normalizeNpiLookupResult, lookupNpi };
