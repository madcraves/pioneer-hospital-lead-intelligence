'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('Official NPPES Registry exposes the same CRM fields as the main hospital list', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const main = read('main.cjs');
  const nppesSection = html.slice(html.indexOf('id="nppesView"'), html.indexOf('id="mapsView"'));
  for (const label of ['Lead score', 'Lead status', 'Follow-up', 'Contact email', 'Notes', 'Actions']) {
    assert.ok(nppesSection.includes(label), 'NPPES table should include ' + label);
  }
  assert.doesNotMatch(nppesSection, /<th>Website<\/th>|class="findWebsite"|class="findEmails"/, 'NPPES table should not show website or website/email discovery actions');
  assert.match(renderer, /websiteColumn[\s\S]*?currentView === 'soleProprietors'/, 'Sole Proprietors view should hide both website columns');
  assert.match(renderer, /currentView === 'soleProprietors' \\? '' : `<td class="websiteColumn">\\$\\{r\\.website/, 'Sole Proprietors rows should omit website cells');
  for (const selector of ['.saveLead', '.toggleSaved', '.emailLead', '.callLead', '.leadStatus', '.followUpDate', '.contactEmail', '.leadNotes']) {
    assert.ok(renderer.includes(selector), 'NPPES renderer should support ' + selector);
  }
  assert.match(renderer, /nppesRows[\s\S]*?updateLead\(/, 'NPPES rows should save CRM fields through the lead update IPC');
  assert.match(renderer, /nppesRows[\s\S]*?chooseAndCall\(/, 'NPPES rows should use the configured calling app');
  assert.match(main, /function queryNppesRegistry[\s\S]*?follow_up_date,contact_email[\s\S]*?lead_score/, 'NPPES query should return CRM fields and lead score');
  for (const dateField of ['enumeration_date', 'npi_last_updated_date', 'imported_at']) {
    assert.ok(html.includes(dateField), 'date filters should offer ' + dateField);
    assert.ok(main.includes(dateField), 'database query should support ' + dateField);
  }
  assert.match(main, /const dateField = \(\{ enumeration_date:[\s\S]*?npi_last_updated_date:[\s\S]*?imported_at:/, 'date filter SQL fields should be allow-listed');
  assert.match(renderer, /dateField: \$\('dateField'\)\.value/, 'Lead Database should send selected date field');
  assert.match(renderer, /dateField: \$\('nppesDateField'\)\.value/, 'NPPES should send selected date field');
});
