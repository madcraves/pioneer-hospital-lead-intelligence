'use strict';

const CMS_CLINICIANS_DATASET_ID = 'mj5m-pzi6';
const CMS_CLINICIANS_API = 'https://data.cms.gov/provider-data/api/1/datastore/query';

function buildCmsCliniciansUrl({ state, specialty = '', offset = 0, size = 2000 } = {}) {
  const code = String(state || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new Error('Choose a valid US state or DC.');
  const limit = Math.max(1, Math.min(2000, Math.trunc(Number(size) || 2000)));
  const skip = Math.max(0, Math.trunc(Number(offset) || 0));
  const url = new URL(`${CMS_CLINICIANS_API}/${CMS_CLINICIANS_DATASET_ID}/0`);
  url.searchParams.set('size', String(limit));
  url.searchParams.set('offset', String(skip));
  url.searchParams.set('conditions[0][property]', 'st');
  url.searchParams.set('conditions[0][value]', code);
  url.searchParams.set('conditions[0][operator]', '=');
  const spec = String(specialty || '').trim().slice(0, 80);
  if (spec) {
    url.searchParams.set('conditions[1][property]', 'pri_spec');
    url.searchParams.set('conditions[1][value]', spec);
    url.searchParams.set('conditions[1][operator]', '=');
  }
  return url.href;
}

function field(row, ...names) {
  if (!row || typeof row !== 'object') return '';
  const entries = Object.entries(row);
  for (const name of names) {
    const match = entries.find(([key]) => key.trim().toLowerCase() === name.toLowerCase());
    if (match && match[1] != null) return String(match[1]).trim();
  }
  return '';
}

function normalizeCmsClinicianRow(row, importedAt = new Date().toISOString()) {
  const npi = field(row, 'NPI').replace(/\D/g, '');
  const first = field(row, 'frst_nm', 'Provider First Name');
  const middle = field(row, 'mid_nm', 'Provider Middle Name');
  const last = field(row, 'lst_nm', 'Provider Last Name');
  const suffix = field(row, 'suff', 'Suffix');
  const credential = field(row, 'Cred', 'Credential');
  const name = [first, middle, last, suffix].filter(Boolean).join(' ').trim() + (credential ? ', ' + credential : '');
  const state = field(row, 'st', 'State').toUpperCase();
  const specialty = field(row, 'pri_spec', 'Primary specialty');
  if (!/^\d{10}$/.test(npi) || !name.trim() || !/^[A-Z]{2}$/.test(state) || !specialty) return null;
  return {
    facility_id: `NPI-${npi}`,
    facility_name: name,
    address: [field(row, 'adr_ln_1', 'Line 1 Street Address'), field(row, 'adr_ln_2', 'Line 2 Street Address')].filter(Boolean).join(', '),
    city: field(row, 'cty', 'City/Town'),
    state,
    zip_code: field(row, 'zip', 'ZIP Code').slice(0, 10),
    phone: field(row, 'phn_numbr', 'Telephone Number'),
    hospital_type: specialty,
    ownership: 'NPI-1',
    organization_name: field(row, 'org_nm', 'Facility Name'),
    group_pac_id: field(row, 'org_pac_id', 'Org PAC ID'),
    source_updated_at: importedAt
  };
}

function isValidCmsClinicianRecord(record) {
  return Boolean(record && /^NPI-\d{10}$/.test(record.facility_id || '')
    && record.facility_name && /^[A-Z]{2}$/.test(record.state || '') && record.hospital_type);
}

async function fetchCmsCliniciansPage({ state, specialty = '', offset = 0, size = 2000, fetchImpl = fetch } = {}) {
  const url = buildCmsCliniciansUrl({ state, specialty, offset, size });
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.5 (+https://pioneerbilling.com)' },
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw new Error(`CMS Doctors & Clinicians API returned HTTP ${response.status}.`);
  const payload = await response.json();
  const rows = Array.isArray(payload) ? payload : (Array.isArray(payload.data) ? payload.data : Array.isArray(payload.results) ? payload.results : []);
  if (!rows.length && (payload.error || payload.message)) throw new Error(String(payload.error || payload.message).slice(0, 400));
  const total = Number(payload.meta?.count ?? payload.meta?.total ?? payload.total ?? payload.count ?? rows.length);
  return { rows, total, offset: Math.max(0, Number(offset) || 0), url };
}

module.exports = {
  CMS_CLINICIANS_DATASET_ID, CMS_CLINICIANS_API,
  buildCmsCliniciansUrl, normalizeCmsClinicianRow,
  isValidCmsClinicianRecord, fetchCmsCliniciansPage
};
