'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('Email Leads section, persistence, automatic capture and actions are wired', () => {
  const html=read('index.html'), main=read('main.cjs'), preload=read('preload.cjs'), renderer=read('renderer.js');
  assert.match(html,/data-view="emailLeads"/);
  assert.match(html,/id="emailLeadsView"/);
  assert.match(html,/id="emailLeadAddress"/);
  assert.match(main,/CREATE TABLE IF NOT EXISTS email_leads/);
  assert.match(main,/email_normalized TEXT NOT NULL UNIQUE/);
  assert.match(main,/email-leads:list/);
  assert.match(main,/email-leads:add/);
  assert.match(main,/syncHospitalEmailLead\(id,email/);
  assert.match(main,/saveEmailLead\(\{email, name:input\?\.name, organization:input\?\.name, phone:input\?\.phone, address:input\?\.address, city:input\?\.city, state:input\?\.state, website:start\.origin, mapsUrl:input\?\.mapsUrl, placeId:input\?\.placeId, source:'Google Maps public website email discovery',sourceUrl\}\)/);
  assert.match(preload,/emailLeadsList/);
  assert.match(preload,/emailLeadsAdd/);
  assert.match(renderer,/refreshEmailLeads/);
  assert.match(renderer,/emailLeadCompose/);
  assert.match(renderer,/callEmailLead/);
});
