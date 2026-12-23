'use strict';

const { OAuth2Client } = require('google-auth-library');

function parseSpreadsheetId(input) {
  let url;
  try { url = new URL(String(input || '').trim()); } catch { throw new Error('Paste a valid Google Sheets URL.'); }
  if (url.protocol !== 'https:' || !['docs.google.com'].includes(url.hostname)) throw new Error('Only a Google Sheets URL is accepted.');
  const match = url.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (!match) throw new Error('The URL does not look like a Google spreadsheet link.');
  return match[1];
}
function createOAuthClient(credentials, redirectUri) {
  if (!credentials || typeof credentials.clientId !== 'string' || !credentials.clientId.endsWith('.apps.googleusercontent.com')) {
    throw new Error('Enter a valid Google OAuth Desktop Client ID.');
  }
  if (typeof credentials.clientSecret !== 'string' || credentials.clientSecret.length < 8) throw new Error('Enter the OAuth client secret from Google Cloud.');
  return new OAuth2Client(credentials.clientId, credentials.clientSecret, redirectUri);
}
async function googleRequest(client, url, options = {}) {
  const token = await client.getAccessToken();
  if (!token?.token) throw new Error('Google authorization expired. Connect your Google account again.');
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: 'Bearer ' + token.token, Accept: 'application/json', ...(options.headers || {}) },
    signal: AbortSignal.timeout(30000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || 'Google Sheets API returned HTTP ' + response.status;
    throw new Error(String(message).slice(0, 500));
  }
  return payload;
}
async function syncRows(client, spreadsheetUrl, records) {
  const spreadsheetId = parseSpreadsheetId(spreadsheetUrl);
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(spreadsheetId) + '/values/';
  const read = await googleRequest(client, base + encodeURIComponent('A:N'));
  const values = Array.isArray(read.values) ? read.values : [];
  const headers = ['NPI / Facility ID','Provider / Facility Name','Address','City','State','ZIP','County','Practice Phone','Provider / Facility Type','Ownership','Rating','Website','Source','Lead Status'];
  const legacyHeaders = ['Hospital ID','Hospital Name','Address','City','State','ZIP','County','Phone','Hospital Type','Ownership','Rating','Website','Source','Lead Status'];
  if (!values.length) {
    await googleRequest(client, base + encodeURIComponent('A1:N1') + '?valueInputOption=RAW', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [headers] })
    });
  } else if (![headers, legacyHeaders].some(expected => expected.every((header, index) => String(values[0]?.[index] || '').trim() === header))) {
    throw new Error('The sheet has different headers in row 1. Use a blank sheet or restore the Pioneer Billing header row.');
  }
  const existing = new Map();
  values.slice(1).forEach((row, index) => {
    const id = String(row[0] || '').trim();
    if (id && !existing.has(id)) existing.set(id, index + 2);
  });
  const fresh = [], updates = [], seen = new Set();
  let duplicatesSkipped = 0;
  for (const row of records) {
    const id = String(row.facility_id || '').trim();
    if (!id) throw new Error('A CRM record is missing its NPI / Facility ID; no further records were synced.');
    if (seen.has(id)) { duplicatesSkipped++; continue; }
    seen.add(id);
    const sheetRow = [
      row.facility_id, row.facility_name, row.address || '', row.city || '', row.state || '', row.zip_code || '',
      row.county || '', row.phone || '', row.hospital_type || '', row.ownership || '', row.rating || '',
      row.website || '', row.source || '', row.lead_status || 'New'
    ];
    const existingRow = existing.get(id);
    if (existingRow) updates.push({ range: 'A' + existingRow + ':N' + existingRow, values: [sheetRow] });
    else fresh.push(sheetRow);
  }
  for (let i = 0; i < updates.length; i += 500) {
    await googleRequest(client, 'https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(spreadsheetId) + '/values:batchUpdate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'RAW', data: updates.slice(i, i + 500) })
    });
  }
  for (let i = 0; i < fresh.length; i += 500) {
    await googleRequest(client, base + encodeURIComponent('A:N') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: fresh.slice(i, i + 500) })
    });
  }
  return { scanned: records.length, appended: fresh.length, updated: updates.length, duplicatesSkipped, spreadsheetId };
}
module.exports = { parseSpreadsheetId, createOAuthClient, syncRows };
