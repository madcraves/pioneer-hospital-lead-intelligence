'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LEAD_SCORE_SQL, scoreLead } = require('../src/lead-scoring.cjs');

const now = new Date('2026-12-25T12:00:00.000Z');

test('scores a complete, verified, actively managed lead at 100 points', () => {
  const result = scoreLead({
    phone: '5125550100', website: 'https://clinic.example', contact_email: 'office@clinic.example',
    contact_verified_at: '2026-12-25T10:00:00.000Z', address: '1 Main St', city: 'Austin', state: 'TX',
    hospital_type: 'Family Medicine', imported_at: '2026-12-20T10:00:00.000Z',
    lead_status: 'Won', follow_up_date: '2026-12-26'
  }, now);
  assert.equal(result.score, 100);
  assert.equal(result.factors.reduce((sum, factor) => sum + factor[2], 0), 100);
});

test('does not award points for missing contact details or expired follow-up dates', () => {
  const result = scoreLead({
    facility_name: 'Example Clinic', imported_at: '2026-01-01T00:00:00.000Z',
    lead_status: 'New', follow_up_date: '2026-12-20'
  }, now);
  assert.equal(result.score, 0);
});

test('applies graduated sales engagement points and verifies score stays within 100', () => {
  const base = { imported_at: '2026-12-20T00:00:00.000Z' };
  assert.equal(scoreLead({ ...base, lead_status: 'Qualified' }, now).score, 15);
  assert.equal(scoreLead({ ...base, lead_status: 'Contacted' }, now).score, 17);
  assert.equal(scoreLead({ ...base, lead_status: 'Meeting Booked' }, now).score, 20);
  assert.match(LEAD_SCORE_SQL, /contact_verified_at/);
  assert.match(LEAD_SCORE_SQL, /follow_up_date/);
});
