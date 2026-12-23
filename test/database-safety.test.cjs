'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { validateHospitalDatabase } = require('../src/database-safety.cjs');

test('accepts an intact Pioneer Billing hospital database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-db-'));
  const file = path.join(dir, 'valid.sqlite');
  const db = new Database(file);
  db.exec('CREATE TABLE hospitals (facility_id TEXT PRIMARY KEY, facility_name TEXT NOT NULL, state TEXT)');
  db.prepare('INSERT INTO hospitals VALUES (?, ?, ?)').run('010001', 'Example Hospital', 'AL');
  db.close();
  try {
    assert.deepEqual(validateHospitalDatabase(file), { valid: true, hospitalCount: 1 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rejects non-SQLite files and databases without the required hospital schema', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-db-'));
  const invalid = path.join(dir, 'invalid.sqlite');
  fs.writeFileSync(invalid, 'not a database');
  const wrongSchema = path.join(dir, 'wrong.sqlite');
  const db = new Database(wrongSchema);
  db.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)');
  db.close();
  try {
    assert.throws(() => validateHospitalDatabase(invalid), /not a readable Pioneer Billing SQLite database/);
    assert.throws(() => validateHospitalDatabase(wrongSchema), /does not contain the Pioneer Billing hospitals table/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
