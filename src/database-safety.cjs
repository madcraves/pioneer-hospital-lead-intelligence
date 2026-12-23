'use strict';

const fs = require('node:fs');
function validateHospitalDatabase(filePath, DatabaseCtor = Database) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('The selected database file does not exist.');
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 100) throw new Error('The selected file is empty or is not a valid SQLite database.');
  let candidate;
  try {
    const SqliteDatabase = DatabaseCtor || require('better-sqlite3');
    candidate = new SqliteDatabase(filePath, { readonly: true, fileMustExist: true });
    const integrity = candidate.pragma('integrity_check');
    if (!Array.isArray(integrity) || integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error('SQLite integrity check failed for the selected database.');
    }
    const tables = new Set(candidate.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    if (!tables.has('hospitals')) throw new Error('The selected database does not contain the Pioneer Billing hospitals table.');
    const columns = new Set(candidate.pragma('table_info(hospitals)').map(column => column.name));
    for (const required of ['facility_id','facility_name','state']) {
      if (!columns.has(required)) throw new Error('The selected database is missing a required hospitals column: ' + required);
    }
    const count = candidate.prepare('SELECT COUNT(*) AS count FROM hospitals').get().count;
    return { valid: true, hospitalCount: count };
  } catch (error) {
    if (error.message && /selected database|SQLite integrity/.test(error.message)) throw error;
    throw new Error('The selected file is not a readable Pioneer Billing SQLite database: ' + String(error.message || error));
  } finally {
    if (candidate?.open) candidate.close();
  }
}

module.exports = { validateHospitalDatabase };
