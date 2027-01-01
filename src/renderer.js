'use strict';
const $ = id => document.getElementById(id);
const LEAD_STATUSES = ['New','Qualified','Contacted','Meeting Booked','Proposal Sent','Won','Lost'];
let busy = false, autoSyncRunning = false, nextPageToken = null, lastMapsQuery = '', currentPage = 0, currentNppesPage = 0;
let refreshSequence = 0, nppesRefreshSequence = 0;
let databaseOptionsCache = null, databaseDropdownsInitialized = false;
let currentView = 'dashboard';
const PAGE_SIZE = 200, NPPES_PAGE_SIZE = 100;
function esc(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function filters() { return { search: $('search').value.trim(), state: $('state').value, type: $('type').value.trim(), leadStatus: $('leadStatusFilter').value, source: $('sourceFilter').value, dateField: $('dateField').value, dateMonth: $('importMonth').value, freshnessDays: $('freshnessFilter').value, followUp: $('followUpFilter').value }; }
function scoreTooltip(record) {
  const factors = [
    ['Phone', record.phone ? 15 : 0],
    ['Website', record.website ? 10 : 0],
    ['Contact email', record.contact_email ? 15 : 0],
    ['Verified email', record.contact_verified_at ? 5 : 0],
    ['Complete location', record.address && record.city && record.state ? 15 : 0],
    ['Specialty / type', record.hospital_type ? 10 : 0],
    ['Imported in last 90 days', record.imported_at && Date.parse(String(record.imported_at).replace(' ', 'T') + (String(record.imported_at).endsWith('Z') ? '' : 'Z')) >= Date.now() - 90 * 86400000 ? 10 : 0],
    ['Sales engagement', ({ Qualified: 5, Contacted: 7, 'Meeting Booked': 10, 'Proposal Sent': 10, Won: 10 })[record.lead_status] || 0],
    ['Future / today follow-up', record.follow_up_date && record.follow_up_date >= new Date().toISOString().slice(0, 10) ? 10 : 0]
  ];
  return 'Lead score details (100 max): ' + factors.map(([name, points]) => name + ' ' + points).join(' · ');
}
// Live local clock for each US lead, inferred from its state and common split-state cities.
const US_STATE_TIME_ZONES = {AL:'America/Chicago',AK:'America/Anchorage',AZ:'America/Phoenix',AR:'America/Chicago',CA:'America/Los_Angeles',CO:'America/Denver',CT:'America/New_York',DE:'America/New_York',FL:'America/New_York',GA:'America/New_York',HI:'Pacific/Honolulu',ID:'America/Boise',IL:'America/Chicago',IN:'America/Indiana/Indianapolis',IA:'America/Chicago',KS:'America/Chicago',KY:'America/Kentucky/Louisville',LA:'America/Chicago',ME:'America/New_York',MD:'America/New_York',MA:'America/New_York',MI:'America/Detroit',MN:'America/Chicago',MS:'America/Chicago',MO:'America/Chicago',MT:'America/Denver',NE:'America/Chicago',NV:'America/Los_Angeles',NH:'America/New_York',NJ:'America/New_York',NM:'America/Denver',NY:'America/New_York',NC:'America/New_York',ND:'America/Chicago',OH:'America/New_York',OK:'America/Chicago',OR:'America/Los_Angeles',PA:'America/New_York',RI:'America/New_York',SC:'America/New_York',SD:'America/Chicago',TN:'America/Chicago',TX:'America/Chicago',UT:'America/Denver',VT:'America/New_York',VA:'America/New_York',WA:'America/Los_Angeles',WV:'America/New_York',WI:'America/Chicago',WY:'America/Denver',DC:'America/New_York',PR:'America/Puerto_Rico',VI:'America/St_Thomas',GU:'Pacific/Guam',AS:'Pacific/Pago_Pago',MP:'Pacific/Saipan'};
const US_CITY_TIME_ZONES = {'phoenix|AZ':'America/Phoenix','tucson|AZ':'America/Phoenix','evansville|IN':'America/Indiana/Knox','knoxville|TN':'America/New_York','chattanooga|TN':'America/New_York','bowling green|KY':'America/Chicago','rapid city|SD':'America/Denver','el paso|TX':'America/Denver','pensacola|FL':'America/Chicago','panama city|FL':'America/Chicago','scottsbluff|NE':'America/Denver','north platte|NE':'America/Chicago'};
function leadTimeZone(city, state) { const key = String(city || '').trim().toLowerCase().replace(/\s+/g, ' ') + '|' + String(state || '').trim().toUpperCase(); return US_CITY_TIME_ZONES[key] || US_STATE_TIME_ZONES[String(state || '').trim().toUpperCase()] || ''; }
const LEAD_TIME_FORMATTERS = new Map();
function leadTimeFormatters(zone) {
  if (!LEAD_TIME_FORMATTERS.has(zone)) LEAD_TIME_FORMATTERS.set(zone, {
    time: new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit',hour12:true}),
    zone: new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'short'})
  });
  return LEAD_TIME_FORMATTERS.get(zone);
}
function leadLocationTime(city, state) { const location = [city, state].filter(Boolean).join(', '); const zone = leadTimeZone(city, state); if (!zone) return esc(location || '—'); try { const formatters=leadTimeFormatters(zone); const now=new Date(); const time=formatters.time.format(now); const abbr=formatters.zone.formatToParts(now).find(p=>p.type==='timeZoneName')?.value || zone; return esc(location || '—') + '<small class="leadLocalTime" data-lead-zone="' + esc(zone) + '">' + esc(abbr) + ' · ' + esc(time) + '</small>'; } catch { return esc(location || '—'); } }
function updateLeadLocalTimes() {
  if (!['database','called','saved','soleProprietors'].includes(currentView)) return;
  const nodes=document.querySelectorAll('[data-lead-zone]');
  if (!nodes.length) return;
  const now=new Date();
  nodes.forEach(node => { try { const formatters=leadTimeFormatters(node.dataset.leadZone); const abbr=formatters.zone.formatToParts(now).find(p=>p.type==='timeZoneName')?.value || node.dataset.leadZone; node.textContent=abbr+' · '+formatters.time.format(now); } catch {} });
}
setInterval(updateLeadLocalTimes, 30000);
function updateUsTimeZones() {
  const now = new Date();
  document.querySelectorAll('[data-clock-time]').forEach(node => {
    const zone = node.dataset.clockTime;
    const options = zone === 'local' ? {} : { timeZone: zone };
    try {
      node.textContent = new Intl.DateTimeFormat('en-US', {
        ...options, hour: '2-digit', minute: '2-digit', hour12: true
      }).format(now);
      const dateNode = document.querySelector('[data-clock-date="' + zone + '"]');
      if (dateNode) dateNode.textContent = new Intl.DateTimeFormat('en-US', {
        ...options, weekday: 'short', month: 'short', day: 'numeric'
      }).format(now);
      const zoneNode = document.querySelector('[data-clock-zone="' + zone + '"]');
      if (zoneNode) {
        const formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZoneName: 'short' });
        const abbreviation = formatter.formatToParts(now).find(part => part.type === 'timeZoneName')?.value || '';
        zoneNode.textContent = zone === 'local'
          ? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local time') + (abbreviation ? ' · ' + abbreviation : '')
          : abbreviation;
      }
    } catch (error) {
      node.textContent = 'Unavailable';
      const dateNode = document.querySelector('[data-clock-date="' + zone + '"]');
      if (dateNode) dateNode.textContent = 'Time zone unavailable';
    }
  });
}
updateUsTimeZones();
setInterval(updateUsTimeZones, 30000);

const US_STATE_NAMES = {"AL":"Alabama","AK":"Alaska","AZ":"Arizona","AR":"Arkansas","CA":"California","CO":"Colorado","CT":"Connecticut","DE":"Delaware","FL":"Florida","GA":"Georgia","HI":"Hawaii","ID":"Idaho","IL":"Illinois","IN":"Indiana","IA":"Iowa","KS":"Kansas","KY":"Kentucky","LA":"Louisiana","ME":"Maine","MD":"Maryland","MA":"Massachusetts","MI":"Michigan","MN":"Minnesota","MS":"Mississippi","MO":"Missouri","MT":"Montana","NE":"Nebraska","NV":"Nevada","NH":"New Hampshire","NJ":"New Jersey","NM":"New Mexico","NY":"New York","NC":"North Carolina","ND":"North Dakota","OH":"Ohio","OK":"Oklahoma","OR":"Oregon","PA":"Pennsylvania","RI":"Rhode Island","SC":"South Carolina","SD":"South Dakota","TN":"Tennessee","TX":"Texas","UT":"Utah","VT":"Vermont","VA":"Virginia","WA":"Washington","WV":"West Virginia","WI":"Wisconsin","WY":"Wyoming","DC":"District of Columbia"};
const US_TIME_ZONE_LABELS = {
  pacific:'Pacific Time', mountain:'Mountain Time', central:'Central Time',
  eastern:'Eastern Time', alaska:'Alaska Time', hawaii:'Hawaii Time'
};
const US_TIME_ZONE_COLORS = {
  pacific:'#3978bd', mountain:'#159889', central:'#d69a39',
  eastern:'#8068bb', alaska:'#348da8', hawaii:'#c86e98'
};
const US_SPLIT_TIME_ZONE_NOTES = {
  AK:'Most of Alaska uses Alaska Time; the far-western Aleutian Islands use Hawaii-Aleutian time.',
  FL:'The western Panhandle uses Central Time; most of Florida uses Eastern Time.',
  ID:'Northern Idaho uses Pacific Time; most of the state uses Mountain Time.',
  IN:'A small part of northwest and southwest Indiana uses Central Time; most uses Eastern Time.',
  KS:'A small area in the far-west uses Mountain Time; most uses Central Time.',
  KY:'Western Kentucky uses Central Time; most uses Eastern Time.',
  MI:'A small area in the western Upper Peninsula uses Central Time; most uses Eastern Time.',
  NE:'The western part uses Mountain Time; most uses Central Time.',
  ND:'The southwest uses Mountain Time; most uses Central Time.',
  OR:'Most of Oregon uses Pacific Time; a small eastern area uses Mountain Time.',
  SD:'The western part uses Mountain Time; the eastern part uses Central Time.',
  TN:'The western part uses Central Time; the eastern part uses Eastern Time.',
  TX:'Far-west Texas uses Mountain Time; most of the state uses Central Time.'
};
function usTimeZoneGroup(zone) {
  if (!zone) return 'eastern';
  if (zone.includes('Los_Angeles')) return 'pacific';
  if (zone.includes('Anchorage')) return 'alaska';
  if (zone.includes('Honolulu')) return 'hawaii';
  if (zone.includes('Denver') || zone.includes('Boise') || zone.includes('Phoenix')) return 'mountain';
  if (zone.includes('Chicago') || zone.includes('Indiana/Knox') || zone.includes('Kentucky/Monticello')) return 'central';
  return 'eastern';
}
let selectedUsMapState = 'CA';
let hoveredUsMapState = '';
function formatUsStateClock(code) {
  const zone = US_STATE_TIME_ZONES[code] || 'America/New_York';
  const now = new Date();
  const time = new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true}).format(now);
  const date = new Intl.DateTimeFormat('en-US',{timeZone:zone,weekday:'long',month:'long',day:'numeric',year:'numeric'}).format(now);
  const abbreviation = new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'short'}).formatToParts(now).find(part=>part.type==='timeZoneName')?.value || '';
  return {zone,time,date,abbreviation};
}
function updateUsMapDetails(code) {
  if (!code || !US_STATE_NAMES[code]) return;
  const clock = formatUsStateClock(code);
  const zoneGroup = usTimeZoneGroup(US_STATE_TIME_ZONES[code]);
  const name = US_STATE_NAMES[code];
  const nameNode = $('usMapStateName');
  if (!nameNode) return;
  nameNode.textContent = name;
  $('usMapStateTime').textContent = clock.time;
  $('usMapStateDate').textContent = clock.date;
  $('usMapStateZone').textContent = clock.abbreviation + ' · ' + US_TIME_ZONE_LABELS[zoneGroup].toUpperCase();
  $('usMapStateAbbr').textContent = code + ' · USA';
  $('usMapDetails').style.setProperty('--selected-zone-color',US_TIME_ZONE_COLORS[zoneGroup]);
  $('usMapStateNote').textContent = US_SPLIT_TIME_ZONE_NOTES[code] || 'Live local time based on ' + clock.zone + '. The map color identifies this state’s primary time zone.';
}
function initializeUsStateMap() {
  const mount = $('usMapMount');
  if (!mount || mount.dataset.initialized === 'true') return;
  mount.dataset.initialized = 'true';
  const states = mount.querySelectorAll('[data-state]');
  states.forEach(state => {
    const code = state.dataset.state;
    const zoneGroup = usTimeZoneGroup(US_STATE_TIME_ZONES[code]);
    state.style.setProperty('--zone-color',US_TIME_ZONE_COLORS[zoneGroup]);
    state.dataset.timeZone = US_STATE_TIME_ZONES[code] || 'America/New_York';
    state.setAttribute('aria-pressed',String(code === selectedUsMapState));
    state.addEventListener('pointerenter',() => { hoveredUsMapState=code; updateUsMapDetails(code); });
    state.addEventListener('pointerleave',() => { hoveredUsMapState=''; updateUsMapDetails(selectedUsMapState); });
    state.addEventListener('focus',() => { hoveredUsMapState=code; updateUsMapDetails(code); });
    state.addEventListener('blur',() => { hoveredUsMapState=''; updateUsMapDetails(selectedUsMapState); });
    state.addEventListener('click',() => {
      selectedUsMapState=code;
      states.forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.state===code)));
      updateUsMapDetails(code);
    });
    state.addEventListener('keydown',event=>{
      if(event.key==='Enter'||event.key===' '){event.preventDefault();state.click();}
    });
  });

  const svgRoot = mount.querySelector('svg');
  states.forEach(state => {
    const code = state.dataset.state;
    const shape = state.matches('path') ? state : state.querySelector('path');
    if (!shape || code === 'DC' || code === 'AK' || code === 'HI') return;
    try {
      const bounds = shape.getBBox();
      if (bounds.width < 20 || bounds.height < 13) return;
      const label = document.createElementNS('http://www.w3.org/2000/svg','text');
      label.setAttribute('class','usStateLabel');
      label.setAttribute('x',String(bounds.x + bounds.width / 2));
      label.setAttribute('y',String(bounds.y + bounds.height / 2));
      label.setAttribute('font-size',String(Math.max(8,Math.min(13,Math.min(bounds.width,bounds.height)*0.27))));
      label.textContent = code;
      svgRoot.appendChild(label);
    } catch {}
  });
  updateUsMapDetails(selectedUsMapState);
}
function updateUsMapClock() {
  const code = hoveredUsMapState || selectedUsMapState;
  if (code) updateUsMapDetails(code);
}
initializeUsStateMap();
setInterval(() => { if (currentView === 'dashboard') updateUsMapClock(); },30000);

function setCollapsedPreference(key, collapsed) {
  try { localStorage.setItem(key, collapsed ? '1' : '0'); } catch {}
}
function getCollapsedPreference(key) {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}
function applySidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const button = $('sidebarToggle');
  if (button) {
    button.setAttribute('aria-expanded', String(!collapsed));
    button.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    button.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    button.querySelector('span').textContent = collapsed ? '›' : '‹';
  }
  setCollapsedPreference('pioneer.sidebarCollapsed', collapsed);
}
function applyDashboardStatsCollapsed(collapsed) {
  const panel = $('dashboardStats');
  const button = $('toggleDashboardStats');
  if (!panel || !button) return;
  panel.classList.toggle('stats-collapsed', collapsed);
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Expand healthcare leads overview' : 'Collapse healthcare leads overview');
  button.title = collapsed ? 'Expand healthcare leads overview' : 'Collapse healthcare leads overview';
  button.textContent = collapsed ? 'Expand' : 'Collapse';
  setCollapsedPreference('pioneer.dashboardStatsCollapsed', collapsed);
}
function applyClockCollapsed(collapsed) {
  const panel = $('usTimeZones');
  const button = $('toggleClockPanel');
  if (!panel || !button) return;
  panel.classList.toggle('clock-collapsed', collapsed);
  button.setAttribute('aria-expanded', String(!collapsed));
  button.textContent = collapsed ? 'Expand' : 'Collapse';
  setCollapsedPreference('pioneer.clockCollapsed', collapsed);
}
applySidebarCollapsed(getCollapsedPreference('pioneer.sidebarCollapsed'));
applyClockCollapsed(getCollapsedPreference('pioneer.clockCollapsed'));
function applyDatabaseFiltersCollapsed(collapsed) {
  const panel = $('databaseFilterPanel');
  const content = $('databaseFilterContent');
  const button = $('toggleDatabaseFilters');
  if (!panel || !content || !button) return;
  panel.classList.toggle('filters-collapsed', collapsed);
  content.classList.toggle('hidden', collapsed);
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Expand database filters' : 'Collapse database filters');
  button.title = collapsed ? 'Show filters' : 'Hide filters';
  button.querySelector('span').textContent = collapsed ? '☷' : '×';
  setCollapsedPreference('pioneer.databaseFiltersCollapsed', collapsed);
}
let databaseFiltersStartCollapsed = true;
try { const savedDatabaseFiltersState = localStorage.getItem('pioneer.databaseFiltersCollapsed'); if (savedDatabaseFiltersState !== null) databaseFiltersStartCollapsed = savedDatabaseFiltersState === '1'; } catch {}
applyDatabaseFiltersCollapsed(databaseFiltersStartCollapsed);
$('toggleDatabaseFilters').addEventListener('click', () => {
  applyDatabaseFiltersCollapsed(!$('databaseFilterPanel').classList.contains('filters-collapsed'));
});
function applyNppesFiltersCollapsed(collapsed) {
  const panel = $('nppesFilterPanel');
  const content = $('nppesFilterContent');
  const button = $('toggleNppesFilters');
  if (!panel || !content || !button) return;
  panel.classList.toggle('filters-collapsed', collapsed);
  content.classList.toggle('hidden', collapsed);
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Expand NPPES filters' : 'Collapse NPPES filters');
  button.title = collapsed ? 'Show filters' : 'Hide filters';
  button.querySelector('span').textContent = collapsed ? '☷' : '×';
  try { localStorage.setItem('pioneer.nppesFiltersCollapsed', collapsed ? '1' : '0'); } catch {}
}
let nppesFiltersStartCollapsed = true;
try { const savedNppesFiltersState = localStorage.getItem('pioneer.nppesFiltersCollapsed'); if (savedNppesFiltersState !== null) nppesFiltersStartCollapsed = savedNppesFiltersState === '1'; } catch {}
applyNppesFiltersCollapsed(nppesFiltersStartCollapsed);
$('toggleNppesFilters').addEventListener('click', () => {
  applyNppesFiltersCollapsed(!$('nppesFilterPanel').classList.contains('filters-collapsed'));
});
applyDashboardStatsCollapsed(getCollapsedPreference('pioneer.dashboardStatsCollapsed'));
$('sidebarToggle').addEventListener('click', () => applySidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')));
$('toggleClockPanel').addEventListener('click', () => applyClockCollapsed(!$('usTimeZones').classList.contains('clock-collapsed')));
$('toggleDashboardStats').addEventListener('click', () => applyDashboardStatsCollapsed(!$('dashboardStats').classList.contains('stats-collapsed')));

function setStatus(message) { const settingsStatus = $('settingsActionStatus'); if (settingsStatus) settingsStatus.textContent = message; }
function setSyncIndicator(state, title = '') {
  const glyph = state === 'running' ? '↻' : state === 'error' ? '!' : state === 'done' ? '✓' : '';
  for (const id of ['databaseSyncIndicator','nppesSyncIndicator']) {
    const indicator = $(id);
    if (!indicator) continue;
    indicator.dataset.state = state;
    indicator.title = title || (state === 'running' ? 'Sync in progress' : state === 'done' ? 'Sync complete' : state === 'error' ? 'Sync encountered an error' : 'Sync status');
    indicator.setAttribute('aria-label', indicator.title);
    indicator.querySelector('.syncIndicatorGlyph').textContent = glyph;
  }
}
async function refreshDashboardOverview() {
  const stats = await window.pioneer.stats();
  $('total').textContent = Number(stats.total || 0).toLocaleString();
  $('states').textContent = `${stats.states || 0} / ${stats.stateCount || 51}`;
  $('highPotential').textContent = Number(stats.highPotential || 0).toLocaleString();
  $('followUpsToday').textContent = Number(stats.followUpsToday || 0).toLocaleString();
  $('followUpsOverdue').textContent = `${Number(stats.followUpsOverdue || 0).toLocaleString()} overdue follow-ups`;
  if (stats.lastImport) {
    const date = new Date(stats.lastImport.started_at + 'Z');
    $('lastImport').textContent = Number.isNaN(date.getTime()) ? 'Available' : date.toLocaleDateString();
    $('importStatus').textContent = `${stats.lastImport.status} · ${Number(stats.lastImport.imported || 0).toLocaleString()} records`;
  } else {
    $('lastImport').textContent = 'Never';
    $('importStatus').textContent = 'Awaiting first sync';
  }
}
function showView(name) {
  currentView = name;
  const panelView = ['saved','soleProprietors'].includes(name) ? 'database' : name;
  for (const view of ['dashboard','database','called','crm','emailLeads','nppes','npiLookup','maps','mailbox','settings']) {
    const panel = $(`${view}View`);
    if (panel) panel.classList.toggle('hidden', view !== panelView);
  }
  document.querySelectorAll('.nav').forEach(button => {
    const active = button.dataset.view === name;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (name === 'dashboard') refreshDashboardOverview().catch(error => { $('importStatus').textContent = 'Unable to load overview: ' + error.message; });
  if (name === 'called') refreshCalledLeads().catch(error => { $('calledLeadsRows').innerHTML = '<tr><td colspan="7" class="empty">' + esc(error.message) + '</td></tr>'; });
  if (name === 'crm') refreshCrmPipeline().catch(error => { $('crmPipelineBoard').textContent = error.message; });
  if (name === 'emailLeads') refreshEmailLeads().catch(error => { $('emailLeadsStatus').textContent = error.message; });
  if (name === 'mailbox') { setMailboxSection('mail'); refreshMailbox().catch(error => { $('mailboxStatus').textContent = error.message; }); }
  if (name === 'nppes') refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; });
  if (name === 'database' || name === 'saved' || name === 'soleProprietors') refresh(true).catch(error => setStatus(error.message));
}
refreshDashboardOverview().catch(error => { $('importStatus').textContent = 'Unable to load overview: ' + error.message; });
async function refresh(resetPage = false) {
  const requestId = ++refreshSequence;
  if (resetPage) currentPage = 0;
  const activeFilters = { ...filters(), ...(currentView === 'saved' ? { savedOnly: true } : {}), ...(currentView === 'soleProprietors' ? { soleProprietorOnly: true } : {}) };

  // Static dropdown data is loaded once per app session, not on every table refresh.
  if (!databaseOptionsCache) {
    databaseOptionsCache = Promise.all([window.pioneer.states(), window.pioneer.hospitalTypes()])
      .then(([states, types]) => ({ states, types }));
  }
  const [optionData, total, soleCount] = await Promise.all([
    databaseOptionsCache,
    window.pioneer.count(activeFilters),
    window.pioneer.soleProprietorsCount()
  ]);
  if (requestId !== refreshSequence) return;

  $('soleProprietorNavCount').textContent = Number(soleCount || 0).toLocaleString();
  $('leadDatabaseTitle').textContent = currentView === 'saved' ? 'Saved Leads' : currentView === 'soleProprietors' ? 'Sole Proprietors' : 'Lead database';
  $('leadDatabaseSubtitle').textContent = currentView === 'saved' ? 'Your bookmarked hospitals, clinics and physician prospects' : currentView === 'soleProprietors' ? 'Only records explicitly marked Sole Proprietor = Yes in the official NPPES Registry.' : 'Hospitals, clinics, medical groups and individual providers';
  document.querySelectorAll('#databaseView .websiteColumn').forEach(column => { column.hidden = currentView === 'soleProprietors' || currentView === 'saved'; });

  if (!databaseDropdownsInitialized) {
    const selected = $('state').value;
    $('state').innerHTML = '<option value="">All states</option>' + optionData.states.map(s => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join('');
    $('state').value = selected;
    const selectedType = $('type').value;
    $('type').innerHTML = '<option value="">All facility types / specialties</option>' + optionData.types.map(type => `<option value="${esc(type)}">${esc(type)}</option>`).join('');
    $('type').value = selectedType;
    const nppesSelected = $('nppesState').value;
    $('nppesState').innerHTML = '<option value="">Choose state</option><option value="ALL">All States (Nationwide)</option>' + optionData.states.map(s => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join('');
    $('nppesState').value = nppesSelected;
    databaseDropdownsInitialized = true;
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  currentPage = Math.min(currentPage, totalPages - 1);
  const rows = await window.pioneer.list({ ...activeFilters, limit: PAGE_SIZE, offset: currentPage * PAGE_SIZE });
  if (requestId !== refreshSequence) return;

  $('rows').innerHTML = rows.length ? rows.map(r => {
    const score = Number(r.lead_score || 0);
    const scoreClass = score >= 70 ? 'score-high' : score >= 45 ? 'score-medium' : 'score-low';
    return `<tr data-id="${esc(r.facility_id)}"><td>${esc(r.facility_name)}${currentView === 'soleProprietors' ? '<small class="leadZip">Sole Proprietor: Yes</small>' : ''}</td><td>${leadLocationTime(r.city, r.state) + (r.zip_code ? '<small class="leadZip">' + esc(r.zip_code) + '</small>' : '')}</td><td><span class="leadPhoneValue">${esc(r.phone || '—')}</span><span class="leadPhoneActions">${r.phone ? '<button class="mailAction callLead" title="Call this lead" aria-label="Call this lead">☎</button>' : ''}${r.contact_email ? '<button class="mailAction emailLead" title="Compose email" aria-label="Email this lead">✉</button>' : ''}</span></td><td>${esc(r.hospital_type || '—')}</td><td><span class="sourceIdValue">${esc(r.facility_id)}</span>${/^NPI-\d{10}$/.test(String(r.facility_id || '')) ? ` <button type="button" class="mailAction inlineNpiLookup" data-npi="${esc(String(r.facility_id).slice(4))}" title="Open full NPI Lookup details" aria-label="Open NPI Lookup details">⌕</button>` : ''}</td><td>${esc(r.source)}</td>${currentView === 'soleProprietors' ? '' : `<td>${r.website ? `<a href="#" class="externalLink" data-url="${esc(r.website)}">Website</a>` : '—'}</td>`}<td><span class="score-pill ${scoreClass}" title="${esc(scoreTooltip(r))}">${score}/100</span></td><td><select class="leadStatus" aria-label="Lead status">${LEAD_STATUSES.map(s => `<option value="${esc(s)}" ${s === r.lead_status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></td><td><input class="followUpDate" type="date" value="${esc(r.follow_up_date || '')}" aria-label="Follow-up date"></td><td><input class="contactEmail" type="email" maxlength="254" value="${esc(r.contact_email || '')}" placeholder="Email address" aria-label="Contact email"></td><td><textarea class="leadNotes" maxlength="5000" aria-label="Lead notes">${esc(r.lead_notes)}</textarea></td><td><button class="secondary saveLead">Save</button><button class="mailAction toggleSaved ${r.is_saved ? 'is-saved' : ''}" title="${r.is_saved ? 'Remove from Saved Leads' : 'Save lead'}" aria-label="${r.is_saved ? 'Remove from Saved Leads' : 'Save lead'}">${r.is_saved ? '★' : '☆'}</button><button class="secondary activityHistory">History</button> </td></tr>`;
  }).join('') : `<tr><td colspan="13" class="empty">${currentView === 'soleProprietors' ? 'No records currently have Sole Proprietor = Yes verified by NPPES. Run an Official NPPES doctor search to refresh provider data.' : 'No matching records.'}</td></tr>`;
  document.querySelectorAll('#databaseView #rows td:nth-child(7)').forEach(cell => { cell.hidden = currentView === 'saved'; });
  const first = total ? currentPage * PAGE_SIZE + 1 : 0;
  const last = Math.min(total, (currentPage + 1) * PAGE_SIZE);
  $('shown').textContent = total ? `${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()} records` : '0 records';
  $('pageInfo').textContent = `Page ${currentPage + 1} of ${totalPages.toLocaleString()}`;
  $('prevPage').disabled = currentPage === 0;
  $('nextPage').disabled = currentPage >= totalPages - 1;
}

async function refreshCalledLeads() {
  const rows = await window.pioneer.calledLeadsList();
  $('calledLeadsCount').textContent = rows.length.toLocaleString() + ' dialed lead(s)';
  $('calledLeadsRows').innerHTML = rows.length ? rows.map(row => {
    const calledDate = row.called_at ? new Date(row.called_at).toLocaleString() : '—';
    return `<tr data-id="${esc(row.facility_id)}" data-phone="${esc(row.phone || '')}"><td>${esc(row.facility_name)}</td><td>${leadLocationTime(row.city,row.state)}</td><td><span class="leadPhoneValue">${esc(row.phone || '—')}</span>${row.phone ? ' <button class="secondary dialedLeadCall">☎ Call</button>' : ''}</td><td>${esc(row.source || '—')}</td><td>${esc(calledDate)}</td><td>${esc(row.facility_id)}</td><td><button class="secondary restoreCalledLead">↶ Restore to active</button><button class="secondary calledLeadHistory">History</button></td></tr>`;
  }).join('') : '<tr><td colspan="7" class="empty">No dialed leads yet. A lead appears here when its calling app is launched. This records that the dialer opened; it does not confirm a completed conversation.</td></tr>';
}
$('calledLeadsRows').addEventListener('click', async event => {
  const row = event.target.closest('tr');
  if (!row) return;
  const history = event.target.closest('.calledLeadHistory');
  if (history) { openLeadActivity(row.dataset.id,row.querySelector('td')?.textContent).catch(error => { $('activityStatus').textContent = error.message; }); return; }
  const call = event.target.closest('.dialedLeadCall');
  if (call) {
    const number = String(row.dataset.phone || '').replace(/[^+0-9]/g, '');
    if (!number) return;
    call.disabled = true;
    try {
      await window.pioneer.chooseAndCall(number);
      $('calledLeadsCount').textContent = 'Dialer opened for ' + (row.querySelector('td')?.textContent || 'selected lead') + '.';
    } catch (error) {
      $('calledLeadsCount').textContent = 'Could not open dialer: ' + error.message;
    } finally { call.disabled = false; }
    return;
  }
  const restore = event.target.closest('.restoreCalledLead');
  if (!restore) return;
  restore.disabled = true;
  try {
    await window.pioneer.setLeadCalled({ facilityId: row.dataset.id, called: false });
    $('calledLeadsCount').textContent = 'Lead restored to active Healthcare Leads.';
    await refreshCalledLeads();
  } catch (error) { $('calledLeadsCount').textContent = 'Could not restore lead: ' + error.message; restore.disabled = false; }
});

let mailboxIsConfigured = false;
let currentMailFolder = 'INBOX';
let currentMailOffset = 0, currentMailTotal = 0, currentMailUid = null;
let currentMailFolders = [];
const MAIL_PAGE_SIZE = 40;
let currentMailAttachments = [];
let currentReadMessage = null;
async function refreshMailbox() {
  const status = await window.pioneer.mailboxStatus();
  mailboxIsConfigured = !!status.configured;
  $('mailboxSetup').classList.toggle('hidden', status.configured);
  $('mailWorkspace').classList.toggle('hidden', !status.configured);
  $('composeEmailBtn').disabled = !status.configured;
  if (!status.configured) {
    $('mailboxStatus').textContent = 'No mailbox connected. Add your email account below to enable Inbox and sending.';
    return;
  }
  $('mailboxStatus').textContent = 'Connected account: ' + status.email + ' · ' + status.imapHost + ' / ' + status.smtpHost;
  $('mailEmail').value = status.email || '';
  $('mailUsername').value = status.email || '';
  await loadMailFolders();
}
async function loadMailFolders() {
  const folders = await window.pioneer.mailboxFolders();
  currentMailFolders = folders;
  const folderIcons = { Inbox: '▣', 'Sent Items': '↗', Drafts: '▤', 'Spam / Junk': '⚑', Trash: '⌫', Archive: '▣' };
  $('mailFolderList').innerHTML = folders.map(folder => {
    const label = folder.label || (folder.specialUse === '\\Inbox' ? 'Inbox' : folder.name || folder.path);
    const count = Number.isFinite(folder.messageCount) ? '<span class="mailFolderCount" aria-label="' + folder.messageCount + ' messages">' + folder.messageCount.toLocaleString() + '</span>' : '';
    return '<button class="mailFolderBtn ' + (folder.path === currentMailFolder ? 'active' : '') + '" data-folder="' + esc(folder.path) + '"><span class="mailFolderIcon">' + (folderIcons[label] || '▱') + '</span><span class="mailFolderLabel">' + esc(label) + '</span>' + count + '</button>';
  }).join('');
  if (!folders.some(folder => folder.path === currentMailFolder)) {
    const inbox = folders.find(folder => folder.specialUse === '\\Inbox' || folder.path.toUpperCase() === 'INBOX');
    currentMailFolder = inbox?.path || folders[0]?.path || 'INBOX';
  }
  await loadMailMessages();
}
let mailboxListLoading = false;
let mailboxReloadQueued = false;
let mailboxLastRenderKey = '';
let mailboxLastSyncAt = 0;
async function loadMailMessages(options = {}) {
  const silent = options.silent === true;
  if (mailboxListLoading) { mailboxReloadQueued = true; return; }
  mailboxListLoading = true;
  const folderAtRequest = currentMailFolder;
  const offsetAtRequest = currentMailOffset;
  const queryAtRequest = $('mailSearchInput').value.trim();
  const unreadAtRequest = $('mailUnreadOnly').checked;
  const activeFolder = currentMailFolders.find(folder => folder.path === folderAtRequest);
  $('mailFolderTitle').textContent = activeFolder?.label || activeFolder?.name || folderAtRequest;
  const hasVisibleMessages = $('mailMessageList').dataset.loaded === 'true';
  if (!silent && !hasVisibleMessages) $('mailMessageList').innerHTML = '<div class="empty">Loading messages…</div>';
  try {
    const result = await window.pioneer.mailboxList({ folder: folderAtRequest, limit: MAIL_PAGE_SIZE, offset: offsetAtRequest, query: queryAtRequest, unreadOnly: unreadAtRequest });
    // Ignore responses that arrived after the user switched folders or changed filters.
    if (folderAtRequest !== currentMailFolder || offsetAtRequest !== currentMailOffset ||
        queryAtRequest !== $('mailSearchInput').value.trim() || unreadAtRequest !== $('mailUnreadOnly').checked) return;
    currentMailTotal = result.total;
    $('mailCount').textContent = result.total.toLocaleString() + ' matching messages';
    const page = Math.floor(currentMailOffset / MAIL_PAGE_SIZE) + 1;
    const pages = Math.max(1, Math.ceil(currentMailTotal / MAIL_PAGE_SIZE));
    $('mailPageInfo').textContent = `Page ${page} of ${pages}`;
    $('mailPrevPage').disabled = currentMailOffset <= 0;
    $('mailNextPage').disabled = currentMailOffset + MAIL_PAGE_SIZE >= currentMailTotal;
    const renderKey = JSON.stringify({ folder: folderAtRequest, offset: offsetAtRequest, total: result.total, messages: result.messages });
    if (renderKey !== mailboxLastRenderKey) {
      $('mailMessageList').innerHTML = result.messages.length ? result.messages.map(message => {
        const sender = message.from.map(person => person.name || person.address).join(', ') || 'Unknown sender';
        const unread = !message.flags.includes('\\Seen');
        const selected = Number(message.uid) === Number(currentMailUid);
        const date = message.date ? new Date(message.date) : null;
        const dateLabel = date ? (date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString([], { month: 'short', day: 'numeric' })) : '';
        const initials = sender.split(/[\\s@._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '•';
        const recipient = message.to.map(person => person.address).filter(Boolean).join(', ');
        return '<button class="mailMessageItem ' + (unread ? 'unread' : '') + (selected ? ' selected' : '') + '" data-uid="' + message.uid + '" aria-label="' + esc('Open email from ' + sender + ': ' + (message.subject || 'No subject')) + '">' +
          '<span class="mailAvatar" aria-hidden="true">' + esc(initials) + '</span>' +
          '<span class="mailMessageContent"><span class="mailMessageTop"><b>' + esc(sender) + '</b><small>' + esc(dateLabel) + '</small></span>' +
          '<strong>' + esc(message.subject || '(no subject)') + '</strong>' +
          '<span class="mailMessagePreview">' + esc(recipient ? 'To: ' + recipient : 'No recipient details') + '</span></span>' +
          '<span class="mailUnreadDot" aria-label="' + (unread ? 'Unread' : 'Read') + '"></span></button>';
      }).join('') : '<div class="empty">This folder is empty.</div>';
      $('mailMessageList').dataset.loaded = 'true';
      mailboxLastRenderKey = renderKey;
    }
    mailboxLastSyncAt = Date.now();
  } finally {
    mailboxListLoading = false;
    if (mailboxReloadQueued) {
      mailboxReloadQueued = false;
      setTimeout(() => loadMailMessages({ silent: true }).catch(() => {}), 0);
    }
  }
}

let mailReadRequestSequence = 0;
async function readMailMessage(uid) {
  const requestId = ++mailReadRequestSequence;
  const folderAtRequest = currentMailFolder;
  const messageListItem = $('mailMessageList').querySelector('[data-uid="' + String(uid) + '"]');
  if (messageListItem) messageListItem.classList.add('loading');
  $('mailboxStatus').textContent = 'Opening email…';
  try {
    const message = await window.pioneer.mailboxRead({ folder: folderAtRequest, uid });
    // A slower previous request must never replace the email the user selected most recently.
    if (requestId !== mailReadRequestSequence || folderAtRequest !== currentMailFolder) return;
    currentMailUid = Number(uid);
  $('mailReaderEmpty').classList.add('hidden');
  $('mailReaderContent').classList.remove('hidden');
  currentReadMessage = message;
  $('mailReadSubject').textContent = message.subject;
  $('mailReadMeta').textContent = ['From: ' + message.from, 'To: ' + message.to, ...(message.cc ? ['CC: ' + message.cc] : []), ...(message.date ? [new Date(message.date).toLocaleString()] : [])].join(String.fromCharCode(10));
  $('mailReadAttachments').innerHTML = (message.attachments || []).map(file => '<button class="secondary saveMailAttachment" data-index="' + file.index + '">' + esc(file.filename) + ' · Download</button>').join('');
  $('mailReadBody').textContent = message.text || '[This email has no plain-text body. For security, HTML email content is not rendered in this view.]';
  const listItem = $('mailMessageList').querySelector('[data-uid="' + String(uid) + '"]');
  if (listItem) {
    listItem.classList.remove('unread');
    const unreadFlag = listItem.querySelector('.mailMessageFlags');
    if (unreadFlag) unreadFlag.textContent = '';
    listItem.classList.add('selected');
  }
  $('mailboxStatus').textContent = '';
  } finally {
    if (messageListItem) messageListItem.classList.remove('loading');
  }
}
let activeComposeLeadId = null;
let MAIL_TEMPLATES = {
  intro: {
    name: 'Initial provider introduction',
    subject: 'A quick introduction | Medical Billing Support',
    body: 'Hello,\n\nI’m reaching out to introduce our medical billing and revenue cycle management services. We support healthcare practices with claims processing, payment posting, denial follow-up, and other day-to-day billing operations.\n\nIf improving collections or reducing administrative workload is a priority for your practice, I’d welcome the opportunity to learn about your current process and see whether our team could help.\n\nWould you be available for a brief introductory conversation?\n\nBest regards,\n[Your name]\nPioneer Billing\n[Phone] | [Email]'
  },
  followup: {
    name: 'Follow-up after initial email',
    subject: 'Following up | Medical Billing Support',
    body: 'Hello,\n\nI wanted to follow up on my previous email about medical billing and revenue cycle support for your practice.\n\nIf this is something you are currently reviewing, I would be happy to arrange a short conversation at a time convenient for you. If someone else handles billing decisions, I’d appreciate being pointed in the right direction.\n\nThank you for your time.\n\nBest regards,\n[Your name]\nPioneer Billing\n[Phone] | [Email]'
  },
  meeting: {
    name: 'Request a brief meeting',
    subject: 'Could we schedule a brief introduction?',
    body: 'Hello,\n\nI’d appreciate 15 minutes to introduce our medical billing services and understand your practice’s current revenue cycle workflow. We can discuss your priorities and determine whether there may be a fit.\n\nWould [day/time option 1] or [day/time option 2] work for you? I’m happy to coordinate around your schedule.\n\nBest regards,\n[Your name]\nPioneer Billing\n[Phone] | [Email]'
  },
  voicemail: {
    name: 'Call / voicemail follow-up',
    subject: 'Following up on my call',
    body: 'Hello,\n\nI recently tried reaching you by phone and wanted to follow up by email as well. I’m contacting you regarding medical billing and revenue cycle support for your practice.\n\nIf you’re open to a brief conversation, please let me know a convenient time or the best number to reach you.\n\nThank you,\n[Your name]\nPioneer Billing\n[Phone] | [Email]'
  },
  documents: {
    name: 'Request information for review',
    subject: 'Information for a medical billing review',
    body: 'Hello,\n\nThank you for considering a review of your practice’s billing workflow. To understand your needs and prepare a relevant discussion, could you please share [list the non-sensitive information required]?\n\nPlease do not send patient information or protected health information by regular email. We can arrange an appropriate secure method if any sensitive information is needed.\n\nBest regards,\n[Your name]\nPioneer Billing\n[Phone] | [Email]'
  },
  thankyou: {
    name: 'Thank you after a meeting',
    subject: 'Thank you for your time',
    body: 'Hello,\n\nThank you for taking the time to speak with me. I appreciated learning more about your practice and its billing priorities.\n\nAs discussed, the next step is [agreed next step]. Please let me know if there is anything else you would like us to prepare before then.\n\nThank you again,\n[Your name]\nPioneer Billing\n[Phone] | [Email]'
  }
};

const MAIL_TEMPLATE_STORAGE_KEY = 'pioneerBilling.mailTemplates.v1';
const MAIL_TEMPLATE_DELETED_KEY = 'pioneerBilling.mailTemplates.deleted.v1';
let editingMailTemplateId = null;
let deletedMailTemplateIds = new Set();
function loadSavedMailTemplates() {
  try {
    const defaults = MAIL_TEMPLATES;
    const saved = JSON.parse(localStorage.getItem(MAIL_TEMPLATE_STORAGE_KEY) || 'null');
    const deleted = JSON.parse(localStorage.getItem(MAIL_TEMPLATE_DELETED_KEY) || '[]');
    deletedMailTemplateIds = new Set(Array.isArray(deleted) ? deleted.filter(id => typeof id === 'string') : []);
    const validSaved = saved && typeof saved === 'object' && !Array.isArray(saved)
      ? Object.fromEntries(Object.entries(saved).filter(([id, item]) =>
          /^[a-z0-9_-]{1,80}$/i.test(id) && item && typeof item.name === 'string' && typeof item.subject === 'string' && typeof item.body === 'string'
        ).map(([id, item]) => [id, { name: item.name.slice(0,80), subject: item.subject.slice(0,998), body: item.body }]))
      : {};
    MAIL_TEMPLATES = { ...defaults, ...validSaved };
    deletedMailTemplateIds.forEach(id => { delete MAIL_TEMPLATES[id]; });
  } catch (error) { console.warn('Could not load saved email templates:', error); }
}
function persistMailTemplates() {
  localStorage.setItem(MAIL_TEMPLATE_STORAGE_KEY, JSON.stringify(MAIL_TEMPLATES));
  localStorage.setItem(MAIL_TEMPLATE_DELETED_KEY, JSON.stringify([...deletedMailTemplateIds]));
}
function refreshComposeTemplateOptions() {
  const select = $('composeTemplateSelect');
  if (!select) return;
  const selected = select.value;
  select.innerHTML = '<option value="">Choose a template…</option>' + Object.entries(MAIL_TEMPLATES).map(([id, item]) =>
    '<option value="' + esc(id) + '">' + esc(item.name || id) + '</option>'
  ).join('');
  if (MAIL_TEMPLATES[selected]) select.value = selected;
}
function renderMailTemplateList() {
  const list = $('mailTemplateList');
  const entries = Object.entries(MAIL_TEMPLATES);
  list.innerHTML = entries.length ? entries.map(([id, item]) =>
    '<button type="button" class="mailTemplateListItem' + (id === editingMailTemplateId ? ' active' : '') + '" data-template-id="' + esc(id) + '">' +
    '<b>' + esc(item.name || id) + '</b><span>' + esc(item.subject || 'No subject') + '</span></button>'
  ).join('') : '<div class="mailTemplateListEmpty">No templates yet. Create your first template.</div>';
}
function selectMailTemplateForEditing(id) {
  const item = MAIL_TEMPLATES[id];
  editingMailTemplateId = item ? id : null;
  $('mailTemplateEmpty').classList.toggle('hidden', !!item);
  $('mailTemplateFields').classList.toggle('hidden', !item);
  $('saveMailTemplateBtn').disabled = !item;
  $('deleteMailTemplateBtn').disabled = !item;
  $('mailTemplateEditorTitle').textContent = item ? (item.name || 'Untitled template') : 'Select a template';
  if (item) {
    $('mailTemplateName').value = item.name || '';
    $('mailTemplateSubject').value = item.subject || '';
    $('mailTemplateBody').value = item.body || '';
  }
  renderMailTemplateList();
}
function startNewMailTemplate() {
  const id = 'custom-' + Date.now().toString(36);
  MAIL_TEMPLATES[id] = { name: 'New email template', subject: '', body: '' };
  selectMailTemplateForEditing(id);
  $('mailTemplateName').focus();
  $('mailTemplateName').select();
}
function saveCurrentMailTemplate() {
  if (!editingMailTemplateId || !MAIL_TEMPLATES[editingMailTemplateId]) return;
  const name = $('mailTemplateName').value.trim();
  if (!name) { $('mailTemplateName').focus(); $('mailboxStatus').textContent = 'Enter a template name before saving.'; return; }
  deletedMailTemplateIds.delete(editingMailTemplateId);
  MAIL_TEMPLATES[editingMailTemplateId] = {
    name,
    subject: $('mailTemplateSubject').value.trim(),
    body: $('mailTemplateBody').value
  };
  try {
    persistMailTemplates();
    refreshComposeTemplateOptions();
    selectMailTemplateForEditing(editingMailTemplateId);
    $('mailboxStatus').textContent = 'Template saved on this computer.';
  } catch (error) { $('mailboxStatus').textContent = 'Could not save template: ' + error.message; }
}
function deleteCurrentMailTemplate() {
  if (!editingMailTemplateId || !MAIL_TEMPLATES[editingMailTemplateId]) return;
  const name = MAIL_TEMPLATES[editingMailTemplateId].name || 'this template';
  if (!confirm('Delete "' + name + '"? This cannot be undone.')) return;
  delete MAIL_TEMPLATES[editingMailTemplateId];
  deletedMailTemplateIds.add(editingMailTemplateId);
  try {
    persistMailTemplates();
    refreshComposeTemplateOptions();
    selectMailTemplateForEditing(null);
    $('mailboxStatus').textContent = 'Template deleted.';
  } catch (error) { $('mailboxStatus').textContent = 'Could not delete template: ' + error.message; }
}
function setMailboxSection(section) {
  const templates = section === 'templates';
  const settings = section === 'settings';
  $('mailWorkspace').classList.toggle('hidden', !mailboxIsConfigured || templates || settings);
  $('mailboxSetup').classList.toggle('hidden', templates || (mailboxIsConfigured && !settings));
  $('mailTemplateManager').classList.toggle('hidden', !templates);
  document.querySelectorAll('.mailSectionTab').forEach(button => button.classList.toggle('active', button.dataset.mailSection === section));
  if (templates) renderMailTemplateList();
}
loadSavedMailTemplates();
function openCompose(to = '', subject = '', body = '', leadId = null) {
  activeComposeLeadId = leadId;
  $('composeTo').value = to;
  $('composeCc').value = '';
  $('composeBcc').value = '';
  $('composeCcWrap').classList.add('hidden');
  $('composeBccWrap').classList.add('hidden');
  $('composeSubject').value = subject;
  $('composeBody').value = body;
  $('composeTemplateSelect').value = '';
  currentMailAttachments = [];
  $('composeAttachments').textContent = 'No attachments selected.';
  $('mailCompose').classList.remove('hidden');
  $('composeTo').focus();
}

function nppesFilters() {
  return {
    category: $('nppesCategory').value,
    state: $('nppesState').value,
    city: $('nppesCity').value.trim(),
    specialty: $('nppesSpecialty').value,
    dateField: $('nppesDateField').value,
    dateFrom: $('nppesDateFrom').value,
    dateTo: $('nppesDateTo').value
  };
}
async function refreshNppes(resetPage = false) {
  const requestId = ++nppesRefreshSequence;
  if (resetPage) currentNppesPage = 0;
  const activeFilters = nppesFilters();
  const total = await window.pioneer.countNppes(activeFilters);
  const totalPages = Math.max(1, Math.ceil(total / NPPES_PAGE_SIZE));
  currentNppesPage = Math.min(currentNppesPage, totalPages - 1);
  const rows = await window.pioneer.listNppes({ ...activeFilters, limit: NPPES_PAGE_SIZE, offset: currentNppesPage * NPPES_PAGE_SIZE });
  if (requestId !== nppesRefreshSequence) return;
  $('nppesRows').innerHTML = rows.length ? rows.map(row => {
    const npi = String(row.facility_id || '').replace(/^NPI-/, '');
    const imported = row.imported_at ? new Date(row.imported_at.replace(' ', 'T') + (row.imported_at.endsWith('Z') ? '' : 'Z')).toLocaleDateString() : '—';
    const score = Number(row.lead_score || 0);
    const scoreClass = score >= 70 ? 'score-high' : score >= 45 ? 'score-medium' : 'score-low';
    return `<tr data-id="${esc(row.facility_id)}" data-website="${esc(row.website || '')}"><td>${esc(row.facility_name)}</td><td>${leadLocationTime(row.city, row.state)}</td><td><span class="leadPhoneValue">${esc(row.phone || '—')}</span><span class="leadPhoneActions">${row.phone ? '<button class="mailAction callLead" title="Call this lead" aria-label="Call this lead">☎</button>' : ''}${row.contact_email ? '<button class="mailAction emailLead" title="Compose email" aria-label="Email this lead">✉</button>' : ''}</span></td><td>${esc(row.hospital_type || '—')}${row.taxonomy_code ? `<small class="leadZip">Taxonomy: ${esc(row.taxonomy_code)}</small>` : ''}</td><td>${esc(npi)}</td><td><span class="score-pill ${scoreClass}" title="${esc(scoreTooltip(row))}">${score}/100</span></td><td><select class="leadStatus" aria-label="Lead status">${LEAD_STATUSES.map(s => `<option value="${esc(s)}" ${s === row.lead_status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></td><td><input class="followUpDate" type="date" value="${esc(row.follow_up_date || '')}" aria-label="Follow-up date"></td><td><input class="contactEmail" type="email" maxlength="254" value="${esc(row.contact_email || '')}" placeholder="Email address" aria-label="Contact email"></td><td><textarea class="leadNotes" maxlength="5000" aria-label="Lead notes">${esc(row.lead_notes || '')}</textarea></td><td>${esc(imported)}</td><td><button class="secondary saveLead">Save</button><button class="mailAction toggleSaved ${row.is_saved ? 'is-saved' : ''}" title="${row.is_saved ? 'Remove from Saved Leads' : 'Save lead'}" aria-label="${row.is_saved ? 'Remove from Saved Leads' : 'Save lead'}">${row.is_saved ? '★' : '☆'}</button><button class="secondary findWebsite" title="Automatically find and save the official website">Find website</button><button class="secondary findEmails" title="Find publicly listed business emails">Find emails</button><button class="secondary activityHistory">History</button></td></tr>`;
  }).join('') : '<tr><td colspan="12" class="empty">No saved NPPES records match these filters. Run a registry search above.</td></tr>';
  const first = total ? currentNppesPage * NPPES_PAGE_SIZE + 1 : 0;
  const last = Math.min(total, (currentNppesPage + 1) * NPPES_PAGE_SIZE);
  $('nppesShown').textContent = total ? `${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()} NPPES records` : '0 NPPES records';
  $('nppesPageInfo').textContent = `Page ${currentNppesPage + 1} of ${totalPages.toLocaleString()}`;
  $('nppesPrevPage').disabled = currentNppesPage === 0;
  $('nppesNextPage').disabled = currentNppesPage >= totalPages - 1;
  $('nppesRegistryStatus').textContent = total
    ? `${total.toLocaleString()} saved official NPPES record(s) match the selected category and filters. Export includes all matching records, not just this page.`
    : 'No saved NPPES records match these filters yet.';
}
function renderMapsResults(places, targetId = 'mapsResults') {
  const target = $(targetId);
  if (!places.length) { target.innerHTML = '<div class="empty">No places to display. Search Google Maps or save a place first.</div>'; return; }
  target.innerHTML = places.map(place => `<article class="placeCard" data-place-id="${esc(place.id)}">
    ${targetId === 'mapsResults' ? `<label class="placeSelect"><input type="checkbox" class="selectPlace" aria-label="Select ${esc(place.name || 'place')}"></label>` : ''}<div class="placeInfo"><h3>${esc(place.name || 'Healthcare provider')}</h3><p>${esc(place.address)}</p><p>${esc(place.phone || 'Phone not listed')} ${place.type ? `· ${esc(place.type)}` : ''}</p>${place.website ? `<p><a href="#" class="externalLink" data-url="${esc(place.website)}">Official website</a></p>` : ''}</div>
    <div class="placeActions">${place.phone ? `<button class="mailAction callPlace" data-phone="${esc(place.phone)}" title="Call this business" aria-label="Call this business">☎ Call</button>` : '<span class="muted">No phone listed</span>'}${place.website ? '<button class="mailAction findPlaceEmail" title="Find publicly listed business email">✉ Find email</button>' : ''}<button class="mailAction savePlace ${place.isSaved ? 'is-saved' : ''}" title="${place.isSaved ? 'Remove from Saved Places' : 'Save this place'}">${place.isSaved ? '★ Saved' : '☆ Save'}</button>${place.mapsUrl ? `<button class="secondary mapOpen" data-url="${esc(place.mapsUrl)}">Open in Google Maps</button>` : ''}</div>
  </article>`).join('');
}
async function loadSavedPlaces() {
  $('mapsStatus').textContent = 'Loading Saved Places from Google…';
  $('mapsResults').classList.add('hidden'); $('savedPlacesResults').classList.remove('hidden'); $('mapsBulkActions').classList.add('hidden');
  try {
    const places = await window.pioneer.listSavedPlaces();
    renderMapsResults(places, 'savedPlacesResults');
    $('mapsStatus').textContent = `${places.length} Saved Place(s). Place details are retrieved live; only Place IDs are stored locally.`;
    $('showSavedPlacesBtn').textContent = '← Back to search results';
  } catch (error) { $('mapsStatus').textContent = 'Could not load Saved Places: ' + error.message; }
}
const MAPS_RESULTS_PER_PAGE = 200;
let mapsEmailBulkRunning = false;
async function findPlaceEmailForCard(card) {
  const button=card?.querySelector('.findPlaceEmail'); if(!card||!button) return {emails:[],skipped:true};
  const website=card.querySelector('.externalLink')?.dataset.url; if(!website) return {emails:[],skipped:true};
  button.disabled=true; button.textContent='Finding…';
  try { const place={name:card.querySelector('h3')?.textContent||'',address:card.querySelector('.placeInfo p')?.textContent||'',phone:card.querySelector('.callPlace')?.dataset.phone||'',website,mapsUrl:card.querySelector('.mapOpen')?.dataset.url||'',placeId:card.dataset.placeId||''}; const result=await window.pioneer.discoverPlaceEmails(place); button.textContent=result.emails.length?'✓ Email found':'No email'; return result; }
  catch(error){button.textContent='Retry email';throw error;} finally{button.disabled=false;}
}
async function bulkFindPlaceEmails(cards) {
  if(mapsEmailBulkRunning)return; mapsEmailBulkRunning=true; const button=$('mapsBulkFindEmailsBtn'); if(button)button.disabled=true;
  let found=0, checked=0, errors=0; const list=[...cards].filter(card=>card.querySelector('.findPlaceEmail'));
  $('mapsStatus').textContent=`Bulk email finder started for ${list.length} business(es)…`;
  let cursor=0; const workers=Array.from({length:3},async()=>{while(cursor<list.length){const card=list[cursor++];try{const result=await findPlaceEmailForCard(card);checked++;if(result.emails?.length)found+=result.emails.length;}catch{errors++;checked++;} $('mapsStatus').textContent=`Bulk email finder: ${checked}/${list.length} checked · ${found} public email(s) found · ${errors} error(s).`;}});
  await Promise.all(workers); mapsEmailBulkRunning=false; if(button)button.disabled=false; $('mapsStatus').textContent=`Bulk email search complete: ${checked} businesses checked, ${found} public email(s) added to Email Leads${errors?`, ${errors} error(s)`:''}.`;
  if(found&&currentView==='emailLeads')refreshEmailLeads().catch(()=>{});
}
const MAPS_API_PAGE_SIZE = 20;
async function searchMaps(useNextPage = false) {
  const category = $('mapsCategory').value;
  const keywords = $('mapsQuery').value.trim();
  const location = $('mapsLocation').value.trim();
  const query = [category === 'all' ? 'healthcare providers' : category, keywords, location ? 'in ' + location : ''].filter(Boolean).join(' ').trim();
  if (query.length < 3 || (location && location.length < 2)) { $('mapsStatus').textContent = 'Enter a city/state and/or a healthcare search phrase.'; return; }
  if (busy) return;
  busy = true; $('mapsSearchBtn').disabled = true; $('mapsStatus').textContent = useNextPage ? 'Loading the next 200-result page from Google Places…' : 'Collecting up to 200 healthcare results from Google Places…';
  try {
    if (!useNextPage || query !== lastMapsQuery) nextPageToken = null;
    lastMapsQuery = query;
    const places = [];
    let apiPagesFetched = 0;
    let token = useNextPage ? nextPageToken : null;
    let firstPage = true;
    while (places.length < MAPS_RESULTS_PER_PAGE && (firstPage || token) && apiPagesFetched < MAPS_RESULTS_PER_PAGE / MAPS_API_PAGE_SIZE) {
      const result = await window.pioneer.searchPlaces({ query, nextPageToken: token });
      const pagePlaces = result.places || [];
      places.push(...pagePlaces);
      token = result.nextPageToken || null;
      apiPagesFetched++;
      firstPage = false;
      if (!pagePlaces.length) break;
    }
    nextPageToken = token;
    $('savedPlacesResults').classList.add('hidden'); $('mapsResults').classList.remove('hidden'); $('mapsBulkActions').classList.remove('hidden'); $('mapsSelectAll').checked = false; $('saveSelectedPlacesBtn').disabled = true; $('showSavedPlacesBtn').textContent = '★ Saved Places';
    renderMapsResults(places);
    const shown = places.length;
    $('mapsStatus').textContent = shown
      ? shown + ' healthcare place result(s) on this page' + (shown < MAPS_RESULTS_PER_PAGE && !nextPageToken ? ' (Google Places returned no further pages for this search)' : '') + '. Select places to save them, or call a business to automatically add it to Saved Places.'
      : 'No healthcare places were returned for this result page. Try another city or search phrase.';
    $('nextMapsPage').classList.toggle('hidden', !nextPageToken);
    if($('mapsAutoEmailFinder').checked) bulkFindPlaceEmails($('mapsResults').querySelectorAll('.placeCard'));
    $('nextMapsPage').textContent = 'Next 200 results';
  } catch (error) {
    $('mapsStatus').textContent = error.message;
    if (!useNextPage) $('mapsResults').innerHTML = '<div class="empty">Search could not be completed.</div>';
  } finally { busy = false; $('mapsSearchBtn').disabled = false; }
}
$('nppesRows').addEventListener('contextmenu', event => {
  const callButton = event.target.closest('.callLead');
  if (!callButton) return;
  event.preventDefault();
  const row = callButton.closest('tr');
  const number = String(row?.querySelector('td:nth-child(4)')?.textContent || '').replace(/[^+0-9]/g, '');
  if (number) window.pioneer.chooseAndCall(number, true).catch(error => { $('nppesRegistryStatus').textContent = 'Could not change calling app: ' + error.message; });
});
$('nppesRows').addEventListener('click', async event => {
  const row = event.target.closest('tr');
  if (!row) return;
  const savedButton = event.target.closest('.toggleSaved');
  if (savedButton) {
    savedButton.disabled = true;
    try {
      const saved = !savedButton.classList.contains('is-saved');
      await window.pioneer.setLeadSaved({ facilityId: row.dataset.id, saved });
      $('nppesRegistryStatus').textContent = saved ? 'Lead added to Saved Leads.' : 'Lead removed from Saved Leads.';
      await refreshNppes();
    } catch (error) { $('nppesRegistryStatus').textContent = 'Could not update saved lead: ' + error.message; savedButton.disabled = false; }
    return;
  }
  const emailButton = event.target.closest('.emailLead');
  if (emailButton) {
    const recipient = row.querySelector('.contactEmail').value.trim();
    if (!recipient) { $('nppesRegistryStatus').textContent = 'Add and save a contact email first.'; return; }
    showView('mailbox');
    window.pioneer.mailboxStatus().then(status => {
      if (status.configured) { openCompose(recipient, '', '', row.dataset.id); logLeadActivity(row.dataset.id,'Email','Email compose opened',`Draft started for ${recipient}.`,'Draft opened').catch(() => {}); }
      else $('mailboxStatus').textContent = 'Connect your email account in this Mailbox view before sending to leads.';
    }).catch(error => { $('mailboxStatus').textContent = error.message; });
    return;
  }
  const callButton = event.target.closest('.callLead');
  if (callButton) {
    const number = String(row.querySelector('td:nth-child(4)')?.textContent || '').replace(/[^+0-9]/g, '');
    if (!number) return;
    callButton.disabled = true;
    try {
      const launched = await window.pioneer.chooseAndCall(number);
      if (launched?.cancelled) { callButton.disabled = false; $('nppesRegistryStatus').textContent = 'Calling cancelled. Lead remains in NPPES Registry.'; return; }
      await window.pioneer.setLeadCalled({ facilityId: row.dataset.id, called: true });
      $('nppesRegistryStatus').textContent = 'Call opened. Lead moved to Dialed Leads.';
      await refreshNppes();
    } catch (error) { $('nppesRegistryStatus').textContent = 'Could not open calling app: ' + error.message; callButton.disabled = false; }
    return;
  }
  const saveButton = event.target.closest('.saveLead');
  if (!saveButton) return;
  saveButton.disabled = true;
  try {
    await window.pioneer.updateLead({
      facilityId: row.dataset.id,
      status: row.querySelector('.leadStatus').value,
      notes: row.querySelector('.leadNotes').value,
      followUpDate: row.querySelector('.followUpDate').value,
      contactEmail: row.querySelector('.contactEmail').value,
      website: row.dataset.website || ''
    });
    $('nppesRegistryStatus').textContent = 'NPPES lead status, notes, contact email and follow-up saved.';
    await refreshNppes();
  } catch (error) { $('nppesRegistryStatus').textContent = 'Could not save NPPES lead: ' + error.message; saveButton.disabled = false; }
});
async function refreshEmailLeads() {
  const search = $('emailLeadSearch').value.trim();
  $('emailLeadsStatus').textContent = 'Loading saved email leads…';
  const rows = await window.pioneer.emailLeadsList({search});
  $('emailLeadsRows').innerHTML = rows.length ? rows.map(lead => `<tr data-id="${lead.id}" data-facility-id="${esc(lead.facility_id)}" data-email="${esc(lead.email)}" data-phone="${esc(lead.phone)}"><td><b>${esc(lead.lead_name || lead.organization || 'Business contact')}</b>${lead.organization && lead.organization !== lead.lead_name ? `<small class="emailLeadOrg">${esc(lead.organization)}</small>` : ''}</td><td><a href="#" class="emailLeadCompose" data-email="${esc(lead.email)}">${esc(lead.email)}</a></td><td><span class="leadPhoneValue">${esc(lead.phone || '—')}</span><span class="leadPhoneActions">${lead.phone ? '<button class="mailAction callEmailLead" title="Call lead" aria-label="Call lead">☎</button>' : ''}<button class="mailAction emailLeadCompose" data-email="${esc(lead.email)}" title="Compose email" aria-label="Email lead">✉</button></span></td><td>${esc(lead.address || [lead.city,lead.state].filter(Boolean).join(', ') || '—')}${lead.website ? `<small><a href="#" class="externalLink" data-url="${esc(lead.website)}">Website</a></small>` : ''}${lead.maps_url ? `<small><a href="#" class="externalLink" data-url="${esc(lead.maps_url)}">Google Maps</a></small>` : ''}</td><td>${esc(lead.source)}</td><td>${esc(lead.added_at || '')}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No email leads found. Use Find emails on a healthcare lead or add one manually.</td></tr>';
  $('emailLeadsStatus').textContent = `${rows.length.toLocaleString()} email lead(s). New public business emails are added automatically when discovered.`;
}
const CRM_STATUSES = ['New','Qualified','Contacted','Meeting Booked','Proposal Sent','Won','Lost'];
let activeActivityLead = null;
async function refreshCrmPipeline() {
  const rows = await window.pioneer.crmPipeline();
  const counts = Object.fromEntries(CRM_STATUSES.map(status => [status, rows.filter(row => row.lead_status === status).length]));
  $('crmPipelineSummary').innerHTML = `<div><b>${rows.length.toLocaleString()}</b><span>Leads in pipeline</span></div>${CRM_STATUSES.map(status => `<div><b>${counts[status]}</b><span>${esc(status)}</span></div>`).join('')}`;
  $('crmPipelineBoard').innerHTML = CRM_STATUSES.map(status => {
    const leads = rows.filter(row => row.lead_status === status);
    return `<section class="crmColumn"><header><b>${esc(status)}</b><span>${leads.length}</span></header><div class="crmColumnBody">${leads.length ? leads.map(lead => `<article class="crmLeadCard" data-id="${esc(lead.facility_id)}"><b>${esc(lead.facility_name)}</b><small>${leadLocationTime(lead.city, lead.state)}</small><div class="crmCardMeta"><span>${Number(lead.lead_score || 0)}/100 score</span>${lead.follow_up_date ? `<span>Due ${esc(lead.follow_up_date)}</span>` : ''}</div><div class="crmCardActions"><button class="secondary crmHistoryBtn">Activity history</button><select class="crmMoveStatus" aria-label="Change lead status">${CRM_STATUSES.map(option => `<option ${option === status ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select></div></article>`).join('') : '<div class="empty">No leads</div>'}</div></section>`;
  }).join('');
}
async function openLeadActivity(facilityId, leadName) {
  activeActivityLead = facilityId; $('activityLeadName').textContent = leadName || facilityId;
  $('activityModal').classList.remove('hidden'); $('activityStatus').textContent = 'Loading activity history…';
  await refreshLeadActivities();
}
async function refreshLeadActivities() {
  const activities = await window.pioneer.crmActivities({ facilityId: activeActivityLead });
  $('activityTimeline').innerHTML = activities.length ? activities.map(item => `<article class="activityItem"><div class="activityDot"></div><div><b>${esc(item.activity_type)}${item.subject ? ' · ' + esc(item.subject) : ''}</b><small>${esc(new Date(item.created_at.replace(' ','T')+'Z').toLocaleString())}</small>${item.details ? `<p>${esc(item.details)}</p>` : ''}${item.outcome ? `<span class="activityOutcome">Outcome: ${esc(item.outcome)}</span>` : ''}</div></article>`).join('') : '<div class="empty">No activity logged yet. Add the first call, email, meeting or note below.</div>';
  $('activityStatus').textContent = `${activities.length} activity record(s).`;
}
async function logLeadActivity(facilityId, type, subject, details, outcome = '') {
  return window.pioneer.crmAddActivity({ facilityId, type, subject, details, outcome });
}
document.addEventListener('click', async event => {
  const history = event.target.closest('.activityHistory, .crmHistoryBtn');
  if (history) { const row = history.closest('tr'); const card = history.closest('.crmLeadCard'); const id = row?.dataset.id || card?.dataset.id; const name = row?.querySelector('td')?.textContent || card?.querySelector('b')?.textContent; if (id) openLeadActivity(id,name).catch(error => { $('activityStatus').textContent = error.message; }); }
});
$('closeActivityBtn').addEventListener('click', () => $('activityModal').classList.add('hidden'));
$('activityModal').addEventListener('click', event => { if (event.target === $('activityModal')) $('activityModal').classList.add('hidden'); });
$('saveActivityBtn').addEventListener('click', async () => {
  if (!activeActivityLead) return;
  const button = $('saveActivityBtn'); button.disabled = true;
  try { await logLeadActivity(activeActivityLead,$('activityType').value,$('activitySubject').value,$('activityDetails').value,$('activityOutcome').value); $('activitySubject').value=''; $('activityDetails').value=''; $('activityOutcome').value=''; await refreshLeadActivities(); if (currentView === 'crm') await refreshCrmPipeline(); }
  catch (error) { $('activityStatus').textContent = 'Could not save activity: ' + error.message; } finally { button.disabled = false; }
});
$('refreshCrmBtn').addEventListener('click', () => refreshCrmPipeline().catch(error => { $('crmPipelineBoard').textContent = error.message; }));
$('refreshEmailLeadsBtn').addEventListener('click', () => refreshEmailLeads().catch(error => { $('emailLeadsStatus').textContent = error.message; }));
$('searchEmailLeadsBtn').addEventListener('click', () => refreshEmailLeads().catch(error => { $('emailLeadsStatus').textContent = error.message; }));
$('emailLeadSearch').addEventListener('keydown', event => { if (event.key === 'Enter') refreshEmailLeads().catch(error => { $('emailLeadsStatus').textContent = error.message; }); });
$('addEmailLeadBtn').addEventListener('click', () => $('emailLeadForm').classList.toggle('hidden'));
$('cancelEmailLeadBtn').addEventListener('click', () => $('emailLeadForm').classList.add('hidden'));
$('saveEmailLeadBtn').addEventListener('click', async () => {
  const button = $('saveEmailLeadBtn'); button.disabled = true;
  try {
    await window.pioneer.emailLeadsAdd({name:$('emailLeadName').value,organization:$('emailLeadOrganization').value,email:$('emailLeadAddress').value,phone:$('emailLeadPhone').value,notes:$('emailLeadNotes').value});
    for (const id of ['emailLeadName','emailLeadOrganization','emailLeadAddress','emailLeadPhone','emailLeadNotes']) $(id).value = '';
    $('emailLeadForm').classList.add('hidden'); $('emailLeadsStatus').textContent = 'Email lead saved.'; await refreshEmailLeads();
  } catch (error) { $('emailLeadsStatus').textContent = 'Could not save email lead: ' + error.message; }
  finally { button.disabled = false; }
});
$('emailLeadsRows').addEventListener('click', async event => {
  const row = event.target.closest('tr'); if (!row) return;
  const emailButton = event.target.closest('.emailLeadCompose');
  if (emailButton) {
    event.preventDefault(); const email = emailButton.dataset.email || row.dataset.email;
    const status = await window.pioneer.mailboxStatus(); showView('mailbox');
    if (status.configured) openCompose(email, '', '', row.dataset.facilityId || '');
    else $('mailboxStatus').textContent = 'Connect your mailbox before composing email to this lead.';
    return;
  }
  const callButton = event.target.closest('.callEmailLead');
  if (callButton) { if (row.dataset.phone) window.pioneer.chooseAndCall(row.dataset.phone).catch(error => { $('emailLeadsStatus').textContent = error.message; }); return; }
});

$('crmPipelineBoard').addEventListener('change', async event => {
  const select = event.target.closest('.crmMoveStatus'); if (!select) return;
  const card = select.closest('.crmLeadCard'); const id = card.dataset.id; const nextStatus = select.value; select.disabled = true;
  try { const lead = (await window.pioneer.list({search:id,limit:1,offset:0}))[0]; if (!lead) throw new Error('Lead record not found.'); await window.pioneer.updateLead({ facilityId:id,status:nextStatus,notes:lead.lead_notes || '',followUpDate:lead.follow_up_date || '',contactEmail:lead.contact_email || '',website:lead.website || '' }); await refreshCrmPipeline(); }
  catch (error) { $('crmPipelineBoard').insertAdjacentHTML('afterbegin', `<div class="status">Could not move lead: ${esc(error.message)}</div>`); select.disabled = false; }
});
for (const button of document.querySelectorAll('.nav')) button.addEventListener('click', () => showView(button.dataset.view));
$('filterBtn').addEventListener('click', () => refresh(true).catch(e => setStatus(e.message)));
$('clearFiltersBtn').addEventListener('click', () => {
  for (const id of ['search','type','leadStatusFilter','sourceFilter','importMonth','freshnessFilter','followUpFilter']) $(id).value = '';
  $('dateField').value = 'enumeration_date';
  $('state').value = '';
  refresh(true).catch(error => setStatus(error.message));
});
$('clearNppesFiltersBtn').addEventListener('click', () => {
  $('nppesCategory').value = 'clinic';
  $('nppesState').value = '';
  $('nppesCity').value = '';
  $('nppesSpecialty').value = '';
  $('nppesSpecialty').classList.add('hidden');
  $('nppesDateFrom').value = '';
  $('nppesDateTo').value = '';
  $('nppesDateField').value = 'enumeration_date';
  refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; });
});
$('prevPage').addEventListener('click', () => { if (currentPage > 0) { currentPage--; refresh().catch(e => setStatus(e.message)); } });
$('nextPage').addEventListener('click', () => { currentPage++; refresh().catch(e => setStatus(e.message)); });
function showUpdateModal() { $('updateModal').classList.remove('hidden'); }
function hideUpdateModal() { $('updateModal').classList.add('hidden'); }
function installDownloadedUpdate(button) {
  button.disabled = true;
  $('updateModalInstallBtn').disabled = true;
  $('updateStatus').textContent = 'Restarting to install the downloaded update…';
  $('updateModalMessage').textContent = 'The application is restarting to finish the update.';
  window.pioneer.installUpdate().catch(error => {
    $('updateStatus').textContent = error.message;
    $('updateModalMessage').textContent = 'The update could not be installed: ' + error.message;
    button.disabled = false;
    $('updateModalInstallBtn').disabled = false;
  });
}
$('updateLaterBtn').addEventListener('click', hideUpdateModal);
$('checkUpdatesBtn').addEventListener('click', async () => {
  const button = $('checkUpdatesBtn');
  button.disabled = true;
  $('updateStatus').textContent = 'Checking for application updates…';
  try {
    const result = await window.pioneer.checkForUpdates();
    if (!result.supported) $('updateStatus').textContent = result.message;
    else $('updateStatus').textContent = result.updateInfo?.version
      ? 'Update check started. Latest version: ' + result.updateInfo.version
      : 'Update check started. Waiting for the update service…';
  } catch (error) { $('updateStatus').textContent = error.message; }
  finally { button.disabled = false; }
});
window.pioneer.onUpdateStatus(update => {
  if (!update) return;
  if (update.status === 'checking') $('updateStatus').textContent = 'Checking for updates…';
  else if (update.status === 'available') {
    $('updateStatus').textContent = 'Version ' + update.version + ' found. Downloading automatically…';
    $('updateModalTitle').textContent = 'A new update is available';
    $('updateModalMessage').textContent = 'Version ' + update.version + ' has been found. It is downloading automatically while you continue working.';
    $('updateVersion').textContent = 'New version ' + update.version;
    $('updateProgressWrap').classList.remove('hidden');
    $('updateProgressBar').style.width = '0%';
    $('updateProgressText').textContent = 'Preparing download…';
    $('updateModalInstallBtn').classList.add('hidden');
    $('updateLaterBtn').textContent = 'Continue working';
    $('updateLaterBtn').classList.remove('hidden');
    showUpdateModal();
  } else if (update.status === 'not-available') $('updateStatus').textContent = 'You are using the latest available version (' + update.version + ').';
  else if (update.status === 'downloading') {
    $('updateStatus').textContent = 'Downloading update… ' + update.percent + '%';
    $('updateProgressBar').style.width = Math.max(0, Math.min(100, Number(update.percent) || 0)) + '%';
    $('updateProgressText').textContent = 'Downloading update… ' + Math.max(0, Math.min(100, Number(update.percent) || 0)) + '%';
  } else if (update.status === 'downloaded') {
    $('updateStatus').textContent = 'Version ' + update.version + ' downloaded. Restarting automatically to install…';
    $('installUpdateBtn').classList.add('hidden');
    $('checkUpdatesBtn').classList.add('hidden');
    $('updateModalTitle').textContent = 'Installing update automatically';
    $('updateModalMessage').textContent = 'Version ' + update.version + ' is ready. The app will restart automatically in a few seconds. You do not need to click anything.';
    $('updateVersion').textContent = 'Ready · Version ' + update.version;
    $('updateProgressBar').style.width = '100%';
    $('updateProgressText').textContent = 'Download complete · Automatic installation starting';
    $('updateProgressWrap').classList.remove('hidden');
    $('updateLaterBtn').classList.add('hidden');
    $('updateModalInstallBtn').classList.add('hidden');
    showUpdateModal();
  } else if (update.status === 'error') {
    $('updateStatus').textContent = 'Update service: ' + update.message;
    $('updateModalTitle').textContent = 'Update could not be downloaded';
    $('updateModalMessage').textContent = update.message || 'An unexpected update error occurred.';
    $('updateProgressWrap').classList.add('hidden');
    $('updateModalInstallBtn').classList.add('hidden');
    $('updateLaterBtn').textContent = 'Close';
    showUpdateModal();
  }
});
$('backupBtn').addEventListener('click', async () => {
  if (busy) return;
  busy = true; $('backupBtn').disabled = true;
  try { const result = await window.pioneer.backupDatabase(); if (!result.cancelled) setStatus(`Database backup saved: ${result.filePath}`); }
  catch (error) { setStatus(`Backup failed: ${error.message}`); }
  finally { busy = false; $('backupBtn').disabled = false; }
});
$('restoreBtn').addEventListener('click', async () => {
  if (busy) return;
  const confirmed = window.confirm('Restore a database backup? The current database will first be backed up automatically. The selected backup will replace the current healthcare lead records and CRM notes.');
  if (!confirmed) return;
  const button = $('restoreBtn'); busy = true; button.disabled = true; setStatus('Validating and restoring the selected database…');
  try {
    const result = await window.pioneer.restoreDatabase();
    if (!result.cancelled) {
      setStatus(`Database restored: ${result.hospitalCount.toLocaleString()} healthcare lead records. Automatic safety backup: ${result.backupPath}`);
      await refresh(true);
    }
  } catch (error) { setStatus(`Restore failed: ${error.message}`); }
  finally { busy = false; button.disabled = false; }
});
$('search').addEventListener('keydown', e => { if (e.key === 'Enter') refresh(true).catch(err => setStatus(err.message)); });
$('nppesBtn').addEventListener('click', async () => {
  if (busy || autoSyncRunning) return; busy = true; $('nppesBtn').disabled = true;
  setSyncIndicator('running', 'NPPES sync in progress');
  try { const result = await window.pioneer.importNppes(); await refresh(true); setSyncIndicator(result.errors?.length ? 'error' : 'done', result.errors?.length ? 'NPPES sync completed with state errors' : 'NPPES sync complete'); }
  catch (error) { setSyncIndicator('error', 'NPPES sync failed: ' + error.message); }
  finally { busy = false; $('nppesBtn').disabled = false; }
});
$('importBtn').addEventListener('click', async () => {
  if (busy || autoSyncRunning) return; busy = true; $('importBtn').disabled = true;
  setSyncIndicator('running', 'CMS sync in progress');
  try { await window.pioneer.importCms(); await refresh(true); setSyncIndicator('done', 'CMS sync complete'); }
  catch (error) { setSyncIndicator('error', 'CMS sync failed: ' + error.message); }
  finally { busy = false; $('importBtn').disabled = false; }
});
$('exportBtn').addEventListener('click', async () => {
  const button = $('exportBtn');
  button.disabled = true;
  try {
    const result = await window.pioneer.exportCsv(filters());
    if (!result.cancelled) setStatus(`Exported ${result.count.toLocaleString()} filtered records to CSV: ${result.filePath}`);
    else if (result.message) setStatus(result.message);
  } catch (error) { setStatus(`CSV export failed: ${error.message}`); }
  finally { button.disabled = false; }
});
$('exportExcelBtn').addEventListener('click', async () => {
  try {
    $('exportExcelBtn').disabled = true;
    const result = await window.pioneer.exportExcel(filters());
    if (!result.cancelled) setStatus(`Exported ${result.count.toLocaleString()} filtered records to Excel: ${result.filePath}`);
    else if (result.message) setStatus(result.message);
  } catch (error) { setStatus(`Excel export failed: ${error.message}`); }
  finally { $('exportExcelBtn').disabled = false; }
});
$('nppesCategory').addEventListener('change', () => {
  const doctorsSelected = $('nppesCategory').value === 'doctor';
  $('nppesSpecialty').classList.toggle('hidden', !doctorsSelected);
  $('searchCmsCliniciansBtn').classList.toggle('hidden', !doctorsSelected);
  refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; });
});
$('nppesState').addEventListener('change', () => refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; }));
$('nppesDateFrom').addEventListener('change', () => refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; }));
$('nppesDateTo').addEventListener('change', () => refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; }));
$('nppesDateField').addEventListener('change', () => refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; }));
$('importMonth').addEventListener('change', () => refresh(true).catch(error => setStatus(error.message)));
$('dateField').addEventListener('change', () => refresh(true).catch(error => setStatus(error.message)));
$('nppesCity').addEventListener('keydown', event => { if (event.key === 'Enter') refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; }); });
$('nppesSpecialty').addEventListener('change', () => refreshNppes(true).catch(error => { $('nppesRegistryStatus').textContent = error.message; }));
$('nppesPrevPage').addEventListener('click', () => { if (currentNppesPage > 0) { currentNppesPage--; refreshNppes().catch(error => { $('nppesRegistryStatus').textContent = error.message; }); } });
$('nppesNextPage').addEventListener('click', () => { currentNppesPage++; refreshNppes().catch(error => { $('nppesRegistryStatus').textContent = error.message; }); });
$('exportNppesExcelBtn').addEventListener('click', async () => {
  const button = $('exportNppesExcelBtn'); button.disabled = true;
  try {
    const result = await window.pioneer.exportNppesExcel(nppesFilters());
    if (!result.cancelled) $('nppesRegistryStatus').textContent = `Exported ${result.count.toLocaleString()} official NPPES records to Excel: ${result.filePath}`;
    else if (result.message) $('nppesRegistryStatus').textContent = result.message;
  } catch (error) { $('nppesRegistryStatus').textContent = 'NPPES Excel export failed: ' + error.message; }
  finally { button.disabled = false; }
});
$('searchNppesBtn').addEventListener('click', async () => {
  if (busy) return;
  const category = $('nppesCategory').value, state = $('nppesState').value, city = $('nppesCity').value.trim(), specialty = $('nppesSpecialty').value;
  if (!state) { $('nppesSearchStatus').textContent = 'Choose a US state or All States.'; return; }
  busy = true; $('searchNppesBtn').disabled = true; $('nppesSearchStatus').textContent = 'Searching official NPPES records…';
  try {
    const result = await window.pioneer.searchNppes({ category, state, city, specialty });
    $('nppesSearchStatus').textContent = result.newRecords.toLocaleString() + ' new NPI(s) added; ' + result.refreshedRecords.toLocaleString() + ' previously saved NPI(s) refreshed; ' + result.duplicatesInResponse.toLocaleString() + ' duplicate row(s) within this API response skipped. ' + result.fetched.toLocaleString() + ' registry records checked across ' + (result.state === 'ALL' ? 'all states' : result.state) + '.';
    await refreshNppes(true);
  } catch (error) { $('nppesSearchStatus').textContent = error.message; }
  finally { busy = false; $('searchNppesBtn').disabled = false; }
});

$('searchCmsCliniciansBtn').addEventListener('click', async () => {
  if (busy) return;
  const state = $('nppesState').value, city = $('nppesCity').value.trim(), specialty = $('nppesSpecialty').value.trim();
  if (!state) { $('nppesSearchStatus').textContent = 'Choose a US state first.'; return; }
  if (specialty.length < 2) { $('nppesSearchStatus').textContent = 'Enter a specific CMS primary specialty, such as Family Medicine.'; return; }
  busy = true; $('searchCmsCliniciansBtn').disabled = true; $('nppesSearchStatus').textContent = 'Searching the official CMS Doctors & Clinicians dataset…';
  try {
    const result = await window.pioneer.searchCmsClinicians({ state, city, specialty });
    $('nppesSearchStatus').textContent = result.newRecords.toLocaleString() + ' new physician NPI(s) added; ' + result.refreshedRecords.toLocaleString() + ' existing NPI(s) refreshed. ' + result.fetched.toLocaleString() + ' CMS rows checked across ' + result.pages + ' page(s) for ' + (result.state === 'ALL' ? 'all states' : result.state) + '.' + (result.capped ? ' Search reached the 20,000-row safety cap; narrow by state or city.' : '');
    await refreshNppes(true);
  } catch (error) { $('nppesSearchStatus').textContent = 'CMS Doctors & Clinicians search failed: ' + error.message; }
  finally { busy = false; $('searchCmsCliniciansBtn').disabled = false; }
});
function renderNpiLookup(record, resultsId = 'npiLookupResults', statusId = 'npiLookupStatus') {
  const results = $(resultsId);
  const status = $(statusId);
  const addresses = (record.addresses || []).map(address => {
    const location = [address.address1, address.address2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(', ');
    return `<article class="npiDetailItem"><b>${esc(address.purpose || 'Address')} · ${esc(address.type || 'Address')}</b><p>${esc(location || 'Address not reported')}</p><p>Phone: ${esc(address.phone || '—')} · Fax: ${esc(address.fax || '—')}</p></article>`;
  }).join('') || '<p class="muted">No addresses reported.</p>';
  const taxonomies = (record.taxonomies || []).map(item => `<article class="npiDetailItem"><b>${esc(item.specialty || item.description || 'Specialty not reported')} ${item.primary ? '<span class="sourceTag">PRIMARY</span>' : ''}</b><p>${esc(item.license ? 'License: ' + item.license : 'License not reported')} · ${esc(item.state ? 'State: ' + item.state : 'State not reported')}</p></article>`).join('') || '<p class="muted">No specialty information reported.</p>';
  const identifiers = (record.identifiers || []).map(item => `<article class="npiDetailItem"><b>${esc(item.type || 'Identifier')}</b><p>${esc(item.identifier)} · ${esc(item.issuer || 'Issuer not reported')} · ${esc(item.state || '')}</p></article>`).join('');
  const facts = [
    ['NPI', record.npi], ['Provider type', record.providerType], ['Enumeration type', record.enumerationType],
    ['Credential', record.credential], ['Registry status', record.status || 'Not reported'],
    ['Gender', record.gender || 'Not applicable / not reported'], ['Sole proprietor', record.soleProprietor || 'Not reported'],
    ['Enumeration date', record.enumerationDate || '—'], ['Last updated', record.lastUpdated || '—'],
    ['Certification date', record.certificationDate || '—']
  ];
  results.innerHTML = `
    <section class="settingsCard npiProfileHead"><div><span class="sourceTag">OFFICIAL NPPES REGISTRY</span><h2>${esc(record.name)}</h2><p>${esc(record.providerType)} · NPI ${esc(record.npi)}</p></div><button class="secondary" id="copyNpiBtn">Copy NPI</button></section>
    <section class="settingsCard"><h3>Provider details</h3><div class="npiFacts">${facts.map(([label,value]) => `<div><small>${esc(label)}</small><b>${esc(value || '—')}</b></div>`).join('')}</div></section>
    <section class="settingsCard"><h3>Practice addresses & contact numbers</h3><div class="npiDetailGrid">${addresses}</div></section>
    <section class="settingsCard"><h3>Provider specialties</h3><div class="npiDetailGrid">${taxonomies}</div></section>
    ${record.authorizedOfficial ? `<section class="settingsCard"><h3>Authorized official</h3><p>${esc(record.authorizedOfficial)} · ${esc(record.authorizedOfficialTitle || 'Title not reported')} · <span class="leadPhoneValue">${esc(record.authorizedOfficialPhone || 'Phone not reported')}</span>${record.authorizedOfficialPhone ? ' <button class="mailAction npiAuthorizedCall" type="button" title="Call authorized official" aria-label="Call authorized official">☎</button>' : ''}</p></section>` : ''}
    ${identifiers ? `<section class="settingsCard"><h3>Other identifiers</h3><div class="npiDetailGrid">${identifiers}</div></section>` : ''}
  `;
  results.classList.remove('hidden');
  results.querySelector('#copyNpiBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(record.npi); status.textContent = 'NPI copied to clipboard.'; }
    catch { status.textContent = 'Could not copy NPI. Select the number above manually.'; }
  });
  const authorizedCallButton = results.querySelector('.npiAuthorizedCall');
  if (authorizedCallButton) authorizedCallButton.addEventListener('click', async () => {
    const number = String(record.authorizedOfficialPhone || '').replace(/[^+0-9]/g, '');
    if (!number) return;
    authorizedCallButton.disabled = true;
    try {
      const launched = await window.pioneer.chooseAndCall(number);
      status.textContent = launched?.cancelled ? 'Calling cancelled.' : 'Calling app opened for the authorized official.';
    } catch (error) { status.textContent = 'Could not open calling app: ' + error.message; }
    finally { authorizedCallButton.disabled = false; }
  });
}
$('closeNpiInlineDialog').addEventListener('click', () => $('npiInlineDialog').close());
$('npiInlineDialog').addEventListener('click', event => {
  if (event.target === $('npiInlineDialog')) $('npiInlineDialog').close();
});
$('npiLookupBtn').addEventListener('click', async () => {
  const button = $('npiLookupBtn');
  const npi = $('npiLookupInput').value.trim();
  if (!/^\d{10}$/.test(npi.replace(/\D/g, ''))) {
    $('npiLookupStatus').textContent = 'Enter a valid 10-digit NPI number.';
    return;
  }
  button.disabled = true;
  $('npiLookupResults').classList.add('hidden');
  $('npiLookupStatus').textContent = 'Connecting to the official CMS NPPES Registry…';
  try {
    const record = await window.pioneer.lookupNpi({ npi });
    renderNpiLookup(record);
    $('npiLookupStatus').textContent = 'Official NPPES profile retrieved successfully.';
  } catch (error) {
    $('npiLookupStatus').textContent = error.message || 'NPI lookup failed. Please try again.';
  } finally { button.disabled = false; }
});
$('npiLookupInput').addEventListener('keydown', event => {
  if (event.key === 'Enter') $('npiLookupBtn').click();
});
$('npiLookupInput').addEventListener('input', () => {
  const digits = $('npiLookupInput').value.replace(/\D/g, '').slice(0, 10);
  if ($('npiLookupInput').value !== digits) $('npiLookupInput').value = digits;
});

$('mapsSearchBtn').addEventListener('click', () => searchMaps(false));
$('mapsFilterToggle').addEventListener('click', () => { const panel=$('mapsFilterPanel'); const opening=panel.classList.contains('hidden'); panel.classList.toggle('hidden',!opening); $('mapsFilterToggle').setAttribute('aria-expanded',String(opening)); });
$('mapsQuery').addEventListener('keydown', e => { if (e.key === 'Enter') searchMaps(false); });

$('rows').addEventListener('contextmenu', event => {
  const callButton = event.target.closest('.callLead');
  if (!callButton) return;
  event.preventDefault();
  const row = callButton.closest('tr');
  const number = String(row?.querySelector('td:nth-child(3)')?.textContent || '').replace(/[^+0-9]/g, '');
  if (number) window.pioneer.chooseAndCall(number, true).catch(error => setStatus('Could not change calling app: ' + error.message));
});
$('rows').addEventListener('click', async event => {
  const row = event.target.closest('tr');
  if (!row) return;
  const npiButton = event.target.closest('.inlineNpiLookup');
  if (npiButton) {
    const npi = String(npiButton.dataset.npi || '').replace(/\D/g, '');
    if (!/^\d{10}$/.test(npi)) return;
    const dialog = $('npiInlineDialog');
    const status = $('npiInlineStatus');
    const results = $('npiInlineResults');
    results.innerHTML = '';
    status.textContent = 'Connecting to the official CMS NPPES Registry…';
    dialog.showModal();
    npiButton.disabled = true;
    try {
      const record = await window.pioneer.lookupNpi({ npi });
      renderNpiLookup(record, 'npiInlineResults', 'npiInlineStatus');
      status.textContent = 'Official NPPES profile retrieved successfully.';
    } catch (error) {
      status.textContent = error.message || 'NPI lookup failed. Please try again.';
    } finally { npiButton.disabled = false; }
    return;
  }
  const websiteButton = event.target.closest('.findWebsite');
  if (websiteButton) {
    websiteButton.disabled = true;
    setStatus('Searching public business listings for the official website…');
    try {
      const result = await window.pioneer.discoverWebsite({ facilityId: row.dataset.id });
      setStatus(result.website ? `Website found (${result.confidence}% match): ${result.website}. ${result.message}` : (result.message || 'No reliable website match found.'));
      if (result.website) await refresh(); else websiteButton.disabled = false;
    } catch (error) { setStatus('Website discovery failed: ' + error.message); websiteButton.disabled = false; }
    return;
  }
  const findButton = event.target.closest('.findEmails');
  if (findButton) {
    findButton.disabled = true;
    setStatus('Checking the lead website and public contact pages for published business emails…');
    try {
      const websiteResult = row.querySelector('.externalLink') ? null : await window.pioneer.discoverWebsite({ facilityId: row.dataset.id });
      const result = await window.pioneer.discoverEmails({ facilityId: row.dataset.id });
      setStatus((websiteResult?.website ? `Website found: ${websiteResult.website}. ` : '') + (result.emails.length ? `Found ${result.emails.length} public email address(es): ${result.emails.join(', ')}. Source: ${result.sourceUrl}` : `No public email address found after checking ${result.pagesChecked} website page(s).`));
      await refresh();
    } catch (error) { setStatus('Email discovery failed: ' + error.message); findButton.disabled = false; }
    return;
  }
  const savedButton = event.target.closest('.toggleSaved');
  if (savedButton) {
    savedButton.disabled = true;
    try {
      const saved = !savedButton.classList.contains('is-saved');
      await window.pioneer.setLeadSaved({ facilityId: row.dataset.id, saved });
      setStatus(saved ? 'Lead added to Saved Leads.' : 'Lead removed from Saved Leads.');
      await refresh();
    } catch (error) { setStatus('Could not update saved lead: ' + error.message); savedButton.disabled = false; }
    return;
  }
  const emailButton = event.target.closest('.emailLead');
  if (emailButton) {
    const recipient = row.querySelector('.contactEmail').value;
    showView('mailbox');
    window.pioneer.mailboxStatus().then(status => {
      if (status.configured) { openCompose(recipient, '', ''); logLeadActivity(row.dataset.id,'Email','Email compose opened',`Draft started for ${recipient}.`,'Draft opened').catch(() => {}); }
      else $('mailboxStatus').textContent = 'Connect your email account in this Mailbox view before sending to leads.';
    }).catch(error => { $('mailboxStatus').textContent = error.message; });
    return;
  }
  const callButton = event.target.closest('.callLead');
  if (callButton) {
    const number = String(row.querySelector('td:nth-child(3)')?.textContent || '').replace(/[^+0-9]/g, '');
    if (!number) return;
    callButton.disabled = true;
    try {
      const launched = await window.pioneer.chooseAndCall(number);
      if (launched?.cancelled) { callButton.disabled = false; setStatus('Calling cancelled. Lead remains in Healthcare Leads.'); return; }
      await window.pioneer.setLeadCalled({ facilityId: row.dataset.id, called: true });
      setStatus('Call opened. Lead moved to Dialed Leads.');
      await refresh();
    } catch (error) { setStatus('Could not open calling app: ' + error.message); callButton.disabled = false; }
    return;
  }
  const button = event.target.closest('.saveLead');
  if (!button) return;
  button.disabled = true;
  try { await window.pioneer.updateLead({ facilityId: row.dataset.id, status: row.querySelector('.leadStatus').value, notes: row.querySelector('.leadNotes').value, followUpDate: row.querySelector('.followUpDate').value, contactEmail: row.querySelector('.contactEmail').value }); setStatus('Lead details, contact email and follow-up saved.'); }
  catch (error) { setStatus(`Could not save lead: ${error.message}`); }
  finally { button.disabled = false; }
});
async function autoSaveDialedPlace(card) {
  const placeId = card?.dataset.placeId;
  if (!placeId) return;
  await window.pioneer.setPlaceSaved({ placeId, saved: true });
  const saveButton = card.querySelector('.savePlace');
  if (saveButton) { saveButton.classList.add('is-saved'); saveButton.textContent = '★ Saved'; saveButton.title = 'Remove from Saved Places'; }
}
$('mapsResults').addEventListener('contextmenu', async event => {
  const callButton = event.target.closest('.callPlace'); if (!callButton) return;
  event.preventDefault(); const card = callButton.closest('.placeCard');
  try { const dialResult = await window.pioneer.chooseAndCall(callButton.dataset.phone, true); if (!dialResult?.cancelled) { await autoSaveDialedPlace(card); $('mapsStatus').textContent = 'Dialer opened; place automatically added to Saved Places.'; } else $('mapsStatus').textContent = 'Calling cancelled; place was not saved.'; }
  catch (error) { $('mapsStatus').textContent = error.message; }
});
$('savedPlacesResults').addEventListener('contextmenu', async event => {
  const callButton = event.target.closest('.callPlace'); if (!callButton) return;
  event.preventDefault();
  try { await window.pioneer.chooseAndCall(callButton.dataset.phone, true); $('mapsStatus').textContent = 'Dialer opened.'; }
  catch (error) { $('mapsStatus').textContent = error.message; }
});
async function handlePlaceAction(event) {
  const card = event.target.closest('.placeCard'); if (!card) return;
  const placeId = card.dataset.placeId;
  const mapButton = event.target.closest('.mapOpen');
  const callButton = event.target.closest('.callPlace');
  const saveButton = event.target.closest('.savePlace');
  const emailButton = event.target.closest('.findPlaceEmail');
  try {
    if (mapButton) await window.pioneer.openExternal(mapButton.dataset.url);
    else if (callButton) { const dialResult = await window.pioneer.chooseAndCall(callButton.dataset.phone); if (!dialResult?.cancelled) { await autoSaveDialedPlace(card); $('mapsStatus').textContent = 'Dialer opened; place automatically added to Saved Places.'; } else $('mapsStatus').textContent = 'Calling cancelled; place was not saved.'; }
    else if (saveButton) {
      saveButton.disabled = true;
      const saved = !saveButton.classList.contains('is-saved');
      await window.pioneer.setPlaceSaved({ placeId, saved });
      $('mapsStatus').textContent = saved ? 'Place added to Saved Places.' : 'Place removed from Saved Places.';
      if (card.closest('#savedPlacesResults') && !saved) card.remove();
      else { saveButton.classList.toggle('is-saved', saved); saveButton.textContent = saved ? '★ Saved' : '☆ Save'; saveButton.title = saved ? 'Remove from Saved Places' : 'Save this place'; }
      saveButton.disabled = false;
    } else if (emailButton) {
      const result = await findPlaceEmailForCard(card);
      if (!result.emails.length) { $('mapsStatus').textContent = `No publicly listed email found after checking ${result.pagesChecked} website page(s).`; emailButton.textContent = '✉ Find email'; emailButton.disabled = false; return; }
      $('mapsStatus').textContent = `${result.emails.length} public email(s) found and saved to Email Leads with business details.`;
    }
  } catch (error) { $('mapsStatus').textContent = 'Action failed: ' + error.message; if (saveButton) saveButton.disabled = false; if (emailButton) { emailButton.disabled = false; emailButton.textContent = '✉ Find email'; } }
}
$('mapsResults').addEventListener('click', handlePlaceAction);
$('mapsBulkFindEmailsBtn').addEventListener('click',()=>bulkFindPlaceEmails($('mapsResults').querySelectorAll('.placeCard')));
$('mapsResults').addEventListener('change',event=>{ if(event.target.matches('.selectPlace')&&$('mapsAutoEmailFinder').checked){ const card=event.target.closest('.placeCard'); if(event.target.checked)bulkFindPlaceEmails([card]); }});
$('savedPlacesResults').addEventListener('click', handlePlaceAction);
function updateMapsSelection() {
  const boxes = [...$('mapsResults').querySelectorAll('.selectPlace')];
  const selected = boxes.filter(box => box.checked).length;
  $('mapsSelectAll').checked = boxes.length > 0 && selected === boxes.length;
  $('mapsSelectAll').indeterminate = selected > 0 && selected < boxes.length;
  $('saveSelectedPlacesBtn').disabled = selected === 0;
  $('saveSelectedPlacesBtn').textContent = selected ? `☆ Save ${selected} selected to Saved Places` : '☆ Save selected to Saved Places';
}
$('mapsResults').addEventListener('change', event => {
  if (event.target.matches('.selectPlace')) updateMapsSelection();
});
$('mapsSelectAll').addEventListener('change', () => {
  $('mapsResults').querySelectorAll('.selectPlace').forEach(box => { box.checked = $('mapsSelectAll').checked; });
  updateMapsSelection();
});
$('saveSelectedPlacesBtn').addEventListener('click', async () => {
  const cards = [...$('mapsResults').querySelectorAll('.placeCard')].filter(card => card.querySelector('.selectPlace')?.checked);
  if (!cards.length) return;
  const button = $('saveSelectedPlacesBtn'); button.disabled = true; button.textContent = 'Saving…';
  try {
    for (const card of cards) await window.pioneer.setPlaceSaved({ placeId: card.dataset.placeId, saved: true });
    cards.forEach(card => {
      const saveButton = card.querySelector('.savePlace');
      if (saveButton) { saveButton.classList.add('is-saved'); saveButton.textContent = '★ Saved'; saveButton.title = 'Remove from Saved Places'; }
      const checkbox = card.querySelector('.selectPlace'); if (checkbox) checkbox.checked = false;
    });
    $('mapsStatus').textContent = `${cards.length} place(s) added to Saved Places.`;
    updateMapsSelection();
  } catch (error) { $('mapsStatus').textContent = 'Could not save selected places: ' + error.message; button.disabled = false; }
});
$('showSavedPlacesBtn').addEventListener('click', () => {
  if (!$('savedPlacesResults').classList.contains('hidden')) { $('savedPlacesResults').classList.add('hidden'); $('mapsResults').classList.remove('hidden'); $('mapsBulkActions').classList.remove('hidden'); $('showSavedPlacesBtn').textContent = '★ Saved Places'; }
  else loadSavedPlaces();
});
document.addEventListener('click', event => {
  const external = event.target.closest('.externalLink');
  if (external) {
    event.preventDefault();
    try { const url = new URL(external.dataset.url); if (url.protocol === 'https:') window.pioneer.openExternal(url.href).catch(() => {}); } catch {}
  }
});
const next = document.createElement('button');
next.id = 'nextMapsPage'; next.className = 'secondary hidden'; next.textContent = 'Next results'; next.addEventListener('click', () => searchMaps(true));
$('mapsResults').after(next);
// The Google Places policy notice was removed from the UI; do not bind to its deleted link.
async function runStartupBackgroundSync() {
  if (autoSyncRunning) return;
  autoSyncRunning = true;
  $('importBtn').disabled = true;
  $('nppesBtn').disabled = true;
  const outcomes = [];
  try {
    setSyncIndicator('running', 'Automatic background sync in progress');
    try {
      const cms = await window.pioneer.importCms();
      outcomes.push(`CMS: ${cms.imported.toLocaleString()} records updated`);
    } catch (error) {
      outcomes.push(`CMS sync failed: ${error.message}`);
    }
    setSyncIndicator('running', 'Updating NPPES records');
    try {
      const nppes = await window.pioneer.importNppes();
      outcomes.push(`NPPES: ${nppes.imported.toLocaleString()} organizations updated`);
      if (nppes.errors?.length) outcomes.push(`NPPES state errors: ${nppes.errors.length}`);
      if (nppes.cappedStates?.length) outcomes.push(`NPPES API cap reached: ${nppes.cappedStates.join(', ')}`);
    } catch (error) {
      outcomes.push(`NPPES sync failed: ${error.message}`);
    }
    await refresh(true);
    const syncFailed = outcomes.some(item => /sync failed|state errors|API cap reached/i.test(item));
    setSyncIndicator(syncFailed ? 'error' : 'done', syncFailed ? 'Background sync finished with issues' : 'Background sync complete');
  } finally {
    autoSyncRunning = false;
    $('importBtn').disabled = false;
    $('nppesBtn').disabled = false;
  }
}
refresh(true)
  .then(() => runStartupBackgroundSync())
  .catch(error => setStatus(`Database error: ${error.message}`));
$('refreshMailboxBtn').addEventListener('click', () => refreshMailbox().catch(error => { $('mailboxStatus').textContent = error.message; }));
$('saveMailboxBtn').addEventListener('click', async () => {
  const button = $('saveMailboxBtn'); button.disabled = true;
  try {
    const status = await window.pioneer.mailboxSaveAccount({
      email: $('mailEmail').value, username: $('mailUsername').value, password: $('mailPassword').value,
      imapHost: $('mailImapHost').value, imapPort: $('mailImapPort').value,
      smtpHost: $('mailSmtpHost').value, smtpPort: $('mailSmtpPort').value
    });
    $('mailPassword').value = '';
    $('mailboxStatus').textContent = 'Account saved securely. Testing IMAP and SMTP…';
    const tested = await window.pioneer.mailboxTest();
    $('mailboxStatus').textContent = 'Connected: ' + status.email + ' · IMAP and SMTP authentication successful.';
    await refreshMailbox();
  } catch (error) { $('mailboxStatus').textContent = error.message; }
  finally { button.disabled = false; }
});
$('testMailboxBtn').addEventListener('click', async () => {
  try { const result = await window.pioneer.mailboxTest(); $('mailboxStatus').textContent = 'Connection successful · IMAP: ' + result.imap + ' · SMTP: ' + result.smtp; }
  catch (error) { $('mailboxStatus').textContent = error.message; }
});
$('disconnectMailboxBtn').addEventListener('click', async () => {
  if (!confirm('Disconnect this mailbox and remove its encrypted credentials from this computer?')) return;
  await window.pioneer.mailboxRemoveAccount();
  $('mailPassword').value = '';
  await refreshMailbox();
});
$('mailManageAccountBtnInline').addEventListener('click', () => setMailboxSection('settings'));
document.querySelectorAll('.mailSectionTab').forEach(button => button.addEventListener('click', () => setMailboxSection(button.dataset.mailSection)));
$('mailRefreshListBtn').addEventListener('click', () => loadMailMessages().catch(error => { $('mailboxStatus').textContent = error.message; }));
$('toggleCcBtn').addEventListener('click', () => $('composeCcWrap').classList.toggle('hidden'));
$('toggleBccBtn').addEventListener('click', () => $('composeBccWrap').classList.toggle('hidden'));
$('mailFolderList').addEventListener('click', event => {
  const button = event.target.closest('.mailFolderBtn'); if (!button) return;
  setMailboxSection('mail');
  currentMailFolder = button.dataset.folder;
  mailboxLastRenderKey = '';
  $('mailMessageList').dataset.loaded = 'false';
  currentMailUid = null;
  currentMailOffset = 0;
  loadMailFolders().catch(error => { $('mailboxStatus').textContent = error.message; });
});
function resetAndSearchMailbox() { mailboxLastRenderKey = ''; $('mailMessageList').dataset.loaded = 'false'; currentMailOffset = 0; loadMailMessages().catch(error => { $('mailboxStatus').textContent = error.message; }); }
$('mailSearchBtn').addEventListener('click', resetAndSearchMailbox);

$('mailSearchInput').addEventListener('keydown', event => { if (event.key === 'Enter') resetAndSearchMailbox(); });
$('mailUnreadOnly').addEventListener('change', resetAndSearchMailbox);
$('mailMarkAllReadBtn').addEventListener('click', async () => {
  const button = $('mailMarkAllReadBtn');
  if (!mailboxIsConfigured || button.disabled) return;
  const folderAtRequest = currentMailFolder;
  button.disabled = true;
  button.textContent = 'Marking read…';
  $('mailboxStatus').textContent = 'Marking messages as read…';
  try {
    const result = await window.pioneer.mailboxMarkAllRead({ folder: folderAtRequest });
    if (folderAtRequest !== currentMailFolder) return;
    currentMailUid = null;
    currentReadMessage = null;
    $('mailReaderContent').classList.add('hidden');
    $('mailReaderEmpty').classList.remove('hidden');
    mailboxLastRenderKey = '';
    $('mailMessageList').dataset.loaded = 'false';
    await loadMailFolders();
    $('mailboxStatus').textContent = result.updated
      ? result.updated.toLocaleString() + ' message' + (result.updated === 1 ? '' : 's') + ' marked as read.'
      : 'There are no unread messages in this folder.';
  } catch (error) {
    $('mailboxStatus').textContent = 'Could not mark messages as read: ' + error.message;
  } finally {
    button.disabled = false;
    button.textContent = '✓ Mark all as read';
  }
});
$('mailPrevPage').addEventListener('click', () => { mailboxLastRenderKey = ''; $('mailMessageList').dataset.loaded = 'false'; currentMailOffset = Math.max(0, currentMailOffset - MAIL_PAGE_SIZE); loadMailMessages().catch(error => { $('mailboxStatus').textContent = error.message; }); });
$('mailNextPage').addEventListener('click', () => { if (currentMailOffset + MAIL_PAGE_SIZE < currentMailTotal) { mailboxLastRenderKey = ''; $('mailMessageList').dataset.loaded = 'false'; currentMailOffset += MAIL_PAGE_SIZE; } loadMailMessages().catch(error => { $('mailboxStatus').textContent = error.message; }); });
// Quiet background mailbox sync: keep the current list visible and only repaint it when data changes.
const MAIL_BACKGROUND_SYNC_MS = 120000;
setInterval(() => {
  if (currentView !== 'mailbox' || !mailboxIsConfigured || mailboxListLoading) return;
  loadMailMessages({ silent: true }).catch(error => {
    // Keep cached messages visible during transient network errors.
    $('mailboxStatus').textContent = 'Background email sync paused: ' + error.message;
  });
}, MAIL_BACKGROUND_SYNC_MS);
$('mailMessageList').addEventListener('click', event => {
  const button = event.target.closest('.mailMessageItem'); if (!button) return;
  readMailMessage(button.dataset.uid).catch(error => {
    $('mailboxStatus').textContent = 'Could not open this email: ' + error.message;
  });
});
$('composeEmailBtn').addEventListener('click', () => openCompose());
$('mailTemplateList').addEventListener('click', event => {
  const button = event.target.closest('.mailTemplateListItem');
  if (button) selectMailTemplateForEditing(button.dataset.templateId);
});
$('newMailTemplateBtn').addEventListener('click', startNewMailTemplate);
$('saveMailTemplateBtn').addEventListener('click', saveCurrentMailTemplate);
$('deleteMailTemplateBtn').addEventListener('click', deleteCurrentMailTemplate);
refreshComposeTemplateOptions();
renderMailTemplateList();

$('composeTemplateSelect').addEventListener('change', event => {
  const template = MAIL_TEMPLATES[event.target.value];
  if (!template) return;
  $('composeSubject').value = template.subject;
  $('composeBody').value = template.body;
  $('composeBody').focus();
  $('mailboxStatus').textContent = 'Template loaded. Personalize the placeholders before sending.';
});
$('closeComposeBtn').addEventListener('click', () => $('mailCompose').classList.add('hidden'));
$('attachMailFilesBtn').addEventListener('click', async () => {
  try {
    const selected = await window.pioneer.mailboxChooseAttachments();
    currentMailAttachments = [...currentMailAttachments, ...selected].slice(0, 10);
    $('composeAttachments').textContent = currentMailAttachments.length ? currentMailAttachments.map(file => file.name).join(' · ') : 'No attachments selected.';
  } catch (error) { $('mailboxStatus').textContent = error.message; }
});
$('sendMailBtn').addEventListener('click', async () => {
  const button = $('sendMailBtn'); button.disabled = true;
  try {
    const result = await window.pioneer.mailboxSend({ to: $('composeTo').value, cc: $('composeCc').value, bcc: $('composeBcc').value, subject: $('composeSubject').value, text: $('composeBody').value, attachments: currentMailAttachments });
    $('mailboxStatus').textContent = 'Email accepted by outgoing mail server. Message ID: ' + result.messageId;
    if (activeComposeLeadId) { try { await logLeadActivity(activeComposeLeadId,'Email','Email sent: ' + $('composeSubject').value,`Sent to ${$('composeTo').value}. Message ID: ${result.messageId || 'accepted by server'}`,'Accepted by outgoing mail server'); } catch (activityError) { $('mailboxStatus').textContent += ' (CRM history could not be updated: ' + activityError.message + ')'; } }
    activeComposeLeadId = null;
    $('mailCompose').classList.add('hidden');
    if (/sent/i.test(currentMailFolder)) await loadMailMessages();
  } catch (error) { $('mailboxStatus').textContent = error.message; }
  finally { button.disabled = false; }
});


$('checkMailHealthBtn').addEventListener('click', async () => {
  const button = $('checkMailHealthBtn'); button.disabled = true;
  $('mailHealthResults').textContent = 'Checking public DNS records…';
  try {
    const report = await window.pioneer.mailboxDeliverability();
    $('mailHealthResults').innerHTML = '<div class="mailHealthRows">' + report.checks.map(check =>
      '<div class="mailHealthRow"><b>' + esc(check.label) + '</b><span class="health-' + esc(check.status) + '">' + esc(check.status.toUpperCase()) + '</span><small>' + esc(check.detail) + '</small></div>'
    ).join('') + '</div><small class="muted">Domain: ' + esc(report.domain) + ' · Checked ' + esc(new Date(report.checkedAt).toLocaleString()) + '</small><small class="muted">' + esc(report.note) + '</small>';
  } catch (error) { $('mailHealthResults').textContent = error.message; }
  finally { button.disabled = false; }
});


$('replyMailBtn').addEventListener('click', () => {
  if (!currentReadMessage) return;
  const sender = (currentReadMessage.from.match(/<([^>]+)>/) || [])[1] || currentReadMessage.from;
  const subject = /^re:/i.test(currentReadMessage.subject) ? currentReadMessage.subject : 'Re: ' + currentReadMessage.subject;
  const quoted = (currentReadMessage.text || '').split('\n').map(line => '> ' + line).join('\n');
  openCompose(sender, subject, '\n\nOn ' + (currentReadMessage.date || '') + ', ' + currentReadMessage.from + ' wrote:\n' + quoted);
});
$('forwardMailBtn').addEventListener('click', () => {
  if (!currentReadMessage) return;
  const subject = /^fwd:/i.test(currentReadMessage.subject) ? currentReadMessage.subject : 'Fwd: ' + currentReadMessage.subject;
  openCompose('', subject, '\n\n---------- Forwarded message ----------\nFrom: ' + currentReadMessage.from + '\nTo: ' + currentReadMessage.to + '\nSubject: ' + currentReadMessage.subject + '\n\n' + (currentReadMessage.text || ''));
});
$('mailReadAttachments').addEventListener('click', async event => {
  const button = event.target.closest('.saveMailAttachment'); if (!button || !currentReadMessage) return;
  button.disabled = true;
  try {
    const result = await window.pioneer.mailboxSaveAttachment({ folder: currentMailFolder, uid: currentReadMessage.uid, index: Number(button.dataset.index) });
    if (!result.cancelled) $('mailboxStatus').textContent = 'Attachment saved: ' + result.filePath;
  } catch (error) { $('mailboxStatus').textContent = error.message; }
  finally { button.disabled = false; }
});


async function moveCurrentMail(action) {
  if (!currentReadMessage) return;
  try {
    await window.pioneer.mailboxMove({ folder: currentMailFolder, uid: currentReadMessage.uid, action });
    currentReadMessage = null;
    $('mailReaderContent').classList.add('hidden');
    $('mailReaderEmpty').classList.remove('hidden');
    await loadMailFolders();
    $('mailboxStatus').textContent = action === 'trash' ? 'Email moved to Trash.' : 'Email archived.';
  } catch (error) { $('mailboxStatus').textContent = error.message; }
}
$('archiveMailBtn').addEventListener('click', () => moveCurrentMail('archive'));
$('trashMailBtn').addEventListener('click', () => moveCurrentMail('trash'));
$('markUnreadMailBtn').addEventListener('click', async () => {
  if (!currentReadMessage) return;
  try {
    await window.pioneer.mailboxMarkSeen({ folder: currentMailFolder, uid: currentReadMessage.uid, seen: false });
    await loadMailMessages();
    $('mailboxStatus').textContent = 'Email marked as unread.';
  } catch (error) { $('mailboxStatus').textContent = error.message; }
});


$('saveMailDraftBtn').addEventListener('click', async () => {
  const button = $('saveMailDraftBtn'); button.disabled = true;
  try {
    const result = await window.pioneer.mailboxSaveDraft({ to: $('composeTo').value, cc: $('composeCc').value, bcc: $('composeBcc').value, subject: $('composeSubject').value, text: $('composeBody').value, attachments: currentMailAttachments });
    $('mailCompose').classList.add('hidden');
    $('mailboxStatus').textContent = 'Draft saved to ' + result.folder + '.';
    if (/draft/i.test(currentMailFolder)) await loadMailMessages();
  } catch (error) { $('mailboxStatus').textContent = error.message; }
  finally { button.disabled = false; }
});
