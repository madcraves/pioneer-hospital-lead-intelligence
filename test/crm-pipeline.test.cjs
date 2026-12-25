'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('CRM pipeline and lead activity history are wired end-to-end', () => {
  const html=read('index.html'), main=read('main.cjs'), preload=read('preload.cjs'), renderer=read('renderer.js');
  assert.match(html,/data-view="crm"/); assert.match(html,/id="crmPipelineBoard"/); assert.match(html,/id="activityModal"/);
  assert.match(main,/CREATE TABLE IF NOT EXISTS lead_activities/);
  for(const channel of ['crm:pipeline','crm:activities','crm:add-activity']) assert.ok(main.includes(channel));
  for(const method of ['crmPipeline','crmActivities','crmAddActivity']) assert.ok(preload.includes(method));
  assert.match(main,/Status change/); assert.match(renderer,/refreshCrmPipeline/); assert.match(renderer,/activityHistory/);
  assert.match(renderer,/crmMoveStatus/); assert.match(renderer,/Save activity/);
});
