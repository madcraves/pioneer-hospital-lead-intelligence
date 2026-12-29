'use strict';

const CMS_CLINICIANS_DATASET_ID = 'mj5m-pzi6';
const CMS_CLINICIANS_API = 'https://data.cms.gov/provider-data/api/1/datastore/query';

function buildCmsCliniciansUrl({ state, specialty = '', offset = 0, size = 2000 } = {}) {
  const code = String(state || '').trim().toUpperCase();
  if (code && !/^[A-Z]{2}$/.test(code)) throw new Error('Choose a valid US state or DC.');
  const limit = Math.max(1, Math.min(2000, Math.trunc(Number(size) || 2000)));
  const skip = Math.max(0, Math.trunc(Number(offset) || 0));
  const url = new URL(`${CMS_CLINICIANS_API}/${CMS_CLINICIANS_DATASET_ID}/0`);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('offset', String(skip));
  if (code) {
    url.searchParams.set('conditions[0][property]', 'State');
    url.searchParams.set('conditions[0][value]', code);
    url.searchParams.set('conditions[0][operator]', '=');
  }
  const spec = String(specialty || '').trim().slice(0, 80);
  if (spec) {
    const index = code ? 1 : 0;
    url.searchParams.set(`conditions[${index}][property]`, 'Pri_spec');
    url.searchParams.set(`conditions[${index}][value]`, spec);
    url.searchParams.set(`conditions[${index}][operator]`, '=');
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
  const first = field(row, 'Provider First Name', 'frst_nm');
  const middle = field(row, 'Provider Middle Name', 'mid_nm');
  const last = field(row, 'Provider Last Name', 'lst_nm');
  const suffix = field(row, 'suff', 'Suffix');
  const credential = field(row, 'Cred', 'Credential');
  const name = [first, middle, last, suffix].filter(Boolean).join(' ').trim() + (credential ? ', ' + credential : '');
  const state = field(row, 'State', 'st').toUpperCase();
  const specialty = field(row, 'Pri_spec', 'Primary specialty', 'pri_spec');
  if (!/^\d{10}$/.test(npi) || !name.trim() || !/^[A-Z]{2}$/.test(state) || !specialty) return null;
  return {
    facility_id: `NPI-${npi}`,
    facility_name: name,
    address: [field(row, 'adr_ln_1', 'Line 1 Street Address'), field(row, 'adr_ln_2', 'Line 2 Street Address')].filter(Boolean).join(', '),
    city: field(row, 'City/Town', 'cty'),
    state,
    zip_code: field(row, 'ZIP Code', 'zip').slice(0, 10),
    phone: field(row, 'Telephone Number', 'phn_numbr'),
    hospital_type: specialty,
    ownership: 'NPI-1',
    organization_name: field(row, 'Facility Name', 'org_nm'),
    group_pac_id: field(row, 'Org_PAC_ID', 'org_pac_id'),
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
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`CMS Doctors & Clinicians API returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 500)}` : '.'}`);
  }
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
