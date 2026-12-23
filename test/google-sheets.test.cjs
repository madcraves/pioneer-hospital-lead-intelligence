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
