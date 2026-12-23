'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSpreadsheetId } = require('../src/google-sheets.cjs');

test('accepts a Google Sheets URL and extracts the spreadsheet ID', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd';
  assert.equal(parseSpreadsheetId('https://docs.google.com/spreadsheets/d/' + id + '/edit#gid=0'), id);
});

test('rejects non-Google hosts and malformed spreadsheet links', () => {
  assert.throws(() => parseSpreadsheetId('https://example.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd'), /Only a Google Sheets URL/);
  assert.throws(() => parseSpreadsheetId('not a URL'), /valid Google Sheets URL/);
  assert.throws(() => parseSpreadsheetId('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit'), /does not look like a Google spreadsheet/);
});

test('sync upserts existing IDs, appends new IDs and skips duplicate input records', async () => {
  const { syncRows } = require('../src/google-sheets.cjs');
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if ((options.method || 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => ({ values: [
        ['Hospital ID','Hospital Name','Address','City','State','ZIP','County','Phone','Hospital Type','Ownership','Rating','Website','Source','Lead Status'],
        ['010001','Old Name','1 Main','Town','AL','00000','','','','','','','CMS','New']
      ] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const client = { getAccessToken: async () => ({ token: 'test-token' }) };
  const record = (facility_id, facility_name) => ({ facility_id, facility_name, state: 'AL', source: 'CMS', lead_status: 'New' });
  try {
    const result = await syncRows(client, 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit', [
      record('010001','Updated Name'), record('010002','New Hospital'), record('010002','Duplicate New Hospital')
    ]);
    assert.equal(result.updated, 1);
    assert.equal(result.appended, 1);
    assert.equal(result.duplicatesSkipped, 1);
    assert.equal(calls.filter(call => call.method === 'POST').length, 2);
    assert.match(calls.find(call => call.url.includes('values:batchUpdate')).body.data[0].range, /A2:N2/);
    assert.equal(calls.find(call => call.url.includes(':append')).body.values.length, 1);
  } finally { global.fetch = originalFetch; }
});

test('sync refuses to overwrite a sheet with incompatible headers', async () => {
  const { syncRows } = require('../src/google-sheets.cjs');
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ values: [['Unrelated','Data']] }) });
  try {
    await assert.rejects(
      syncRows({ getAccessToken: async () => ({ token: 'test-token' }) }, 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit', []),
      /different headers/
    );
  } finally { global.fetch = originalFetch; }
});

test('sync chunks large new-row appends into batches of 500', async () => {
  const { syncRows } = require('../src/google-sheets.cjs');
  const originalFetch = global.fetch;
  const appendSizes = [];
  global.fetch = async (url, options = {}) => {
    if ((options.method || 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => ({ values: [[
        'Hospital ID','Hospital Name','Address','City','State','ZIP','County','Phone','Hospital Type','Ownership','Rating','Website','Source','Lead Status'
      ]] }) };
    }
    appendSizes.push(JSON.parse(options.body).values.length);
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const records = Array.from({ length: 501 }, (_, i) => ({
    facility_id: 'NPI-' + String(i).padStart(10,'0'), facility_name: 'Hospital ' + i, state: 'AL'
  }));
  try {
    const result = await syncRows({ getAccessToken: async () => ({ token: 'test-token' }) }, 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit', records);
    assert.deepEqual(appendSizes, [500, 1]);
    assert.equal(result.appended, 501);
  } finally { global.fetch = originalFetch; }
});

test('new blank sheets receive healthcare-neutral column headers', async () => {
  const { syncRows } = require('../src/google-sheets.cjs');
  const originalFetch = global.fetch;
  const writes = [];
  global.fetch = async (url, options = {}) => {
    writes.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if ((options.method || 'GET') === 'GET') return { ok: true, status: 200, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    await syncRows({ getAccessToken: async () => ({ token: 'test-token' }) }, 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd/edit', []);
    const headerWrite = writes.find(call => call.method === 'PUT');
    assert.equal(headerWrite.body.values[0][0], 'NPI / Facility ID');
    assert.equal(headerWrite.body.values[0][1], 'Provider / Facility Name');
    assert.equal(headerWrite.body.values[0][7], 'Practice Phone');
  } finally { global.fetch = originalFetch; }
});
