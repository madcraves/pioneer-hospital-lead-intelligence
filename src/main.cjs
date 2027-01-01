'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { autoUpdater } = require('electron-updater');
const { normalizeCmsRow, isValidHospitalRecord, normalizeNppesRow, isValidNppesHospitalRecord } = require('./cms-utils.cjs');
const { CMS_DATASET_PAGE, findCmsCsvUrl, parseCsv } = require('./cms-source.cjs');
const { validateHospitalDatabase } = require('./database-safety.cjs');
const { dedupeSavedPlaces } = require('./places-dedupe.cjs');
const { normalizeNppesLeadRow, isValidNppesLeadRecord } = require('./nppes-leads.cjs');
const { lookupNpi } = require('./npi-lookup.cjs');
const { MailboxService } = require('./mailbox-service.cjs');
const { isValidFacilityId } = require('./record-id.cjs');
const { extractEmails, isValidEmail, candidateContactPaths, isPublicHttpUrl, isAllowedByRobots } = require('./email-discovery.cjs');
const { fetchCmsCliniciansPage, normalizeCmsClinicianRow, isValidCmsClinicianRecord } = require('./cms-clinicians-source.cjs');
const { LEAD_SCORE_SQL } = require('./lead-scoring.cjs');

const APP_ID = 'com.pioneerbilling.hospitalleads';
const PLACES_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
// Temporary demo credential. Replace with a restricted backend-managed key before production distribution.
const DEMO_PLACES_API_KEY = 'AIzaSyAbWUjvlfnD4IpoQxOfUE4S2GCsOo-FU9Q';
const PLACES_FIELD_MASK = [
  'places.id','places.displayName','places.formattedAddress','places.nationalPhoneNumber',
  'places.websiteUri','places.googleMapsUri','places.primaryType','places.businessStatus','nextPageToken'
].join(',');
const US_STATES = [
  ['AL','Alabama'],['AK','Alaska'],['AZ','Arizona'],['AR','Arkansas'],['CA','California'],['CO','Colorado'],['CT','Connecticut'],['DE','Delaware'],['FL','Florida'],['GA','Georgia'],['HI','Hawaii'],['ID','Idaho'],['IL','Illinois'],['IN','Indiana'],['IA','Iowa'],['KS','Kansas'],['KY','Kentucky'],['LA','Louisiana'],['ME','Maine'],['MD','Maryland'],['MA','Massachusetts'],['MI','Michigan'],['MN','Minnesota'],['MS','Mississippi'],['MO','Missouri'],['MT','Montana'],['NE','Nebraska'],['NV','Nevada'],['NH','New Hampshire'],['NJ','New Jersey'],['NM','New Mexico'],['NY','New York'],['NC','North Carolina'],['ND','North Dakota'],['OH','Ohio'],['OK','Oklahoma'],['OR','Oregon'],['PA','Pennsylvania'],['RI','Rhode Island'],['SC','South Carolina'],['SD','South Dakota'],['TN','Tennessee'],['TX','Texas'],['UT','Utah'],['VT','Vermont'],['VA','Virginia'],['WA','Washington'],['WV','West Virginia'],['WI','Wisconsin'],['WY','Wyoming'],['DC','District of Columbia']
];
let db, mainWindow, mailboxService, lastPlacesRequestAt = 0, updateDownloaded = false, updateInstallTimer = null;

function dataDir() {
  const dir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function databaseFilePath() { return path.join(dataDir(), 'pioneer-hospitals.sqlite'); }
function callingAppPreferencePath() { return path.join(app.getPath('userData'), 'calling-app-preference.json'); }
function readCallingAppPreference() {
  try {
    const value = JSON.parse(fs.readFileSync(callingAppPreferencePath(), 'utf8'));
    return ['windows', 'sip', 'whatsapp'].includes(value?.app) ? value.app : null;
  } catch { return null; }
}
function saveCallingAppPreference(appId) {
  if (!['windows', 'sip', 'whatsapp'].includes(appId)) throw new Error('Invalid calling app preference.');
  const target = callingAppPreferencePath();
  const temp = target + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ app: appId, savedAt: new Date().toISOString() }), { mode: 0o600 });
  fs.renameSync(temp, target);
}
function initDb() {
  try { fs.rmSync(path.join(app.getPath('userData'), 'google-sheets-state.enc'), { force: true }); } catch {}
  db = new Database(databaseFilePath());
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS hospitals (
      facility_id TEXT PRIMARY KEY, facility_name TEXT NOT NULL, address TEXT, city TEXT,
      state TEXT, zip_code TEXT, county TEXT, phone TEXT, hospital_type TEXT, taxonomy_code TEXT NOT NULL DEFAULT '',
      ownership TEXT, sole_proprietor TEXT NOT NULL DEFAULT '', rating TEXT, website TEXT,
      source TEXT NOT NULL DEFAULT 'CMS Hospital General Information',
      source_updated_at TEXT, enumeration_date TEXT, npi_last_updated_date TEXT,
      imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
    CREATE TABLE IF NOT EXISTS google_saved_places (
      place_id TEXT PRIMARY KEY, saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS email_leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT, facility_id TEXT NOT NULL DEFAULT '',
      lead_name TEXT NOT NULL DEFAULT '', organization TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL, email_normalized TEXT NOT NULL UNIQUE, phone TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'Manual', source_url TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', maps_url TEXT NOT NULL DEFAULT '', place_id TEXT NOT NULL DEFAULT '',
      added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, notes TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_email_leads_added ON email_leads(added_at DESC);
    CREATE TABLE IF NOT EXISTS lead_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      facility_id TEXT NOT NULL,
      activity_type TEXT NOT NULL CHECK(activity_type IN ('Call','Email','Meeting','Note','Status change','Follow-up')),
      subject TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      outcome TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(facility_id) REFERENCES hospitals(facility_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_lead_activities_lead_date ON lead_activities(facility_id,created_at DESC);
  `);
  const emailLeadColumns = new Set(db.pragma('table_info(email_leads)').map(column => column.name));
  for (const [column, definition] of [['address',"TEXT NOT NULL DEFAULT ''"],['city',"TEXT NOT NULL DEFAULT ''"],['state',"TEXT NOT NULL DEFAULT ''"],['website',"TEXT NOT NULL DEFAULT ''"],['maps_url',"TEXT NOT NULL DEFAULT ''"],['place_id',"TEXT NOT NULL DEFAULT ''"]]) if (!emailLeadColumns.has(column)) db.exec(`ALTER TABLE email_leads ADD COLUMN ${column} ${definition}`);
  const hospitalColumns = new Set(db.pragma('table_info(hospitals)').map(column => column.name));
  if (!hospitalColumns.has('sole_proprietor')) db.exec("ALTER TABLE hospitals ADD COLUMN sole_proprietor TEXT NOT NULL DEFAULT ''");
  if (!hospitalColumns.has('lead_status')) db.exec("ALTER TABLE hospitals ADD COLUMN lead_status TEXT NOT NULL DEFAULT 'New'");
  if (!hospitalColumns.has('lead_notes')) db.exec("ALTER TABLE hospitals ADD COLUMN lead_notes TEXT NOT NULL DEFAULT ''");
  if (!hospitalColumns.has('follow_up_date')) db.exec("ALTER TABLE hospitals ADD COLUMN follow_up_date TEXT");
  if (!hospitalColumns.has('contact_email')) db.exec("ALTER TABLE hospitals ADD COLUMN contact_email TEXT NOT NULL DEFAULT ''");
  if (!hospitalColumns.has('contact_verified_at')) db.exec("ALTER TABLE hospitals ADD COLUMN contact_verified_at TEXT");
  if (!hospitalColumns.has('is_saved')) db.exec('ALTER TABLE hospitals ADD COLUMN is_saved INTEGER NOT NULL DEFAULT 0');
  if (!hospitalColumns.has('is_called')) db.exec('ALTER TABLE hospitals ADD COLUMN is_called INTEGER NOT NULL DEFAULT 0');
  if (!hospitalColumns.has('called_at')) db.exec('ALTER TABLE hospitals ADD COLUMN called_at TEXT');
  if (!hospitalColumns.has('discovered_emails')) db.exec("ALTER TABLE hospitals ADD COLUMN discovered_emails TEXT NOT NULL DEFAULT '[]'");
  if (!hospitalColumns.has('email_source_url')) db.exec("ALTER TABLE hospitals ADD COLUMN email_source_url TEXT NOT NULL DEFAULT ''");
  if (!hospitalColumns.has('taxonomy_code')) db.exec("ALTER TABLE hospitals ADD COLUMN taxonomy_code TEXT NOT NULL DEFAULT ''");
  if (!hospitalColumns.has('enumeration_date')) db.exec('ALTER TABLE hospitals ADD COLUMN enumeration_date TEXT');
  if (!hospitalColumns.has('npi_last_updated_date')) db.exec('ALTER TABLE hospitals ADD COLUMN npi_last_updated_date TEXT');

  // Index the high-frequency lead filters and month selectors so list/count requests
  // do not repeatedly scan the full nationwide registry.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_hospitals_active_state_name ON hospitals(is_called,state,facility_name,facility_id);
    CREATE INDEX IF NOT EXISTS idx_hospitals_saved_active ON hospitals(is_saved,is_called,state,facility_name);
    CREATE INDEX IF NOT EXISTS idx_hospitals_sole_active ON hospitals(sole_proprietor,is_called,state,facility_name);
    CREATE INDEX IF NOT EXISTS idx_hospitals_followup_active ON hospitals(is_called,follow_up_date);
    CREATE INDEX IF NOT EXISTS idx_hospitals_source_active ON hospitals(is_called,source,state,facility_name);
    CREATE INDEX IF NOT EXISTS idx_hospitals_enum_month ON hospitals(strftime('%Y-%m',enumeration_date));
    CREATE INDEX IF NOT EXISTS idx_hospitals_updated_month ON hospitals(strftime('%Y-%m',npi_last_updated_date));
    CREATE INDEX IF NOT EXISTS idx_hospitals_import_month ON hospitals(strftime('%Y-%m',imported_at));
    CREATE INDEX IF NOT EXISTS idx_hospitals_imported_at ON hospitals(imported_at);
  `);
}
function saveEmailLead(input = {}) {
  const email = String(input.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) return false;
  db.prepare(`INSERT INTO email_leads(facility_id,lead_name,organization,email,email_normalized,phone,source,source_url,address,city,state,website,maps_url,place_id,notes)
    VALUES (@facility_id,@lead_name,@organization,@email,@email_normalized,@phone,@source,@source_url,@address,@city,@state,@website,@maps_url,@place_id,@notes)
    ON CONFLICT(email_normalized) DO UPDATE SET
      facility_id=CASE WHEN email_leads.facility_id='' THEN excluded.facility_id ELSE email_leads.facility_id END,
      lead_name=CASE WHEN email_leads.lead_name='' THEN excluded.lead_name ELSE email_leads.lead_name END,
      organization=CASE WHEN email_leads.organization='' THEN excluded.organization ELSE email_leads.organization END,
      phone=CASE WHEN email_leads.phone='' THEN excluded.phone ELSE email_leads.phone END,
      source_url=CASE WHEN email_leads.source_url='' THEN excluded.source_url ELSE email_leads.source_url END,
      address=CASE WHEN email_leads.address='' THEN excluded.address ELSE email_leads.address END,
      city=CASE WHEN email_leads.city='' THEN excluded.city ELSE email_leads.city END,
      state=CASE WHEN email_leads.state='' THEN excluded.state ELSE email_leads.state END,
      website=CASE WHEN email_leads.website='' THEN excluded.website ELSE email_leads.website END,
      maps_url=CASE WHEN email_leads.maps_url='' THEN excluded.maps_url ELSE email_leads.maps_url END,
      place_id=CASE WHEN email_leads.place_id='' THEN excluded.place_id ELSE email_leads.place_id END`).run({
        facility_id:String(input.facilityId || '').slice(0,120), lead_name:String(input.name || '').slice(0,200),
        organization:String(input.organization || '').slice(0,200), email, email_normalized:email,
        phone:String(input.phone || '').slice(0,40), source:String(input.source || 'Manual').slice(0,100),
        source_url:String(input.sourceUrl || '').slice(0,500), address:String(input.address || '').slice(0,300), city:String(input.city || '').slice(0,120), state:String(input.state || '').slice(0,80), website:String(input.website || '').slice(0,500), maps_url:String(input.mapsUrl || '').slice(0,500), place_id:String(input.placeId || '').slice(0,200), notes:String(input.notes || '').slice(0,2000)
      });
  return true;
}
function syncHospitalEmailLead(facilityId, email, source = 'Healthcare lead database', sourceUrl = '') {
  const lead = db.prepare('SELECT facility_name,phone FROM hospitals WHERE facility_id=?').get(facilityId);
  if (!lead || !email) return false;
  return saveEmailLead({facilityId,name:lead.facility_name,organization:lead.facility_name,phone:lead.phone,email,source,sourceUrl});
}
function backfillEmailLeads() {
  const invalidRows = db.prepare('SELECT id,email FROM email_leads').all().filter(row => !isValidEmail(row.email));
  if (invalidRows.length) {
    const removeInvalid = db.prepare('DELETE FROM email_leads WHERE id=?');
    db.transaction(rows => { for (const row of rows) removeInvalid.run(row.id); })(invalidRows);
  }
  const rows = db.prepare('SELECT facility_id,facility_name,phone,contact_email,discovered_emails,email_source_url FROM hospitals WHERE COALESCE(contact_email,\'\')<>\'\' OR COALESCE(discovered_emails,\'[]\')<>\'[]\'').all();
  for (const row of rows) {
    if (row.contact_email) syncHospitalEmailLead(row.facility_id,row.contact_email,'Existing saved contact email',row.email_source_url);
    try { for (const email of JSON.parse(row.discovered_emails || '[]')) syncHospitalEmailLead(row.facility_id,email,'Previously discovered public email',row.email_source_url); } catch {}
  }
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
      (facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,source_updated_at,enumeration_date,npi_last_updated_date)
      VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@county,@phone,@hospital_type,@ownership,@rating,@website,'NPPES NPI Registry',@source_updated_at,@enumeration_date,@npi_last_updated_date)
      ON CONFLICT(facility_id) DO UPDATE SET facility_name=excluded.facility_name,address=excluded.address,
      city=excluded.city,state=excluded.state,zip_code=excluded.zip_code,phone=excluded.phone,
      hospital_type=excluded.hospital_type,source_updated_at=excluded.source_updated_at,
      enumeration_date=excluded.enumeration_date,npi_last_updated_date=excluded.npi_last_updated_date,imported_at=CURRENT_TIMESTAMP`);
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


async function lookupNpiRecord(input = {}) {
  const npi = String(input.npi || '').trim();
  return lookupNpi(npi);
}

async function searchNppesLeads(input = {}) {
  const category = String(input.category || '').trim().toLowerCase();
  const state = String(input.state || '').trim().toUpperCase();
  const city = String(input.city || '').trim().slice(0, 80);
  const specialty = String(input.specialty || '').trim().slice(0, 80);
  if (!['clinic', 'doctor'].includes(category)) throw new Error('Choose Clinic or Individual Doctor.');
  if (state !== 'ALL' && !US_STATES.some(([code]) => code === state)) throw new Error('Choose a valid US state, DC, or All States.');
  if (city && city.length < 2) throw new Error('Enter at least two characters for the city.');
  const enumerationType = category === 'clinic' ? 'NPI-2' : 'NPI-1';
  // An empty doctor specialty means all NPI-1 individual providers, across every reported taxonomy.
  const taxonomy = category === 'clinic' ? 'Clinic/Center' : specialty;
  const records = [];
  let fetched = 0, total = 0;
  for (let skip = 0; skip <= 1000; skip += 200) {
    const url = new URL('https://npiregistry.cms.hhs.gov/api/');
    url.searchParams.set('version', '2.1');
    url.searchParams.set('enumeration_type', enumerationType);
    if (taxonomy) url.searchParams.set('taxonomy_description', taxonomy);
    if (state !== 'ALL') url.searchParams.set('state', state);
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
  const duplicatesInResponse = records.length - uniqueRecords.length;
  if (!uniqueRecords.length) return { saved: 0, newRecords: 0, refreshedRecords: 0, duplicatesInResponse, fetched, total, capped: total > 1200, category, taxonomy, state, city };
  const existingCount = Number(db.prepare(`SELECT COUNT(*) AS count FROM hospitals WHERE facility_id IN (${uniqueRecords.map(() => '?').join(',')})`).get(...uniqueRecords.map(record => record.facility_id)).count || 0);
  const newRecords = uniqueRecords.length - existingCount;
  const upsert = db.prepare(`INSERT INTO hospitals
    (facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,taxonomy_code,ownership,sole_proprietor,rating,website,source,source_updated_at,enumeration_date,npi_last_updated_date)
    VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@county,@phone,@hospital_type,@taxonomy_code,@ownership,@sole_proprietor,@rating,@website,'NPPES NPI Registry',@source_updated_at,@enumeration_date,@npi_last_updated_date)
    ON CONFLICT(facility_id) DO UPDATE SET facility_name=excluded.facility_name,address=excluded.address,
    city=excluded.city,state=excluded.state,zip_code=excluded.zip_code,phone=excluded.phone,
    hospital_type=excluded.hospital_type,taxonomy_code=excluded.taxonomy_code,ownership=excluded.ownership,sole_proprietor=excluded.sole_proprietor,source_updated_at=excluded.source_updated_at,
    enumeration_date=excluded.enumeration_date,npi_last_updated_date=excluded.npi_last_updated_date,imported_at=CURRENT_TIMESTAMP`);
  const saved = db.transaction(items => { for (const item of items) upsert.run(item); return items.length; })(uniqueRecords);
  return { saved, newRecords, refreshedRecords: saved - newRecords, duplicatesInResponse, fetched, total, capped: total > 1200, category, taxonomy, state, city };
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
  if (filters.type) { clauses.push('hospital_type=@type'); params.type = String(filters.type).slice(0,200); }
  if (filters.leadStatus) { clauses.push('lead_status=@leadStatus'); params.leadStatus = String(filters.leadStatus).slice(0,40); }
  if (filters.followUp === 'overdue') clauses.push("follow_up_date < date('now','localtime') AND follow_up_date IS NOT NULL");
  else if (filters.followUp === 'today') clauses.push("follow_up_date = date('now','localtime')");
  else if (filters.followUp === 'upcoming') clauses.push("follow_up_date > date('now','localtime')");
  else if (filters.followUp === 'none') clauses.push("(follow_up_date IS NULL OR follow_up_date='')");
  if (filters.source) { clauses.push('source=@source'); params.source = String(filters.source).slice(0,100); }
  if (filters.savedOnly === true) clauses.push('is_saved=1');
  if (filters.soleProprietorOnly === true) clauses.push("sole_proprietor='YES'");
  if (filters.calledOnly === true) clauses.push('is_called=1');
  else clauses.push('is_called=0');
  const dateField = ({ enumeration_date: 'enumeration_date', npi_last_updated_date: 'npi_last_updated_date', imported_at: 'imported_at' })[String(filters.dateField || 'enumeration_date')] || 'enumeration_date';
  const dateFrom = String(filters.dateFrom || '').trim();
  const dateTo = String(filters.dateTo || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) { clauses.push("date(" + dateField + ")>=date(@dateFrom)"); params.dateFrom = dateFrom; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) { clauses.push("date(" + dateField + ")<=date(@dateTo)"); params.dateTo = dateTo; }
  const freshnessDays = Number(filters.freshnessDays);
  if ([7,30,90].includes(freshnessDays)) { clauses.push("imported_at >= datetime('now', '-' || @freshnessDays || ' days')"); params.freshnessDays = freshnessDays; }
  if (filters.search) {
    clauses.push('(facility_name LIKE @search OR city LIKE @search OR zip_code LIKE @search OR facility_id LIKE @search)');
    params.search = `%${String(filters.search).slice(0,120)}%`;
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}
async function searchCmsClinicians(input = {}) {
  const state = String(input.state || '').trim().toUpperCase();
  const city = String(input.city || '').trim().slice(0, 80);
  const specialty = String(input.specialty || '').trim().slice(0, 80);
  if (state !== 'ALL' && !US_STATES.some(([code]) => code === state)) throw new Error('Choose a valid US state, DC, or All States.');
  if (specialty.length < 2) throw new Error('Enter a physician specialty to search the CMS Doctors & Clinicians dataset.');
  const run = db.prepare("INSERT INTO import_runs(source,status) VALUES ('CMS Doctors and Clinicians','running')").run();
  const importedAt = new Date().toISOString();
  const unique = new Map();
  let fetched = 0, total = 0, pages = 0;
  const maxRows = 20000, pageSize = 2000;
  try {
    for (let offset = 0; offset < maxRows; offset += pageSize) {
      const page = await fetchCmsCliniciansPage({ state: state === 'ALL' ? '' : state, specialty, offset, size: pageSize });
      pages++; total = page.total || total; fetched += page.rows.length;
      for (const row of page.rows) {
        const record = normalizeCmsClinicianRow(row, importedAt);
        if (!isValidCmsClinicianRecord(record)) continue;
        if (city && !record.city.toLowerCase().includes(city.toLowerCase())) continue;
        unique.set(record.facility_id, record);
      }
      if (page.rows.length < pageSize || offset + page.rows.length >= total) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const records = [...unique.values()];
    if (!records.length) throw new Error('CMS returned no matching clinician records. Try another specialty or city.');
    const existing = Number(db.prepare('SELECT COUNT(*) AS count FROM hospitals WHERE facility_id IN (' + records.map(() => '?').join(',') + ')').get(...records.map(r => r.facility_id)).count || 0);
    const upsert = db.prepare(`INSERT INTO hospitals
      (facility_id,facility_name,address,city,state,zip_code,phone,hospital_type,ownership,source,source_updated_at)
      VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@phone,@hospital_type,'NPI-1','CMS Doctors and Clinicians',@source_updated_at)
      ON CONFLICT(facility_id) DO UPDATE SET facility_name=excluded.facility_name,
      address=CASE WHEN excluded.address<>'' THEN excluded.address ELSE hospitals.address END,
      city=CASE WHEN excluded.city<>'' THEN excluded.city ELSE hospitals.city END,
      state=excluded.state,zip_code=CASE WHEN excluded.zip_code<>'' THEN excluded.zip_code ELSE hospitals.zip_code END,
      phone=CASE WHEN excluded.phone<>'' THEN excluded.phone ELSE hospitals.phone END,
      hospital_type=excluded.hospital_type,source='CMS Doctors and Clinicians',
      source_updated_at=excluded.source_updated_at,imported_at=CURRENT_TIMESTAMP`);
    const saved = db.transaction(items => { for (const record of items) upsert.run(record); return items.length; })(records);
    const capped = total > maxRows && fetched >= maxRows;
    const details = `CMS Doctors & Clinicians: ${fetched} rows checked across ${pages} page(s); ${saved} unique NPI records saved for ${state} / ${specialty}.${capped ? ' Search capped at 20,000 rows; narrow by city.' : ''}`;
    db.prepare('UPDATE import_runs SET finished_at=CURRENT_TIMESTAMP,imported=?,status=?,details=? WHERE id=?').run(saved, capped ? 'partial' : 'success', details, run.lastInsertRowid);
    return { saved, newRecords: Math.max(0, saved - existing), refreshedRecords: Math.min(saved, existing), fetched, total, pages, capped, state, city, specialty, source: 'CMS Doctors and Clinicians' };
  } catch (error) {
    db.prepare("UPDATE import_runs SET finished_at=CURRENT_TIMESTAMP,status='failed',details=? WHERE id=?").run(String(error.message || error).slice(0, 1000), run.lastInsertRowid);
    throw error;
  }
}
function nppesRegistryFilter(filters = {}) {
  const clauses = ["source IN ('NPPES NPI Registry','CMS Doctors and Clinicians')"];
  const params = {};
  const state = String(filters.state || '').trim().toUpperCase();
  const city = String(filters.city || '').trim().slice(0, 80);
  const category = String(filters.category || '').trim().toLowerCase();
  const specialty = String(filters.specialty || '').trim().slice(0, 80);
  if (filters.calledOnly === true) clauses.push('is_called=1');
  else clauses.push('is_called=0');
  const dateField = ({ enumeration_date: 'enumeration_date', npi_last_updated_date: 'npi_last_updated_date', imported_at: 'imported_at' })[String(filters.dateField || 'enumeration_date')] || 'enumeration_date';
  const dateMonth = String(filters.dateMonth || filters.importMonth || '');
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(dateMonth)) { clauses.push("strftime('%Y-%m', " + dateField + ")=@dateMonth"); params.dateMonth = dateMonth; }
  if (state && state !== 'ALL' && US_STATES.some(([code]) => code === state)) { clauses.push('state=@state'); params.state = state; }
  if (city) { clauses.push('city LIKE @city'); params.city = '%' + city + '%'; }
  if (category === 'clinic') { clauses.push("ownership='NPI-2'"); clauses.push("hospital_type LIKE '%Clinic/Center%'"); }
  else if (category === 'doctor') {
    clauses.push("ownership='NPI-1'");
    if (specialty) { clauses.push('hospital_type LIKE @specialty'); params.specialty = '%' + specialty + '%'; }
  }
  return { where: 'WHERE ' + clauses.join(' AND '), params };
}
function queryNppesRegistry(filters = {}, limit = 200, offset = 0) {
  const { where, params } = nppesRegistryFilter(filters);
  const rowLimit = Math.max(1, Math.min(100000, Math.trunc(Number(limit) || 200)));
  const rowOffset = Math.max(0, Math.min(1000000, Math.trunc(Number(offset) || 0)));
  const sql = `SELECT facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,taxonomy_code,ownership,sole_proprietor,rating,website,source,imported_at,enumeration_date,npi_last_updated_date,lead_status,lead_notes,follow_up_date,contact_email,contact_verified_at,is_saved,discovered_emails,email_source_url,
    ${LEAD_SCORE_SQL} AS lead_score
    FROM hospitals ` + where + ' ORDER BY state,city,facility_name,facility_id LIMIT @rowLimit OFFSET @rowOffset';
  return db.prepare(sql).all({ ...params, rowLimit, rowOffset });
}
function countNppesRegistry(filters = {}) {
  const { where, params } = nppesRegistryFilter(filters);
  return db.prepare('SELECT COUNT(*) AS count FROM hospitals ' + where).get(params).count;
}
function queryHospitals(filters = {}, limit = 200, offset = 0) {
  const { where, params } = hospitalFilter(filters);
  const rowLimit = Math.max(1, Math.min(100000, Math.trunc(Number(limit) || 200)));
  const rowOffset = Math.max(0, Math.min(1000000, Math.trunc(Number(offset) || 0)));
  return db.prepare(`SELECT facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,sole_proprietor,rating,website,source,imported_at,enumeration_date,npi_last_updated_date,lead_status,lead_notes,follow_up_date,contact_email,contact_verified_at,is_saved,
    ${LEAD_SCORE_SQL} AS lead_score
    FROM hospitals ${where} ORDER BY lead_score DESC,state,facility_name,facility_id LIMIT @rowLimit OFFSET @rowOffset`).all({ ...params, rowLimit, rowOffset });
}
function countHospitals(filters = {}) {
  const { where, params } = hospitalFilter(filters);
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM hospitals ${where}`).get(params).count || 0);
}
function keyPath() { return path.join(app.getPath('userData'), 'google-places-key.enc'); }
function writeEncryptedFile(filePath, value, unavailableMessage) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error(unavailableMessage || 'Windows secure storage is unavailable.');
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });
  const encrypted = safeStorage.encryptString(String(value));
  const temporaryPath = filePath + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(temporaryPath, encrypted, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try { if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath); } catch {}
    throw error;
  }
}
function readPlacesKey() {
  if (DEMO_PLACES_API_KEY) return DEMO_PLACES_API_KEY;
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
  ipcMain.handle('dialer:choose-and-call', async (event, input) => {
    assertTrustedSender(event);
    const rawNumber = typeof input === 'object' && input ? input.number : input;
    const forceChooser = Boolean(input && typeof input === 'object' && input.changeApp);
    // All outbound calls are for US leads: normalize 10-digit numbers to +1,
    // preserve already-normalized +1 numbers, and reject non-US country codes.
    const rawPhone = String(rawNumber || '').trim();
    const digits = rawPhone.replace(/\D/g, '');
    let number = '';
    if (digits.length === 10) number = '+1' + digits;
    else if (digits.length === 11 && digits.startsWith('1')) number = '+' + digits;
    if (!number) throw new Error('Only valid US phone numbers are supported. Enter a 10-digit US number or a number starting with +1.');

    let selectedApp = forceChooser ? null : readCallingAppPreference();
    if (!selectedApp) {
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: 'Choose calling app',
        message: 'Which calling app should handle this number?',
        detail: 'Your selection will be remembered on this computer. To change it later, right-click any lead phone button and choose another app.',
        buttons: ['Windows default phone app', 'SIP softphone (MicroSIP or another SIP app)', 'WhatsApp', 'Cancel'],
        defaultId: 0, cancelId: 3, noLink: true
      });
      if (choice.response === 3) return { cancelled: true };
      selectedApp = ['windows', 'sip', 'whatsapp'][choice.response];
      saveCallingAppPreference(selectedApp);
    }

    if (selectedApp === 'whatsapp') {
      const whatsappUrl = 'https://wa.me/' + number.replace(/^\+/, '');
      await shell.openExternal(whatsappUrl);
      return { cancelled: false, app: 'whatsapp', remembered: true, url: whatsappUrl };
    }
    const scheme = selectedApp === 'sip' ? 'sip:' : 'tel:';
    await shell.openExternal(scheme + number);
    return { cancelled: false, app: selectedApp, remembered: true, scheme };
  });
  ipcMain.handle('mailbox:status', event => { assertTrustedSender(event); return mailboxService.getStatus(); });
  ipcMain.handle('mailbox:save-account', async (event, input) => { assertTrustedSender(event); return mailboxService.saveAccount(input || {}); });
  ipcMain.handle('mailbox:remove-account', async event => { assertTrustedSender(event); return mailboxService.removeAccount(); });
  ipcMain.handle('mailbox:test', async event => { assertTrustedSender(event); return mailboxService.testConnection(); });
  ipcMain.handle('mailbox:deliverability', async event => { assertTrustedSender(event); return mailboxService.checkDeliverability(); });
  ipcMain.handle('mailbox:folders', async event => { assertTrustedSender(event); return mailboxService.listFolders(); });
  ipcMain.handle('mailbox:list', async (event, input) => { assertTrustedSender(event); return mailboxService.listMessages(input?.folder, input?.limit, input?.offset, input?.query, input?.unreadOnly); });
  ipcMain.handle('mailbox:read', async (event, input) => { assertTrustedSender(event); return mailboxService.readMessage(input?.folder, input?.uid); });
  ipcMain.handle('mailbox:mark-seen', async (event, input) => { assertTrustedSender(event); return mailboxService.setSeen(input?.folder, input?.uid, input?.seen); });
  ipcMain.handle('mailbox:mark-all-read', async (event, input) => { assertTrustedSender(event); return mailboxService.markAllRead(input?.folder); });
  ipcMain.handle('mailbox:move', async (event, input) => { assertTrustedSender(event); return mailboxService.moveMessage(input?.folder, input?.uid, input?.action); });
  ipcMain.handle('mailbox:save-attachment', async (event, input) => {
    assertTrustedSender(event);
    const attachment = await mailboxService.getAttachment(input?.folder, input?.uid, input?.index);
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: attachment.filename,
      filters: [{ name: 'All files', extensions: ['*'] }]
    });
    if (result.canceled || !result.filePath) return { cancelled: true };
    fs.writeFileSync(result.filePath, Buffer.from(attachment.content, 'base64'));
    return { cancelled: false, filePath: result.filePath };
  });
  ipcMain.handle('mailbox:save-draft', async (event, input) => { assertTrustedSender(event); return mailboxService.saveDraft(input || {}); });
  ipcMain.handle('mailbox:send', async (event, input) => { assertTrustedSender(event); return mailboxService.send(input || {}); });
  ipcMain.handle('mailbox:choose-attachments', async event => {
    assertTrustedSender(event);
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile','multiSelections'] });
    if (result.canceled) return [];
    return result.filePaths.slice(0, 10).map(filePath => ({ path: filePath, name: path.basename(filePath) }));
  });
  ipcMain.handle('app:version', event => {
    assertTrustedSender(event);
    return app.getVersion();
  });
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
      followUpsToday: db.prepare("SELECT COUNT(*) n FROM hospitals WHERE follow_up_date=date('now','localtime')").get().n,
      followUpsOverdue: db.prepare("SELECT COUNT(*) n FROM hospitals WHERE follow_up_date < date('now','localtime')").get().n,
      highPotential: db.prepare(`SELECT COUNT(*) n FROM hospitals WHERE ${LEAD_SCORE_SQL} >= 70`).get().n,
      lastImport: db.prepare("SELECT started_at,finished_at,status,imported,details FROM import_runs WHERE source='CMS Hospital General Information' ORDER BY id DESC LIMIT 1").get() || null
    };
  });
  ipcMain.handle('hospitals:list', (event, input) => {
    assertTrustedSender(event);
    const request = input || {};
    return queryHospitals(request, request.limit, request.offset);
  });
  ipcMain.handle('hospitals:count', (event, filters) => { assertTrustedSender(event); return countHospitals(filters || {}); });
  ipcMain.handle('hospitals:sole-proprietors:count', event => { assertTrustedSender(event); return Number(db.prepare("SELECT COUNT(*) AS count FROM hospitals WHERE sole_proprietor='YES' AND is_called=0").get().count || 0); });
  ipcMain.handle('hospitals:set-called', (event, input) => {
    assertTrustedSender(event);
    const id = String(input?.facilityId || '').trim();
    const called = input?.called === true;
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    const lead = db.prepare('SELECT facility_name FROM hospitals WHERE facility_id=?').get(id);
    if (!lead) throw new Error('Hospital record was not found.');
    const update = db.prepare('UPDATE hospitals SET is_called=?,called_at=? WHERE facility_id=?').run(called ? 1 : 0, called ? new Date().toISOString() : null, id);
    if (!update.changes) throw new Error('Hospital record was not updated.');
    if (called) db.prepare("INSERT INTO lead_activities(facility_id,activity_type,subject,details,outcome) VALUES (?,'Call','Call initiated','Dialer opened from the lead record.','Dialer launched')").run(id);
    else db.prepare("INSERT INTO lead_activities(facility_id,activity_type,subject,details,outcome) VALUES (?,'Note','Lead restored','Lead moved back to active leads.','Restored')").run(id);
    return { called, calledAt: called ? db.prepare('SELECT called_at FROM hospitals WHERE facility_id=?').get(id).called_at : null };
  });
  ipcMain.handle('hospitals:called-list', event => {
    assertTrustedSender(event);
    return db.prepare(`SELECT facility_id,facility_name,address,city,state,zip_code,phone,hospital_type,source,contact_email,called_at,lead_status,lead_notes FROM hospitals WHERE is_called=1 ORDER BY called_at DESC,facility_name LIMIT 10000`).all();
  });
  ipcMain.handle('hospitals:set-saved', (event, input) => {
    assertTrustedSender(event);
    const id = String(input?.facilityId || '').trim();
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    const saved = input?.saved === true ? 1 : 0;
    const result = db.prepare('UPDATE hospitals SET is_saved=? WHERE facility_id=?').run(saved, id);
    if (!result.changes) throw new Error('Hospital record was not found.');
    return { saved: Boolean(saved) };
  });
  ipcMain.handle('hospitals:states', event => { assertTrustedSender(event); return US_STATES.map(([code,name]) => ({code,name})); });
  ipcMain.handle('hospitals:types', event => { assertTrustedSender(event); return db.prepare("SELECT DISTINCT TRIM(hospital_type) AS type FROM hospitals WHERE hospital_type IS NOT NULL AND TRIM(hospital_type)<>'' ORDER BY type COLLATE NOCASE").all().map(row => row.type); });
  ipcMain.handle('hospitals:discover-website', async (event, input) => {
    assertTrustedSender(event);
    const id = String(input?.facilityId || '').trim();
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    const lead = db.prepare('SELECT facility_name,address,city,state,zip_code,website FROM hospitals WHERE facility_id=?').get(id);
    if (!lead) throw new Error('Hospital record was not found.');
    if (lead.website && !input?.force) return { website: lead.website, existing: true, confidence: 1, message: 'A website is already saved for this lead.' };
    const key = readPlacesKey();
    if (!key) throw new Error('Automatic website discovery needs your Google Places API key. Add it in Settings first.');
    const query = [lead.facility_name, lead.address, lead.city, lead.state, lead.zip_code, 'healthcare official website'].filter(Boolean).join(' ').slice(0, 180);
    const wait = Math.max(0, 1000 - (Date.now() - lastPlacesRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastPlacesRequestAt = Date.now();
    const response = await fetch(PLACES_SEARCH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACES_FIELD_MASK },
      body: JSON.stringify({ textQuery: query, pageSize: 8, regionCode: 'US' }),
      signal: AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(payload?.error?.message || `Google Places returned HTTP ${response.status}`).slice(0, 500));
    const normalize = value => String(value || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
    const nameTokens = normalize(lead.facility_name).split(/\s+/).filter(token => token.length > 2 && !['hospital','clinic','center','centre','medical','health','healthcare','the','and','inc','llc','pllc'].includes(token));
    const city = normalize(lead.city), state = normalize(lead.state);
    const candidates = (payload.places || []).filter(place => place.websiteUri && isPublicHttpUrl(place.websiteUri));
    const ranked = candidates.map(place => {
      const placeName = normalize(place.displayName?.text);
      const placeAddress = normalize(place.formattedAddress);
      const matched = nameTokens.filter(token => placeName.includes(token)).length;
      const nameScore = nameTokens.length ? matched / nameTokens.length : 0;
      const cityMatch = city && placeAddress.includes(city);
      const stateMatch = state && (placeAddress.includes(state) || placeAddress.includes(state.toLowerCase()));
      const score = nameScore * 0.75 + (cityMatch ? 0.15 : 0) + (stateMatch ? 0.10 : 0);
      return { place, score, nameScore, cityMatch, stateMatch };
    }).sort((a,b) => b.score - a.score);
    const best = ranked[0];
    if (!best || best.score < 0.68 || best.nameScore < 0.5 || !best.stateMatch) {
      return { website: '', confidence: best ? Math.round(best.score * 100) : 0, candidates: ranked.slice(0,3).map(item => ({ name: item.place.displayName?.text || '', address: item.place.formattedAddress || '', website: item.place.websiteUri || '', confidence: Math.round(item.score * 100) })), message: 'No sufficiently confident official website match found. Please review the business name and location.' };
    }
    const website = new URL(best.place.websiteUri).origin;
    db.prepare('UPDATE hospitals SET website=? WHERE facility_id=?').run(website, id);
    return { website, confidence: Math.round(best.score * 100), matchedName: best.place.displayName?.text || '', matchedAddress: best.place.formattedAddress || '', message: 'Website found and saved.' };
  });
  ipcMain.handle('hospitals:discover-emails', async (event, input) => {
    assertTrustedSender(event);
    const id = String(input?.facilityId || '').trim();
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    const lead = db.prepare('SELECT website,contact_email FROM hospitals WHERE facility_id=?').get(id);
    if (!lead) throw new Error('Hospital record was not found.');
    if (!lead.website) throw new Error('No website is listed for this lead. Add its official website first.');
    const start = new URL(lead.website);
    if (!isPublicHttpUrl(start)) throw new Error('Only public HTTP/HTTPS business websites can be checked.');
    let robotsText = '';
    try { const robots = await fetch(new URL('/robots.txt', start), { headers: { 'User-Agent': 'PioneerBillingLeadResearch/1.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(5000) }); if (robots.ok) robotsText = (await robots.text()).slice(0, 100000); } catch {}
    const queue = [start.href];
    const visited = new Set();
    const found = new Set();
    let sourceUrl = '';
    while (queue.length && visited.size < 5) {
      const target = queue.shift();
      if (visited.has(target)) continue;
      visited.add(target);
      const url = new URL(target);
      if (url.origin !== start.origin || !isAllowedByRobots(robotsText, url.pathname)) continue;
      let response;
      try {
        response = await fetch(url, { redirect: 'manual', headers: { Accept: 'text/html,application/xhtml+xml;q=0.9', 'User-Agent': 'PioneerBillingLeadResearch/1.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(12000) });
        if ([301,302,303,307,308].includes(response.status)) {
          const location = response.headers.get('location');
          if (location) { const next = new URL(location, url); if (next.origin === start.origin && isPublicHttpUrl(next)) queue.push(next.href); }
          continue;
        }
        if (!response.ok || !/text\/html|application\/xhtml\+xml/i.test(response.headers.get('content-type') || '')) continue;
        const length = Number(response.headers.get('content-length') || 0);
        if (length > 1500000) continue;
        const html = (await response.text()).slice(0, 1500000);
        const emails = extractEmails(html);
        for (const email of emails) found.add(email);
        if (emails.length && !sourceUrl) sourceUrl = url.href;
        for (const path of candidateContactPaths(html)) {
          const next = new URL(path, start);
          if (next.origin === start.origin && isPublicHttpUrl(next) && !visited.has(next.href) && queue.length < 8) queue.push(next.href);
        }
      } catch {}
    }
    const emails = [...found].slice(0, 30);
    const serialized = JSON.stringify(emails);
    const primary = lead.contact_email || emails[0] || '';
    db.prepare('UPDATE hospitals SET discovered_emails=?,email_source_url=?,contact_email=CASE WHEN COALESCE(contact_email,\'\')=\'\' THEN ? ELSE contact_email END WHERE facility_id=?').run(serialized, sourceUrl, primary, id);
    for (const email of emails) syncHospitalEmailLead(id,email,'Public website discovery',sourceUrl);
    return { facilityId: id, emails, primaryEmail: primary, pagesChecked: visited.size, sourceUrl };
  });
  ipcMain.handle('email-leads:list', (event, input) => {
    assertTrustedSender(event);
    const search = String(input?.search || '').trim().slice(0,120);
    const where = search ? "WHERE email LIKE @search OR lead_name LIKE @search OR organization LIKE @search OR phone LIKE @search OR address LIKE @search OR city LIKE @search OR state LIKE @search OR website LIKE @search" : "";
    return db.prepare(`SELECT id,facility_id,lead_name,organization,email,phone,source,source_url,address,city,state,website,maps_url,place_id,added_at,notes FROM email_leads ${where} ORDER BY added_at DESC,id DESC LIMIT 10000`).all(search ? {search:'%'+search+'%'} : {}).filter(row => isValidEmail(row.email))
  });
  ipcMain.handle('email-leads:add', (event, input) => {
    assertTrustedSender(event);
    const email = String(input?.email || '').trim().toLowerCase();
    if (!isValidEmail(email)) throw new Error('Enter a valid email address, not a website URL or link.');
    if (String(input?.name || '').length > 200 || String(input?.organization || '').length > 200 || String(input?.phone || '').length > 40 || String(input?.notes || '').length > 2000) throw new Error('Email lead details exceed the allowed length.');
    saveEmailLead({...input,email,source:input?.source || 'Manual'});
    return {saved:true};
  });
  ipcMain.handle('crm:pipeline', event => {
    assertTrustedSender(event);
    return db.prepare(`SELECT facility_id,facility_name,city,state,phone,contact_email,lead_status,follow_up_date,${LEAD_SCORE_SQL} AS lead_score FROM hospitals WHERE is_called=0 ORDER BY CASE lead_status WHEN 'New' THEN 1 WHEN 'Qualified' THEN 2 WHEN 'Contacted' THEN 3 WHEN 'Meeting Booked' THEN 4 WHEN 'Proposal Sent' THEN 5 WHEN 'Won' THEN 6 WHEN 'Lost' THEN 7 ELSE 8 END, lead_score DESC, facility_name LIMIT 3000`).all();
  });
  ipcMain.handle('crm:activities', (event, input) => {
    assertTrustedSender(event); const id = String(input?.facilityId || '').trim();
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    return db.prepare('SELECT id,activity_type,subject,details,outcome,created_at FROM lead_activities WHERE facility_id=? ORDER BY created_at DESC,id DESC LIMIT 200').all(id);
  });
  ipcMain.handle('crm:add-activity', (event, input) => {
    assertTrustedSender(event); const id = String(input?.facilityId || '').trim();
    const type = String(input?.type || 'Note'); const subject = String(input?.subject || '').trim();
    const details = String(input?.details || '').trim(); const outcome = String(input?.outcome || '').trim();
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    if (!['Call','Email','Meeting','Note','Follow-up'].includes(type)) throw new Error('Invalid activity type.');
    if (subject.length > 180 || details.length > 5000 || outcome.length > 500) throw new Error('Activity text exceeds the allowed length.');
    if (!db.prepare('SELECT 1 FROM hospitals WHERE facility_id=?').get(id)) throw new Error('Lead was not found.');
    const result = db.prepare('INSERT INTO lead_activities(facility_id,activity_type,subject,details,outcome) VALUES (?,?,?,?,?)').run(id,type,subject,details,outcome);
    return { saved: true, id: Number(result.lastInsertRowid) };
  });
  ipcMain.handle('hospitals:update-lead', (event, input) => {
    assertTrustedSender(event);
    const id = String(input?.facilityId || '').trim();
    const status = String(input?.status || '');
    const notes = String(input?.notes || '');
    const followUpDate = String(input?.followUpDate || '').trim();
    const contactEmail = String(input?.contactEmail || '').trim().toLowerCase();
    const allowed = ['New','Qualified','Contacted','Meeting Booked','Proposal Sent','Won','Lost'];
    if (!isValidFacilityId(id)) throw new Error('Invalid hospital record ID.');
    if (!allowed.includes(status)) throw new Error('Invalid lead status.');
    const website = String(input?.website || '').trim();
    if (website && (!/^https?:\/\//i.test(website) || website.length > 500 || !isPublicHttpUrl(website))) throw new Error('Enter a valid public HTTP/HTTPS website URL.');
    if (notes.length > 5000) throw new Error('Notes must be 5,000 characters or fewer.');
    if (followUpDate && (!/^\d{4}-\d{2}-\d{2}$/.test(followUpDate) || Number.isNaN(Date.parse(followUpDate)))) throw new Error('Enter a valid follow-up date.');
    if (contactEmail && (contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))) throw new Error('Enter a valid email address.');
    const previous = db.prepare('SELECT lead_status FROM hospitals WHERE facility_id=?').get(id);
    const result = db.prepare('UPDATE hospitals SET lead_status=?,lead_notes=?,follow_up_date=?,contact_email=?,website=CASE WHEN ?=\'\' THEN website ELSE ? END WHERE facility_id=?').run(status, notes, followUpDate || null, contactEmail, website, website, id);
    if (!result.changes) throw new Error('Hospital record was not found.');
    if (contactEmail) syncHospitalEmailLead(id,contactEmail,'Contact email saved');
    if (previous && previous.lead_status !== status) db.prepare('INSERT INTO lead_activities(facility_id,activity_type,subject,details) VALUES (?,?,?,?)').run(id,'Status change',`Status: ${previous.lead_status} → ${status}`,`Lead moved from ${previous.lead_status} to ${status}.`);
    return { saved: true };
  });
  ipcMain.handle('cms:import', event => { assertTrustedSender(event); return importCms(); });
  ipcMain.handle('nppes:import', event => { assertTrustedSender(event); return importNppes(); });
  ipcMain.handle('nppes:search', (event, input) => { assertTrustedSender(event); return searchNppesLeads(input); });
  ipcMain.handle('npi:lookup', (event, input) => { assertTrustedSender(event); return lookupNpiRecord(input); });
  ipcMain.handle('cms-clinicians:search', (event, input) => { assertTrustedSender(event); return searchCmsClinicians(input); });
  ipcMain.handle('nppes:list', (event, input) => {
    assertTrustedSender(event);
    const request = input || {};
    return queryNppesRegistry(request, request.limit, request.offset);
  });
  ipcMain.handle('nppes:count', (event, filters) => { assertTrustedSender(event); return countNppesRegistry(filters || {}); });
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
    // Search shows the provider's results as returned. Deduplication is intentionally limited to Saved Places.
    const searchPlaces = candidates;
    const savedIds = searchPlaces.length
      ? new Set(db.prepare('SELECT place_id FROM google_saved_places WHERE place_id IN (' + searchPlaces.map(() => '?').join(',') + ')').all(...searchPlaces.map(place => place.id)).map(row => row.place_id))
      : new Set();
    return {
      places: searchPlaces.map(place => ({
        id: place.id, name: place.displayName?.text || '', address: place.formattedAddress || '',
        phone: place.nationalPhoneNumber || '', website: place.websiteUri || '',
        mapsUrl: place.googleMapsUri || '', type: place.primaryType || '', status: place.businessStatus || '',
        isSaved: savedIds.has(place.id)
      })),
      duplicateCount: 0,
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
  ipcMain.handle('places:set-saved', (event, input) => {
    assertTrustedSender(event);
    const placeId = String(input?.placeId || '');
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(placeId)) throw new Error('Invalid Google Place ID.');
    if (input?.saved) db.prepare('INSERT INTO google_saved_places(place_id) VALUES (?) ON CONFLICT(place_id) DO NOTHING').run(placeId);
    else db.prepare('DELETE FROM google_saved_places WHERE place_id=?').run(placeId);
    return { saved: Boolean(input?.saved) };
  });
  ipcMain.handle('places:list-saved', async event => {
    assertTrustedSender(event);
    const key = readPlacesKey();
    if (!key) throw new Error('Google Places API key is not configured.');
    const ids = db.prepare('SELECT place_id FROM google_saved_places ORDER BY saved_at DESC').all().map(row => row.place_id);
    const places = [];
    for (const id of ids) {
      const response = await fetch('https://places.googleapis.com/v1/places/' + encodeURIComponent(id), {
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,displayName,formattedAddress,nationalPhoneNumber,websiteUri,googleMapsUri,primaryType,businessStatus' },
        signal: AbortSignal.timeout(15000)
      });
      if (response.status === 404) continue;
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(payload?.error?.message || 'Google Places details returned HTTP ' + response.status).slice(0, 400));
      places.push({ id: payload.id || id, name: payload.displayName?.text || '', address: payload.formattedAddress || '', phone: payload.nationalPhoneNumber || '', website: payload.websiteUri || '', mapsUrl: payload.googleMapsUri || '', type: payload.primaryType || '', status: payload.businessStatus || '', isSaved: true });
    }
    const { uniquePlaces, duplicateIds } = dedupeSavedPlaces(places);
    if (duplicateIds.length) {
      const removeDuplicates = db.prepare('DELETE FROM google_saved_places WHERE place_id=?');
      const prune = db.transaction(placeIds => { for (const placeId of placeIds) removeDuplicates.run(placeId); });
      prune(duplicateIds);
    }
    return uniquePlaces;
  });
  ipcMain.handle('places:discover-emails', async (event, input) => {
    assertTrustedSender(event);
    const website = String(input?.website || '').trim();
    const start = new URL(website);
    if (!isPublicHttpUrl(start)) throw new Error('Only public HTTP/HTTPS business websites can be checked.');
    let robotsText = '';
    try { const robots = await fetch(new URL('/robots.txt', start), { headers: { 'User-Agent': 'PioneerBillingLeadResearch/1.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(5000) }); if (robots.ok) robotsText = (await robots.text()).slice(0, 100000); } catch {}
    const queue = [start.href], visited = new Set(), found = new Set(); let sourceUrl = '';
    while (queue.length && visited.size < 5) {
      const target = queue.shift(); if (visited.has(target)) continue; visited.add(target);
      const url = new URL(target); if (url.origin !== start.origin || !isAllowedByRobots(robotsText, url.pathname)) continue;
      try {
        const response = await fetch(url, { redirect: 'manual', headers: { Accept: 'text/html,application/xhtml+xml;q=0.9', 'User-Agent': 'PioneerBillingLeadResearch/1.0 (+https://pioneerbilling.com)' }, signal: AbortSignal.timeout(12000) });
        if ([301,302,303,307,308].includes(response.status)) { const location = response.headers.get('location'); if (location) { const next = new URL(location, url); if (next.origin === start.origin && isPublicHttpUrl(next)) queue.push(next.href); } continue; }
        if (!response.ok || !/text\/html|application\/xhtml\+xml/i.test(response.headers.get('content-type') || '')) continue;
        if (Number(response.headers.get('content-length') || 0) > 1500000) continue;
        const html = (await response.text()).slice(0, 1500000); const emails = extractEmails(html);
        for (const email of emails) found.add(email); if (emails.length && !sourceUrl) sourceUrl = url.href;
        for (const candidate of candidateContactPaths(html)) { const next = new URL(candidate, start); if (next.origin === start.origin && isPublicHttpUrl(next) && !visited.has(next.href) && queue.length < 8) queue.push(next.href); }
      } catch {}
    }
    const emails = [...found].slice(0, 30);
    // Save only independently discovered public website email and its source URL; do not persist Google Places business details.
    for (const email of emails) saveEmailLead({email, name:input?.name, organization:input?.name, phone:input?.phone, address:input?.address, city:input?.city, state:input?.state, website:start.origin, mapsUrl:input?.mapsUrl, placeId:input?.placeId, source:'Google Maps public website email discovery',sourceUrl});
    return { emails, pagesChecked: visited.size, sourceUrl };
  });
  ipcMain.handle('external:open-url', async (event, url) => {
    assertTrustedSender(event);
    const raw = String(url);
    if (/^(?:tel|sip):\+?[0-9(). -]{3,32}$/i.test(raw)) {
      await shell.openExternal(raw);
      return { opened: true, protocol: raw.slice(0, raw.indexOf(':')).toLowerCase() };
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Only secure HTTPS links and validated phone links can be opened.');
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
    width: 1500, height: 980, minWidth: 760, minHeight: 620, backgroundColor: '#f5f7fb', icon: path.join(__dirname, 'assets', 'pioneer-billing.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false }
  });
  if (process.platform === 'win32') mainWindow.setIcon(path.join(__dirname, 'assets', 'pioneer-billing.ico'));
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
    backfillEmailLeads();
    mailboxService = new MailboxService({ app, safeStorage });
    registerIpc();
    createWindow();
    if (app.isPackaged) {
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      const sendUpdateStatus = (status, details = {}) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updater:status', { status, ...details });
      };
      autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));
      autoUpdater.on('update-available', info => sendUpdateStatus('available', { version: info.version }));
      autoUpdater.on('update-not-available', info => sendUpdateStatus('not-available', { version: info.version }));
      autoUpdater.on('download-progress', progress => sendUpdateStatus('downloading', { percent: Math.round(progress.percent || 0) }));
      autoUpdater.on('update-downloaded', info => {
        updateDownloaded = true;
        sendUpdateStatus('downloaded', { version: info.version, autoInstallSeconds: 10 });
        // Install automatically after a short notice; no user confirmation is required.
        if (updateInstallTimer) clearTimeout(updateInstallTimer);
        updateInstallTimer = setTimeout(() => {
          updateInstallTimer = null;
          try { autoUpdater.quitAndInstall(false, true); }
          catch (error) {
            sendUpdateStatus('error', { message: 'Automatic installation failed: ' + String(error?.message || error) });
          }
        }, 10000);
      });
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
