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
  const headers = ['Hospital ID','Hospital Name','Address','City','State','ZIP','County','Phone','Hospital Type','Ownership','Rating','Website','Source','Lead Status'];
  if (!values.length) {
    await googleRequest(client, base + encodeURIComponent('A1:N1') + '?valueInputOption=RAW', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [headers] })
    });
  } else if (String(values[0]?.[0] || '').trim() !== headers[0] || String(values[0]?.[1] || '').trim() !== headers[1]) {
    throw new Error('The sheet has different headers in row 1. Use a blank sheet or restore the Pioneer Billing header row.');
  }
  const known = new Set(values.slice(1).map(row => String(row[0] || '').trim()).filter(Boolean));
  const fresh = records.filter(row => !known.has(String(row.facility_id))).map(row => [
    row.facility_id, row.facility_name, row.address || '', row.city || '', row.state || '', row.zip_code || '',
    row.county || '', row.phone || '', row.hospital_type || '', row.ownership || '', row.rating || '',
    row.website || '', row.source || '', row.lead_status || 'New'
  ]);
  if (fresh.length) {
    await googleRequest(client, base + encodeURIComponent('A:N') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: fresh })
    });
  }
  return { scanned: records.length, appended: fresh.length, duplicatesSkipped: records.length - fresh.length, spreadsheetId };
}
module.exports = { parseSpreadsheetId, createOAuthClient, syncRows };
