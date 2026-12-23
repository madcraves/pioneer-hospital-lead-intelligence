'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CMS_CSV_FALLBACK_URL, findCmsCsvUrl, parseCsv } = require('../src/cms-source.cjs');

test('discovers the current official CMS hospital CSV URL from the dataset page', () => {
  const url = findCmsCsvUrl('<a href="https://data.cms.gov/provider-data/sites/files/Hospital_General_Information.csv">Download</a>');
  assert.equal(url, 'https://data.cms.gov/provider-data/sites/files/Hospital_General_Information.csv');
});

test('discovers relative CMS CSV links and ignores untrusted hosts', () => {
  const url = findCmsCsvUrl('<a href="/provider-data/files/Hospital_General_Information.csv">Download</a>');
  assert.equal(url, 'https://data.cms.gov/provider-data/files/Hospital_General_Information.csv');
  assert.throws(() => findCmsCsvUrl('<a href="https://example.com/hospital.csv">Download</a>', undefined, ''), /CSV link was not found/);
});

test('parses CMS CSV including quoted commas, escaped quotes and multiline values', () => {
  const csv = 'facility_id,facility_name,address,state\r\n010001,"Hospital, Main Campus","100 ""A"" Street",AL\r\n010002,"Second Hospital","Line 1\nLine 2",TX\r\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].facility_id, '010001');
  assert.equal(rows[0].facility_name, 'Hospital, Main Campus');
  assert.equal(rows[0].address, '100 "A" Street');
  assert.equal(rows[1].address, 'Line 1\nLine 2');
});

test('rejects malformed CMS CSV payloads', () => {
  assert.throws(() => parseCsv('facility_id,facility_name\n010001,"Unclosed'), /malformed/);
  assert.throws(() => parseCsv('wrong,headers\na,b'), /headers did not match/);
});

test('uses the verified CMS CSV fallback only when the official page has no discoverable CSV link', () => {
  assert.equal(findCmsCsvUrl('<html>Dataset page without a CSV anchor</html>'), CMS_CSV_FALLBACK_URL);
});
