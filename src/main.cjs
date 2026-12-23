const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');

let db;
const CMS_URL = 'https://data.cms.gov/data-api/v1/dataset/xubh-q36u/data';

function initDb() {
  const dir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dir, { recursive: true });
  db = new Database(path.join(dir, 'pioneer-hospitals.sqlite'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS hospitals (
      facility_id TEXT PRIMARY KEY, facility_name TEXT, address TEXT, city TEXT,
      state TEXT, zip_code TEXT, county TEXT, phone TEXT, hospital_type TEXT,
      ownership TEXT, rating TEXT, website TEXT,
      source TEXT DEFAULT 'CMS Hospital General Information',
      source_updated_at TEXT, imported_at TEXT DEFAULT CURRENT_TIMESTAMP, raw_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_hospitals_state ON hospitals(state);
    CREATE INDEX IF NOT EXISTS idx_hospitals_name ON hospitals(facility_name);
    CREATE TABLE IF NOT EXISTS import_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT,
      started_at TEXT DEFAULT CURRENT_TIMESTAMP, imported INTEGER DEFAULT 0,
      status TEXT, details TEXT
    );
  `);
}
function pick(row, keys) {
  for (const key of keys) {
    const found = Object.keys(row).find(k => k.toLowerCase() === key.toLowerCase());
    if (found && row[found] !== null && row[found] !== undefined) return String(row[found]).trim();
  }
  return '';
}
function normalize(row) {
  return {
    facility_id: pick(row, ['facility_id','Facility ID','CCN','provider_id']),
    facility_name: pick(row, ['facility_name','Facility Name','hospital_name']),
    address: pick(row, ['address','Address']),
    city: pick(row, ['citytown','city','City/Town']),
    state: pick(row, ['state','State']),
    zip_code: pick(row, ['zip_code','ZIP Code','zip']),
    county: pick(row, ['countyparish','County/Parish','county']),
    phone: pick(row, ['telephone_number','Telephone Number','phone']),
    hospital_type: pick(row, ['hospital_type','Hospital Type']),
    ownership: pick(row, ['hospital_ownership','Hospital Ownership','ownership']),
    rating: pick(row, ['overall_rating','Hospital overall rating','rating']),
    website: pick(row, ['website','Website']),
    raw_json: JSON.stringify(row)
  };
}
async function importCms() {
  const started = new Date().toISOString();
  const run = db.prepare("INSERT INTO import_runs(source,status) VALUES (?,?)").run('CMS Hospital General Information','running');
  try {
    const url = new URL(CMS_URL);
    url.searchParams.set('size', '10000');
    const response = await fetch(url, { headers: { 'Accept': 'application/json' } });
    if (!response.ok) throw new Error(`CMS returned HTTP ${response.status}`);
    const payload = await response.json();
    const rows = Array.isArray(payload) ? payload : (payload.data || payload.results || payload.result || payload.rows || []);
    if (!Array.isArray(rows) || !rows.length) throw new Error('CMS response did not contain hospital rows. Check the CMS API format or dataset availability.');
    const upsert = db.prepare(`
      INSERT INTO hospitals (facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,raw_json,source_updated_at)
      VALUES (@facility_id,@facility_name,@address,@city,@state,@zip_code,@county,@phone,@hospital_type,@ownership,@rating,@website,@raw_json,@source_updated_at)
      ON CONFLICT(facility_id) DO UPDATE SET
      facility_name=excluded.facility_name,address=excluded.address,city=excluded.city,state=excluded.state,
      zip_code=excluded.zip_code,county=excluded.county,phone=excluded.phone,hospital_type=excluded.hospital_type,
      ownership=excluded.ownership,rating=excluded.rating,website=excluded.website,raw_json=excluded.raw_json,
      source_updated_at=excluded.source_updated_at, imported_at=CURRENT_TIMESTAMP
    `);
    const tx = db.transaction(items => {
      let count = 0;
      for (const item of items) {
        const n = normalize(item);
        if (!n.facility_id) continue;
        upsert.run({...n, source_updated_at: started});
        count++;
      }
      return count;
    });
    const count = tx(rows);
    db.prepare("UPDATE import_runs SET imported=?,status='success',details=? WHERE id=?").run(count, `Received ${rows.length} rows from CMS`, run.lastInsertRowid);
    return { imported: count, received: rows.length, source: 'CMS Hospital General Information' };
  } catch (err) {
    db.prepare("UPDATE import_runs SET status='failed',details=? WHERE id=?").run(err.message, run.lastInsertRowid);
    throw err;
  }
}
function queryHospitals(filters={}) {
  const clauses = [], params = {};
  if (filters.state) { clauses.push('state = @state'); params.state = filters.state; }
  if (filters.type) { clauses.push('hospital_type LIKE @type'); params.type = `%${filters.type}%`; }
  if (filters.search) {
    clauses.push('(facility_name LIKE @search OR city LIKE @search OR zip_code LIKE @search OR facility_id LIKE @search)');
    params.search = `%${filters.search}%`;
  }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
  return db.prepare(`SELECT facility_id,facility_name,address,city,state,zip_code,county,phone,hospital_type,ownership,rating,website,source,imported_at FROM hospitals ${where} ORDER BY state,facility_name LIMIT 5000`).all(params);
}
ipcMain.handle('dashboard:stats', () => ({
  total: db.prepare('SELECT COUNT(*) n FROM hospitals').get().n,
  states: db.prepare('SELECT COUNT(DISTINCT state) n FROM hospitals').get().n,
  lastImport: db.prepare('SELECT started_at,status,imported FROM import_runs ORDER BY id DESC LIMIT 1').get() || null
}));
ipcMain.handle('hospitals:list', (_e, filters) => queryHospitals(filters || {}));
ipcMain.handle('hospitals:states', () => db.prepare("SELECT DISTINCT state FROM hospitals WHERE state<>'' ORDER BY state").all().map(x=>x.state));
ipcMain.handle('cms:import', async () => importCms());
ipcMain.handle('hospitals:export', async (_e, filters) => {
  const rows = queryHospitals(filters || {});
  if (!rows.length) return {cancelled:true, message:'No records match these filters.'};
  const {filePath,canceled} = await dialog.showSaveDialog({defaultPath:'pioneer-hospital-leads.csv',filters:[{name:'CSV',extensions:['csv']}]});
  if (canceled || !filePath) return {cancelled:true};
  const headers = Object.keys(rows[0]);
  const esc = v => `"${String(v ?? '').replace(/"/g,'""')}"`;
  const csv = [headers.map(esc).join(','), ...rows.map(r=>headers.map(h=>esc(r[h])).join(','))].join('\r\n');
  fs.writeFileSync(filePath, '\uFEFF'+csv, 'utf8');
  return {cancelled:false, count:rows.length, filePath};
});
function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 1100, minHeight: 700,
    backgroundColor:'#f5f7fb',
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false}
  });
  win.loadFile(path.join(__dirname,'index.html'));
}
app.whenReady().then(()=>{initDb();createWindow();});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});