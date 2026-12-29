'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CMS_CLINICIANS_DATASET_ID, buildCmsCliniciansUrl,
  normalizeCmsClinicianRow, isValidCmsClinicianRecord, fetchCmsCliniciansPage
} = require('../src/cms-clinicians-source.cjs');

test('builds a CMS Doctors and Clinicians state-filtered API request', () => {
  const url = new URL(buildCmsCliniciansUrl({ state: 'tx', specialty: 'Family Medicine', offset: 2000, size: 9000 }));
  assert.match(url.href, new RegExp(CMS_CLINICIANS_DATASET_ID));
  assert.equal(url.searchParams.get('limit'), '2000');
  assert.equal(url.searchParams.get('offset'), '2000');
  assert.equal(url.searchParams.get('conditions[0][property]'), 'State');
  assert.equal(url.searchParams.get('conditions[0][value]'), 'TX');
  assert.equal(url.searchParams.get('conditions[1][property]'), 'Pri_spec');
  assert.equal(url.searchParams.get('conditions[1][value]'), 'Family Medicine');
});

test('builds a nationwide CMS Doctors and Clinicians API request without a state condition', () => {
  const url = new URL(buildCmsCliniciansUrl({ state: '', specialty: 'Family Medicine' }));
  assert.equal(url.searchParams.get('conditions[0][property]'), 'Pri_spec');
  assert.equal(url.searchParams.get('conditions[0][value]'), 'Family Medicine');
  assert.equal(url.searchParams.get('conditions[1][property]'), null);
});

test('rejects invalid state codes before making a CMS request', () => {
  assert.throws(() => buildCmsCliniciansUrl({ state: 'Texas' }), /valid US state/);
});

test('normalizes CMS clinician rows including practice phone, address and specialty', () => {
  const record = normalizeCmsClinicianRow({
    ' NPI ': '1234567890', ' Provider First Name ': 'Jane', ' Provider Middle Name ': 'A', ' Provider Last Name ': 'Doe',
    ' Cred ': 'MD', ' Pri_spec ': 'Family Medicine', ' Facility Name ': 'Doe Family Practice',
    ' adr_ln_1 ': '100 Main St', ' adr_ln_2 ': 'Suite 2', ' City/Town ': 'Austin',
    ' State ': 'TX', ' ZIP Code ': '78701', ' Telephone Number ': '5125550100'
  }, '2026-12-25T00:00:00.000Z');
  assert.equal(record.facility_id, 'NPI-1234567890');
  assert.equal(record.facility_name, 'Jane A Doe, MD');
  assert.equal(record.address, '100 Main St, Suite 2');
  assert.equal(record.city, 'Austin');
  assert.equal(record.state, 'TX');
  assert.equal(record.phone, '5125550100');
  assert.equal(record.hospital_type, 'Family Medicine');
  assert.equal(record.organization_name, 'Doe Family Practice');
  assert.equal(isValidCmsClinicianRecord(record), true);
});

test('rejects incomplete CMS clinician rows', () => {
  assert.equal(normalizeCmsClinicianRow({ NPI: 'bad', st: 'TX' }), null);
  assert.equal(isValidCmsClinicianRecord(null), false);
});

test('fetches and normalizes CMS API response envelopes', async () => {
  const fakeFetch = async url => ({
    ok: true,
    json: async () => ({ results: [{ NPI: '1234567890', 'Provider First Name': 'Jane', 'Provider Last Name': 'Doe', State: 'TX', Pri_spec: 'Family Medicine' }], count: 42 })
  });
  const result = await fetchCmsCliniciansPage({ state: 'TX', size: 10, fetchImpl: fakeFetch });
  assert.equal(result.rows.length, 1);
  assert.equal(result.total, 42);
  const requestUrl = new URL(result.url);
  assert.equal(requestUrl.searchParams.get('limit'), '10');
  assert.equal(requestUrl.searchParams.get('conditions[0][property]'), 'State');
});
