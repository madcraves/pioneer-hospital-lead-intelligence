'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateHospitalDatabase } = require('../src/database-safety.cjs');

class FakeDatabase {
  constructor(filePath) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.startsWith('VALID SQLITE')) throw new Error('file is not a database');
    this.wrongSchema = content.includes('WRONG_SCHEMA');
    this.open = true;
  }
  pragma(query) {
    if (query === 'integrity_check') return [{ integrity_check: 'ok' }];
    if (query === 'table_info(hospitals)') return this.wrongSchema ? [{ name: 'id' }] : ['facility_id','facility_name','address','city','state','zip_code','county','phone','hospital_type','ownership','rating','website','source','source_updated_at','imported_at'].map(name => ({ name, pk: name === 'facility_id' ? 1 : 0 }));
    return [];
  }
  prepare(query) {
    if (query.includes('sqlite_master')) return { all: () => this.wrongSchema ? [{ name: 'unrelated' }] : [{ name: 'hospitals' }] };
    if (query.includes('COUNT(*)')) return { get: () => ({ count: 1 }) };
    throw new Error('Unexpected test query: ' + query);
  }
  close() { this.open = false; }
}

test('accepts an intact Pioneer Billing hospital database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-db-'));
  const file = path.join(dir, 'valid.sqlite');
  fs.writeFileSync(file, 'VALID SQLITE ' + 'x'.repeat(256));
  try {
    assert.deepEqual(validateHospitalDatabase(file, FakeDatabase), { valid: true, hospitalCount: 1 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rejects non-SQLite files and databases without the required hospital schema', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-db-'));
  const invalid = path.join(dir, 'invalid.sqlite');
  fs.writeFileSync(invalid, 'NOT SQLITE ' + 'x'.repeat(256));
  const wrongSchema = path.join(dir, 'wrong.sqlite');
  fs.writeFileSync(wrongSchema, 'VALID SQLITE WRONG_SCHEMA ' + 'x'.repeat(256));
  try {
    assert.throws(() => validateHospitalDatabase(invalid, FakeDatabase), /not a readable Pioneer Billing SQLite database/);
    assert.throws(() => validateHospitalDatabase(wrongSchema, FakeDatabase), /does not contain the Pioneer Billing hospitals table/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
