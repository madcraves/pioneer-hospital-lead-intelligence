'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { autoUpdater } = require('electron-updater');
const { parseSpreadsheetId, createOAuthClient, syncRows } = require('./google-sheets.cjs');
const { normalizeCmsRow, isValidHospitalRecord, normalizeNppesRow, isValidNppesHospitalRecord } = require('./cms-utils.cjs');
const { CMS_DATASET_PAGE, findCmsCsvUrl, parseCsv } = require('./cms-source.cjs');
const { validateHospitalDatabase } = require('./database-safety.cjs');
const { selectUnseenPlaces } = require('./places-dedupe.cjs');
const { normalizeNppesLeadRow, isValidNppesLeadRecord } = require('./nppes-leads.cjs');

const APP_ID = 'com.pioneerbilling.hospitalleads';
const PLACES_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const PLACES_FIELD_MASK = [
  'places.id','places.displayName','places.formattedAddress','places.nationalPhoneNumber',
  'places.websiteUri','places.googleMapsUri','places.primaryType','places.businessStatus','nextPageToken'
].join(',');
const US_STATES = [
  ['AL','Alabama'],['AK','Alaska'],['AZ','Arizona'],['AR','Arkansas'],['CA','California'],['CO','Colorado'],['CT','Connecticut'],['DE','Delaware'],['FL','Florida'],['GA','Georgia'],['HI','Hawaii'],['ID','Idaho'],['IL','Illinois'],['IN','Indiana'],['IA','Iowa'],['KS','Kansas'],['KY','Kentucky'],['LA','Louisiana'],['ME','Maine'],['MD','Maryland'],['MA','Massachusetts'],['MI','Michigan'],['MN','Minnesota'],['MS','Mississippi'],['MO','Missouri'],['MT','Montana'],['NE','Nebraska'],['NV','Nevada'],['NH','New Hampshire'],['NJ','New Jersey'],['NM','New Mexico'],['NY','New York'],['NC','North Carolina'],['ND','North Dakota'],['OH','Ohio'],['OK','Oklahoma'],['OR','Oregon'],['PA','Pennsylvania'],['RI','Rhode Island'],['SC','South Carolina'],['SD','South Dakota'],['TN','Tennessee'],['TX','Texas'],['UT','Utah'],['VT','Vermont'],['VA','Virginia'],['WA','Washington'],['WV','West Virginia'],['WI','Wisconsin'],['WY','Wyoming'],['DC','District of Columbia']
];
let db, mainWindow, lastPlacesRequestAt = 0, updateDownloaded = false;

function dataDir() {
  const dir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function databaseFilePath() { return path.join(dataDir(), 'pioneer-hospitals.sqlite'); }
function initDb() {
  db = new Database(databaseFilePath());
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS hospitals (
      facility_id TEXT PRIMARY KEY, facility_name TEXT NOT NULL, address TEXT, city TEXT,
      state TEXT, zip_code TEXT, county TEXT, phone TEXT, hospital_type TEXT,
      ownership TEXT, rating TEXT, website TEXT,
      source TEXT NOT NULL DEFAULT 'CMS Hospital General Information',
      source_updated_at TEXT, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_hospitals_state ON hospitals(state);
    CREATE INDEX IF NOT EXISTS idx_hospitals_name ON hospitals(facility_name);
    CREATE INDEX IF NOT EXISTS idx_hospitals_city ON hospitals(city);
    CREATE TABLE IF NOT EXISTS import_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TEXT,
      imported INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, details TEXT
    );
    CREATE TABLE IF NOT EXISTS google_place_ids (
      place_id TEXT PRIMARY KEY, first_saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  const hospitalColumns = new Set(db.pragma('table_info(hospitals)').map(column => column.name));
  if (!hospitalColumns.has('lead_status')) db.exec("ALTER TABLE hospitals ADD COLUMN lead_status TEXT NOT NULL DEFAULT 'New'");
  if (!hospitalColumns.has('lead_notes')) db.exec("ALTER TABLE hospitals ADD COLUMN lead_notes TEXT NOT NULL DEFAULT ''");
}
async function fetchCmsRows() {
  const headers = {
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)'
  };
  const pageResponse = await fetch(CMS_DATASET_PAGE, { headers, signal: AbortSignal.timeout(45000) });
  if (!pageResponse.ok) throw new Error(`CMS dataset page returned HTTP ${pageResponse.status}. Existing records were preserved.`);
  const csvUrl = findCmsCsvUrl(await pageResponse.text());
  const csvResponse = await fetch(csvUrl, {
    headers: { Accept: 'text/csv,application/csv,text/plain;q=0.9,*/*;q=0.8', 'User-Agent': headers['User-Agent'] },
    signal: AbortSignal.timeout(90000)
  });
  if (!csvResponse.ok) throw new Error(`CMS hospital CSV returned HTTP ${csvResponse.status}. Existing records were preserved.`);
  const rows = parseCsv(await csvResponse.text());
  if (!rows.length) throw new Error('CMS hospital CSV contained no records. Existing records were preserved.');
  return { rows, csvUrl };
}
async function importCms() {
  const run = db.prepare("INSERT INTO import_runs(source,status) VALUES ('CMS Hospital General Information','running')").run();
  const started = new Date().toISOString();
  try {
    const { rows, csvUrl } = await fetchCmsRows();
    const upsert = db.prepare(`INSERT INTO hospitals
      (facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,source_updated_at)
      VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@county,@phone,@hospital_type,@ownership,@rating,@website,'CMS Hospital General Information',@source_updated_at)
      ON CONFLICT(facility_id) DO UPDATE SET facility_name=excluded.facility_name,address=excluded.address,
      city=excluded.city,state=excluded.state,zip_code=excluded.zip_code,county=excluded.county,phone=excluded.phone,
      hospital_type=excluded.hospital_type,ownership=excluded.ownership,rating=excluded.rating,website=excluded.website,
      source_updated_at=excluded.source_updated_at,imported_at=CURRENT_TIMESTAMP`);
    const transaction = db.transaction(items => {
      let count = 0;
      for (const row of items) {
        const record = normalizeCmsRow(row);
        if (!isValidHospitalRecord(record)) continue;
        upsert.run({ ...record, source_updated_at: started });
        count++;
      }
      return count;
    });
    const imported = transaction(rows);
    if (!imported) throw new Error('CMS rows did not match expected facility ID/name/state fields. Existing records were preserved.');
    db.prepare("UPDATE import_runs SET finished_at=CURRENT_TIMESTAMP,imported=?,status='success',details=? WHERE id=?")
      .run(imported, `Fetched ${rows.length} CMS CSV rows; ${imported} valid records upserted. Source: ${csvUrl}`, run.lastInsertRowid);
    return { imported, received: rows.length, source: 'CMS Hospital General Information' };
  } catch (error) {
    db.prepare("UPDATE import_runs SET finished_at=CURRENT_TIMESTAMP,status='failed',details=? WHERE id=?")
      .run(String(error.message || error).slice(0, 1000), run.lastInsertRowid);
    throw error;
  }
}

async function importNppes() {
  const run = db.prepare("INSERT INTO import_runs(source,status) VALUES ('NPPES Hospital Taxonomy Search','running')").run();
  const started = new Date().toISOString();
  let fetched = 0, imported = 0, cappedStates = [], errors = [];
  const records = [];
  try {
    for (const [state] of US_STATES) {
      let stateCount = 0;
      try {
        for (let skip = 0; skip <= 1000; skip += 200) {
          const url = new URL('https://npiregistry.cms.hhs.gov/api/');
          url.searchParams.set('version', '2.1');
          url.searchParams.set('enumeration_type', 'NPI-2');
          url.searchParams.set('taxonomy_description', 'Hospital');
          url.searchParams.set('state', state);
          url.searchParams.set('limit', '200');
          url.searchParams.set('skip', String(skip));
          const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(30000) });
          if (!response.ok) throw new Error(`NPPES HTTP ${response.status}`);
          const payload = await response.json();
          const rows = Array.isArray(payload.results) ? payload.results : [];
          fetched += rows.length;
          stateCount += rows.length;
          for (const item of rows) {
            const record = normalizeNppesRow(item, state, started);
            if (isValidNppesHospitalRecord(record)) records.push(record);
          }
          const total = Number(payload.result_count || 0);
          if (rows.length < 200 || skip + rows.length >= total) break;
          if (skip === 1000 && total > 1200) cappedStates.push(state);
          await new Promise(resolve => setTimeout(resolve, 120));
        }
      } catch (error) { errors.push(`${state}: ${String(error.message || error).slice(0,160)}`); }
    }
    if (!records.length) throw new Error('NPPES returned no matching hospital organizations. Existing records were preserved.');
    const upsert = db.prepare(`INSERT INTO hospitals
      (facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,source_updated_at)
      VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@county,@phone,@hospital_type,@ownership,@rating,@website,'NPPES NPI Registry',@source_updated_at)
      ON CONFLICT(facility_id) DO UPDATE SET facility_name=excluded.facility_name,address=excluded.address,
      city=excluded.city,state=excluded.state,zip_code=excluded.zip_code,phone=excluded.phone,
      hospital_type=excluded.hospital_type,source_updated_at=excluded.source_updated_at,imported_at=CURRENT_TIMESTAMP`);
    imported = db.transaction(items => { for (const item of items) upsert.run(item); return items.length; })(records);
    const status = errors.length || cappedStates.length ? 'partial' : 'success';
    const details = `Fetched ${fetched} NPI records; ${imported} hospital organizations saved. ${errors.length} state errors. ${cappedStates.length ? '1200-result API cap reached: ' + cappedStates.join(', ') : ''} ${errors.join('; ')}`.slice(0,1000);
    db.prepare('UPDATE import_runs SET finished_at=CURRENT_TIMESTAMP,imported=?,status=?,details=? WHERE id=?').run(imported,status,details,run.lastInsertRowid);
    return { imported, received: fetched, errors, cappedStates, source: 'NPPES NPI Registry' };
  } catch (error) {
    db.prepare("UPDATE import_runs SET finished_at=CURRENT_TIMESTAMP,status='failed',details=? WHERE id=?")
      .run(String(error.message || error).slice(0,1000),run.lastInsertRowid);
    throw error;
  }
}


async function searchNppesLeads(input = {}) {
  const category = String(input.category || '').trim().toLowerCase();
  const state = String(input.state || '').trim().toUpperCase();
  const city = String(input.city || '').trim().slice(0, 80);
  const specialty = String(input.specialty || '').trim().slice(0, 80);
  if (!['clinic', 'doctor'].includes(category)) throw new Error('Choose Clinic or Individual Doctor.');
  if (!US_STATES.some(([code]) => code === state)) throw new Error('Choose a valid US state or DC.');
  if (city && city.length < 2) throw new Error('Enter at least two characters for the city.');
  if (category === 'doctor' && specialty.length < 2) throw new Error('Choose or enter a physician specialty, such as Family Medicine.');
  const enumerationType = category === 'clinic' ? 'NPI-2' : 'NPI-1';
  const taxonomy = category === 'clinic' ? 'Clinic/Center' : specialty;
  const records = [];
  let fetched = 0, total = 0;
  for (let skip = 0; skip <= 1000; skip += 200) {
    const url = new URL('https://npiregistry.cms.hhs.gov/api/');
    url.searchParams.set('version', '2.1');
    url.searchParams.set('enumeration_type', enumerationType);
    url.searchParams.set('taxonomy_description', taxonomy);
    url.searchParams.set('state', state);
    if (city) url.searchParams.set('city', city);
    url.searchParams.set('limit', '200');
    url.searchParams.set('skip', String(skip));
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Pioneer-Hospital-Lead-Intelligence/0.3.2 (+https://pioneerbilling.com)' },
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`NPPES returned HTTP ${response.status}. No records from this search were saved.`);
    const payload = await response.json();
    const rows = Array.isArray(payload.results) ? payload.results : [];
    fetched += rows.length;
    total = Number(payload.result_count || total);
    for (const item of rows) {
      const record = normalizeNppesLeadRow(item, state, new Date().toISOString());
      if (isValidNppesLeadRecord(record)) records.push(record);
    }
    if (rows.length < 200 || skip + rows.length >= total) break;
    if (skip === 1000) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const uniqueRecords = [...new Map(records.map(record => [record.facility_id, record])).values()];
  if (!uniqueRecords.length) return { saved: 0, fetched, total, capped: total > 1200, category, taxonomy, state, city };
  const upsert = db.prepare(`INSERT INTO hospitals
    (facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,source_updated_at)
    VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@county,@phone,@hospital_type,@ownership,@rating,@website,'NPPES NPI Registry',@source_updated_at)
    ON CONFLICT(facility_id) DO UPDATE SET facility_name=excluded.facility_name,address=excluded.address,
    city=excluded.city,state=excluded.state,zip_code=excluded.zip_code,phone=excluded.phone,
    hospital_type=excluded.hospital_type,source_updated_at=excluded.source_updated_at,imported_at=CURRENT_TIMESTAMP`);
  const saved = db.transaction(items => { for (const item of items) upsert.run(item); return items.length; })(uniqueRecords);
  return { saved, fetched, total, capped: total > 1200, category, taxonomy, state, city };
}

async function restoreDatabase(sourcePath) {
  const activePath = databaseFilePath();
  const selectedPath = path.resolve(String(sourcePath || ''));
  if (!selectedPath || selectedPath === path.resolve(activePath)) throw new Error('Choose a separate SQLite backup file, not the currently open database.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const stagingPath = path.join(dataDir(), `restore-staging-${stamp}.sqlite`);
  const backupPath = path.join(dataDir(), `automatic-pre-restore-backup-${stamp}.sqlite`);
  const rollbackPath = path.join(dataDir(), `rollback-${stamp}.sqlite`);
  let databaseClosed = false;
  try {
    fs.copyFileSync(selectedPath, stagingPath);
    const validation = validateHospitalDatabase(stagingPath);
    await db.backup(backupPath);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    databaseClosed = true;
    fs.renameSync(activePath, rollbackPath);
    fs.renameSync(stagingPath, activePath);
    try {
      initDb();
    } catch (error) {
      try { if (db?.open) db.close(); } catch {}
      try { if (fs.existsSync(activePath)) fs.renameSync(activePath, stagingPath); } catch {}
      fs.renameSync(rollbackPath, activePath);
      initDb();
      throw error;
    }
    try { fs.rmSync(rollbackPath, { force: true }); } catch {}
    return { restored: true, hospitalCount: validation.hospitalCount, backupPath };
  } catch (error) {
    let recoveryError = '';
    if (databaseClosed) {
      try {
        if (fs.existsSync(rollbackPath)) {
          if (fs.existsSync(activePath)) fs.renameSync(activePath, stagingPath);
          fs.renameSync(rollbackPath, activePath);
        }
        if (!db || !db.open) initDb();
      } catch (restoreError) { recoveryError = ' Automatic rollback also failed: ' + String(restoreError.message || restoreError); }
    }
    throw new Error('Database restore failed: ' + String(error.message || error) + recoveryError + (fs.existsSync(backupPath) ? ' Your pre-restore backup is saved at ' + backupPath : ''));
  } finally {
    try { fs.rmSync(stagingPath, { force: true }); } catch {}
  }
}
function hospitalFilter(filters = {}) {
  const clauses = [], params = {};
  if (filters.state) { clauses.push('state=@state'); params.state = String(filters.state).slice(0,2); }
  if (filters.type) { clauses.push('hospital_type LIKE @type'); params.type = `%${String(filters.type).slice(0,100)}%`; }
  if (filters.leadStatus) { clauses.push('lead_status=@leadStatus'); params.leadStatus = String(filters.leadStatus).slice(0,40); }
  if (filters.source) { clauses.push('source=@source'); params.source = String(filters.source).slice(0,100); }
  if (filters.search) {
    clauses.push('(facility_name LIKE @search OR city LIKE @search OR zip_code LIKE @search OR facility_id LIKE @search)');
    params.search = `%${String(filters.search).slice(0,120)}%`;
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}
function nppesRegistryFilter(filters = {}) {
  const clauses = ["source='NPPES NPI Registry'"];
  const params = {};
  const state = String(filters.state || '').trim().toUpperCase();
  const city = String(filters.city || '').trim().slice(0, 80);
  const category = String(filters.category || '').trim().toLowerCase();
  const specialty = String(filters.specialty || '').trim().slice(0, 80);
  if (state && US_STATES.some(([code]) => code === state)) { clauses.push('state=@state'); params.state = state; }
  if (city) { clauses.push('city LIKE @city'); params.city = '%' + city + '%'; }
  if (category === 'clinic') clauses.push("hospital_type LIKE '%Clinic/Center%'");
  else if (category === 'doctor') {
    clauses.push("facility_id LIKE 'NPI-%'");
    if (specialty) { clauses.push('hospital_type LIKE @specialty'); params.specialty = '%' + specialty + '%'; }
  }
  return { where: 'WHERE ' + clauses.join(' AND '), params };
}
function queryNppesRegistry(filters = {}, limit = 200, offset = 0) {
  const { where, params } = nppesRegistryFilter(filters);
  const rowLimit = Math.max(1, Math.min(100000, Math.trunc(Number(limit) || 200)));
  const rowOffset = Math.max(0, Math.min(1000000, Math.trunc(Number(offset) || 0)));
  const sql = 'SELECT facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,imported_at,lead_status,lead_notes FROM hospitals ' + where + ' ORDER BY state,city,facility_name,facility_id LIMIT @rowLimit OFFSET @rowOffset';
  return db.prepare(sql).all({ ...params, rowLimit, rowOffset });
}
function countNppesRegistry(filters = {}) {
  const { where, params } = nppesRegistryFilter(filters);
  return db.prepare('SELECT COUNT(*) AS count FROM hospitals ' + where).get(params).count;
}
function queryHospitals(filters = {}, limit = 200, offset = 0) {') + '%'; }
  if (category === 'clinic') clauses.push("hospital_type LIKE '%Clinic/Center%'");
  else if (category === 'doctor') {
    clauses.push("facility_id LIKE 'NPI-%'");
    if (specialty) { clauses.push('hospital_type LIKE @specialty'); params.specialty = '%' + specialty + '%'; }
  }
  return { where: 'WHERE ' + clauses.join(' AND '), params };
}
function queryNppesRegistry(filters = {}, limit = 200, offset = 0) {
  const { where, params } = nppesRegistryFilter(filters);
  const rowLimit = Math.max(1, Math.min(100000, Math.trunc(Number(limit) || 200)));
  const rowOffset = Math.max(0, Math.min(1000000, Math.trunc(Number(offset) || 0)));
  return db.prepare(`SELECT facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,imported_at,lead_status,lead_notes FROM hospitals ${where} ORDER BY state,city,facility_name,facility_id LIMIT @rowLimit OFFSET @rowOffset`).all({ ...params, rowLimit, rowOffset });
}
function countNppesRegistry(filters = {}) {
  const { where, params } = nppesRegistryFilter(filters);
  return db.prepare(`SELECT COUNT(*) AS count FROM hospitals ${where}`).get(params).count;
}
function queryHospitals(filters = {}, limit = 200, offset = 0) {
  const { where, params } = hospitalFilter(filters);
  const rowLimit = Math.max(1, Math.min(100000, Math.trunc(Number(limit) || 200)));
  const rowOffset = Math.max(0, Math.min(1000000, Math.trunc(Number(offset) || 0)));
  return db.prepare(`SELECT facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,imported_at,lead_status,lead_notes FROM hospitals ${where} ORDER BY state,facility_name,facility_id LIMIT @rowLimit OFFSET @rowOffset`).all({ ...params, rowLimit, rowOffset });
}
function countHospitals(filters = {}) {
  const { where, params } = hospitalFilter(filters);
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM hospitals ${where}`).get(params).count || 0);
}
function sheetsStatePath() { return path.join(app.getPath('userData'), 'google-sheets-state.enc'); }
function readSheetsState() {
  const file = sheetsStatePath(); if (!fs.existsSync(file)) return null;
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable.');
  return JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
}
function writeEncryptedFile(filePath, value, unavailableMessage) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error(unavailableMessage);
  const temporaryPath = filePath + '.tmp-' + crypto.randomBytes(8).toString('hex');
  try {
    fs.writeFileSync(temporaryPath, safeStorage.encryptString(value), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try { fs.rmSync(temporaryPath, { force: true }); } catch {}
    throw error;
  }
}
function writeSheetsState(state) {
  writeEncryptedFile(sheetsStatePath(), JSON.stringify(state), 'Windows secure storage is unavailable; Google credentials were not saved.');
}
async function connectGoogleSheets() {
  const state = readSheetsState();
  if (!state?.clientId || !state?.clientSecret || !state?.spreadsheetUrl) throw new Error('Save your Google OAuth Client ID, client secret and Google Sheet URL first.');
  parseSpreadsheetId(state.spreadsheetUrl);
  const nonce = crypto.randomBytes(24).toString('hex');
  const server = http.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const redirectUri = 'http://127.0.0.1:' + port + '/oauth2callback';
  const client = createOAuthClient(state, redirectUri);
  const pkce = await client.generateCodeVerifierAsync();
  const authUrl = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: ['https://www.googleapis.com/auth/spreadsheets'], state: nonce, code_challenge: pkce.codeChallenge, code_challenge_method: 'S256' });
  let timeout;
  const result = new Promise((resolve, reject) => {
    timeout = setTimeout(() => { server.close(); reject(new Error('Google sign-in timed out. Please try Connect again.')); }, 5 * 60 * 1000);
    server.on('request', async (req, res) => {
      try {
        const url = new URL(req.url, redirectUri);
        if (url.pathname !== '/oauth2callback') { res.writeHead(404).end('Not found'); return; }
        if (url.searchParams.get('state') !== nonce) throw new Error('Google OAuth state validation failed.');
        if (url.searchParams.get('error')) throw new Error('Google authorization was denied: ' + url.searchParams.get('error'));
        const code = url.searchParams.get('code'); if (!code) throw new Error('Google did not return an authorization code.');
        const tokenResponse = await client.getToken({ code, codeVerifier: pkce.codeVerifier });
        if (!tokenResponse.tokens.refresh_token) throw new Error('Google did not issue a refresh token. Revoke this app in Google Account permissions and reconnect.');
        writeSheetsState({ ...state, tokens: tokenResponse.tokens });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Connected</title><h2>Google Sheets connected.</h2><p>You can close this window and return to Pioneer Billing.</p>');
        clearTimeout(timeout); server.close(); resolve({ connected: true });
      } catch (error) { res.writeHead(400, { 'Content-Type': 'text/plain' }).end(String(error.message || error)); clearTimeout(timeout); server.close(); reject(error); }
    });
  });
  try { await shell.openExternal(authUrl); } catch (error) { clearTimeout(timeout); server.close(); throw new Error('Could not open Google sign-in in your browser: ' + String(error.message || error)); }
  return result;
}
function keyPath() { return path.join(app.getPath('userData'), 'google-places-key.enc'); }
function readPlacesKey() {
  const file = keyPath();
  if (!fs.existsSync(file)) return '';
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable.');
  return safeStorage.decryptString(fs.readFileSync(file));
}
function savePlacesKey(key) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable; API key was not saved.');
  writeEncryptedFile(keyPath(), key, 'Windows secure storage is unavailable; API key was not saved.');
}
function assertTrustedSender(event) {
  if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Untrusted IPC sender');
}
function registerIpc() {
  ipcMain.handle('updater:check', async event => {
    assertTrustedSender(event);
    if (!app.isPackaged) return { supported: false, message: 'Auto update is available in the installed Windows application, not in development mode.' };
    try {
      const result = await autoUpdater.checkForUpdates();
      return { supported: true, updateInfo: result?.updateInfo || null };
    } catch (error) {
      throw new Error('Update check failed: ' + String(error.message || error));
    }
  });
  ipcMain.handle('updater:install', event => {
    assertTrustedSender(event);
    if (!app.isPackaged || !updateDownloaded) throw new Error('No downloaded update is ready to install.');
    autoUpdater.quitAndInstall(false, true);
    return { installing: true };
  });
  ipcMain.handle('dashboard:stats', event => {
    assertTrustedSender(event);
    return {
      total: db.prepare('SELECT COUNT(*) n FROM hospitals').get().n,
      states: db.prepare('SELECT COUNT(DISTINCT state) n FROM hospitals').get().n,
      stateCount: US_STATES.length,
      savedPlaceIds: db.prepare('SELECT COUNT(*) n FROM google_place_ids').get().n,
      lastImport: db.prepare("SELECT started_at,finished_at,status,imported,details FROM import_runs WHERE source='CMS Hospital General Information' ORDER BY id DESC LIMIT 1").get() || null
    };
  });
  ipcMain.handle('hospitals:list', (event, input) => {
    assertTrustedSender(event);
    const request = input || {};
    return queryHospitals(request, request.limit, request.offset);
  });
  ipcMain.handle('hospitals:count', (event, filters) => { assertTrustedSender(event); return countHospitals(filters || {}); });
  ipcMain.handle('hospitals:states', event => { assertTrustedSender(event); return US_STATES.map(([code,name]) => ({code,name})); });
  ipcMain.handle('hospitals:update-lead', (event, input) => {
    assertTrustedSender(event);
    const id = String(input?.facilityId || '').trim();
    const status = String(input?.status || '');
    const notes = String(input?.notes || '');
    const allowed = ['New','Qualified','Contacted','Meeting Booked','Proposal Sent','Won','Lost'];
    if (!/^(?:\d{4,12}|NPI-\d{10})$/.test(id)) throw new Error('Invalid hospital record ID.');
    if (!allowed.includes(status)) throw new Error('Invalid lead status.');
    if (notes.length > 5000) throw new Error('Notes must be 5,000 characters or fewer.');
    const result = db.prepare('UPDATE hospitals SET lead_status=?,lead_notes=? WHERE facility_id=?').run(status, notes, id);
    if (!result.changes) throw new Error('Hospital record was not found.');
    return { saved: true };
  });
  ipcMain.handle('cms:import', event => { assertTrustedSender(event); return importCms(); });
  ipcMain.handle('nppes:import', event => { assertTrustedSender(event); return importNppes(); });
  ipcMain.handle('nppes:search', (event, input) => { assertTrustedSender(event); return searchNppesLeads(input); });
  ipcMain.handle('nppes:list', (event, input) => {
    assertTrustedSender(event);
    const request = input || {};
    return queryNppesRegistry(request, request.limit, request.offset);
  });
  ipcMain.handle('nppes:count', (event, filters) => { assertTrustedSender(event); return countNppesRegistry(filters || {}); });
  ipcMain.handle('sheets:status', event => {
    assertTrustedSender(event); const state = readSheetsState();
    return { configured: !!(state?.clientId && state?.clientSecret && state?.spreadsheetUrl), connected: !!state?.tokens?.refresh_token, spreadsheetUrl: state?.spreadsheetUrl || '' };
  });
  ipcMain.handle('sheets:save-config', (event, input) => {
    assertTrustedSender(event); if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable.');
    const clientId = String(input?.clientId || '').trim(), clientSecret = String(input?.clientSecret || '').trim(), spreadsheetUrl = String(input?.spreadsheetUrl || '').trim();
    if (!clientId.endsWith('.apps.googleusercontent.com')) throw new Error('Enter a valid Google OAuth Desktop Client ID.');
    if (clientSecret.length < 8 || clientSecret.length > 500) throw new Error('Enter a valid Google OAuth client secret.');
    parseSpreadsheetId(spreadsheetUrl); const previous = readSheetsState() || {};
    writeSheetsState({ clientId, clientSecret, spreadsheetUrl, tokens: previous.clientId === clientId ? previous.tokens : null }); return { saved: true };
  });
  ipcMain.handle('sheets:connect', async event => { assertTrustedSender(event); return connectGoogleSheets(); });
  ipcMain.handle('sheets:sync', async (event, filters) => {
    assertTrustedSender(event); const state = readSheetsState();
    if (!state?.tokens?.refresh_token) throw new Error('Connect your Google account first.');
    const client = createOAuthClient(state, 'http://127.0.0.1'); client.setCredentials(state.tokens);
    client.on('tokens', tokens => { try { writeSheetsState({ ...state, tokens: { ...state.tokens, ...tokens } }); } catch {} });
    const rows = queryHospitals(filters || {}, 100000, 0);
    if (!rows.length) return { scanned: 0, appended: 0, updated: 0, duplicatesSkipped: 0 };
    return syncRows(client, state.spreadsheetUrl, rows);
  });
  ipcMain.handle('places:key-status', event => {
    assertTrustedSender(event);
    return { configured: !!readPlacesKey(), secureStorage: safeStorage.isEncryptionAvailable() };
  });
  ipcMain.handle('places:save-key', (event, rawKey) => {
    assertTrustedSender(event);
    if (typeof rawKey !== 'string' || rawKey.trim().length < 20 || rawKey.length > 300) throw new Error('Enter a valid Google Maps Platform API key.');
    savePlacesKey(rawKey.trim());
    return { configured: true };
  });
  ipcMain.handle('places:search', async (event, input) => {
    assertTrustedSender(event);
    const query = String(input?.query || '').trim();
    if (query.length < 3 || query.length > 180) throw new Error('Enter a search query between 3 and 180 characters.');
    const key = readPlacesKey();
    if (!key) throw new Error('Google Places API key is not configured. Add it in Settings first.');
    const wait = Math.max(0, 1000 - (Date.now() - lastPlacesRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastPlacesRequestAt = Date.now();
    const response = await fetch(PLACES_SEARCH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACES_FIELD_MASK },
      body: JSON.stringify({
        textQuery: query, pageSize: 20, regionCode: 'US',
        ...(typeof input?.nextPageToken === 'string' && input.nextPageToken ? { pageToken: input.nextPageToken } : {})
      }),
      signal: AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(payload?.error?.message || `Google Places returned HTTP ${response.status}`).slice(0, 500));
    // Persist Place IDs only (per Google Places policy) so a discovered place is not shown again.
    // No Google Places names, addresses, phone numbers or other place content is stored.
    const candidates = (payload.places || []).filter(place => typeof place.id === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(place.id));
    const existingIds = candidates.length
      ? db.prepare(`SELECT place_id FROM google_place_ids WHERE place_id IN (${candidates.map(() => '?').join(',')})`).all(...candidates.map(place => place.id)).map(row => row.place_id)
      : [];
    const { freshPlaces, duplicateCount } = selectUnseenPlaces(candidates, existingIds);
    const captureNewIds = db.transaction(items => {
      const insert = db.prepare('INSERT OR IGNORE INTO google_place_ids(place_id) VALUES (?)');
      for (const place of items) insert.run(place.id);
    });
    captureNewIds(freshPlaces);
    return {
      places: freshPlaces.map(place => ({
        id: place.id, name: place.displayName?.text || '', address: place.formattedAddress || '',
        phone: place.nationalPhoneNumber || '', website: place.websiteUri || '',
        mapsUrl: place.googleMapsUri || '', type: place.primaryType || '', status: place.businessStatus || ''
      })),
      duplicateCount,
      nextPageToken: payload.nextPageToken || null,
      attribution: 'Google Maps'
    };
  });
  ipcMain.handle('places:save-id', (event, placeId) => {
    assertTrustedSender(event);
    if (typeof placeId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(placeId)) throw new Error('Invalid Google Place ID.');
    db.prepare('INSERT INTO google_place_ids(place_id) VALUES (?) ON CONFLICT(place_id) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP').run(placeId);
    return { saved: true };
  });
  ipcMain.handle('external:open-url', async (event, url) => {
    assertTrustedSender(event);
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Only secure HTTPS links can be opened.');
    await shell.openExternal(parsed.toString());
    return { opened: true };
  });
  ipcMain.handle('database:backup', async event => {
    assertTrustedSender(event);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `pioneer-hospital-database-backup-${stamp}.sqlite`,
      filters: [{ name: 'SQLite database backup', extensions: ['sqlite'] }]
    });
    if (canceled || !filePath) return { cancelled: true };
    await db.backup(filePath);
    return { cancelled: false, filePath };
  });
  ipcMain.handle('database:restore', async event => {
    assertTrustedSender(event);
    const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'SQLite database backup', extensions: ['sqlite','db'] }]
    });
    if (canceled || !filePaths?.[0]) return { cancelled: true };
    return restoreDatabase(filePaths[0]);
  });
  ipcMain.handle('hospitals:export', async (event, filters) => {
    assertTrustedSender(event);
    const rows = queryHospitals(filters || {}, 100000, 0);
    if (!rows.length) return { cancelled: true, message: 'No records match these filters.' };
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, { defaultPath: 'pioneer-hospital-leads.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (canceled || !filePath) return { cancelled: true };
    const headers = Object.keys(rows[0]);
    const quote = value => {
      let text = String(value ?? '');
      if (/^[\x00-\x20]*[=+\-@]/.test(text)) text = "'" + text;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csv = [headers.map(quote).join(','), ...rows.map(row => headers.map(key => quote(row[key])).join(','))].join(String.fromCharCode(13,10));
    fs.writeFileSync(filePath, String.fromCharCode(0xFEFF) + csv, 'utf8');
    return { cancelled: false, count: rows.length, filePath };
  });
  ipcMain.handle('hospitals:export-excel', async (event, filters) => {
    assertTrustedSender(event);
    const rows = queryHospitals(filters || {}, 100000, 0);
    if (!rows.length) return { cancelled: true, message: 'No records match these filters.' };
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: 'pioneer-healthcare-leads.xls',
      filters: [{ name: 'Excel Workbook (Excel 97-2003 XML)', extensions: ['xls'] }]
    });
    if (canceled || !filePath) return { cancelled: true };
    const headers = Object.keys(rows[0]);
    const xmlEscape = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    const cell = (value, style = '') => {
      let safe = String(value ?? '');
      if (/^[\x00-\x20]*[=+\-@]/.test(safe)) safe = "'" + safe;
      return `<Cell${style ? ` ss:StyleID="${style}"` : ''}><Data ss:Type="String">${xmlEscape(safe)}</Data></Cell>`;
    };
    const headerRow = `<Row>${headers.map(key => cell(key, 'Header')).join('')}</Row>`;
    const dataRows = rows.map(row => `<Row>${headers.map(key => cell(row[key])).join('')}</Row>`).join('');
    const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles><Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center"/><Font ss:FontName="Aptos" ss:Size="10"/></Style><Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#173E73" ss:Pattern="Solid"/><Alignment ss:Vertical="Center"/></Style></Styles>
<Worksheet ss:Name="Healthcare Leads"><Table><Row ss:Height="26"/>${headerRow}${dataRows}</Table><WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><FreezePanes/><FrozenNoSplit/><SplitHorizontal>2</SplitHorizontal><TopRowBottomPane>2</TopRowBottomPane><ActivePane>2</ActivePane></WorksheetOptions></Worksheet></Workbook>`;
    fs.writeFileSync(filePath, workbook, 'utf8');
    return { cancelled: false, count: rows.length, filePath };
  });
  ipcMain.handle('nppes:export-excel', async (event, filters) => {
    assertTrustedSender(event);
    const rows = queryNppesRegistry(filters || {}, 100000, 0);
    if (!rows.length) return { cancelled: true, message: 'No NPPES records match these filters.' };
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: 'pioneer-official-nppes-registry.xls',
      filters: [{ name: 'Excel Workbook (Excel 97-2003 XML)', extensions: ['xls'] }]
    });
    if (canceled || !filePath) return { cancelled: true };
    const headers = Object.keys(rows[0]);
    const xmlEscape = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    const cell = (value, style = '') => {
      let safe = String(value ?? '');
      let firstNonControl = 0;
      while (firstNonControl < safe.length && safe.charCodeAt(firstNonControl) <= 0x20) firstNonControl++;
      if ('=+-@'.includes(safe[firstNonControl] || '')) safe = "'" + safe;
      return `<Cell${style ? ` ss:StyleID="${style}"` : ''}><Data ss:Type="String">${xmlEscape(safe)}</Data></Cell>`;
    };
    const headerRow = `<Row>${headers.map(key => cell(key, 'Header')).join('')}</Row>`;
    const dataRows = rows.map(row => `<Row>${headers.map(key => cell(row[key])).join('')}</Row>`).join('');
    const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles><Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Center"/><Font ss:FontName="Aptos" ss:Size="10"/></Style><Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#173E73" ss:Pattern="Solid"/><Alignment ss:Vertical="Center"/></Style></Styles>
<Worksheet ss:Name="Official NPPES Registry"><Table><Row ss:Height="26"/>${headerRow}${dataRows}</Table><WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><FreezePanes/><FrozenNoSplit/><SplitHorizontal>2</SplitHorizontal><TopRowBottomPane>2</TopRowBottomPane><ActivePane>2</ActivePane></WorksheetOptions></Worksheet></Workbook>`;
    fs.writeFileSync(filePath, workbook, 'utf8');
    return { cancelled: false, count: rows.length, filePath };
  });

}
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500, height: 980, minWidth: 1100, minHeight: 720, backgroundColor: '#f5f7fb',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try { const parsed = new URL(url); if (parsed.protocol === 'https:') shell.openExternal(url); } catch {}
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    initDb();
    registerIpc();
    createWindow();
    if (app.isPackaged) {
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = false;
      const sendUpdateStatus = (status, details = {}) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updater:status', { status, ...details });
      };
      autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));
      autoUpdater.on('update-available', info => sendUpdateStatus('available', { version: info.version }));
      autoUpdater.on('update-not-available', info => sendUpdateStatus('not-available', { version: info.version }));
      autoUpdater.on('download-progress', progress => sendUpdateStatus('downloading', { percent: Math.round(progress.percent || 0) }));
      autoUpdater.on('update-downloaded', info => { updateDownloaded = true; sendUpdateStatus('downloaded', { version: info.version }); });
      autoUpdater.on('error', error => {
        sendUpdateStatus('error', { message: String(error?.message || error) });
        try {
          const logPath = path.join(app.getPath('userData'), 'updater-errors.log');
          fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${String(error?.stack || error)}\\n`, 'utf8');
        } catch {}
      });
      autoUpdater.checkForUpdatesAndNotify().catch(error => {
        try { fs.appendFileSync(path.join(app.getPath('userData'), 'updater-errors.log'), `[${new Date().toISOString()}] ${String(error?.stack || error)}\\n`, 'utf8'); } catch {}
      });
    }
  });
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { try { if (db?.open) db.close(); } catch {} });
}
