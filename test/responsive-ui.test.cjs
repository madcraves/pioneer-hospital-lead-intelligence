'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('mobile layout stays expanded when a desktop collapsed-sidebar preference is saved', () => {
  const css = read('styles.css');
  const mobile = css.slice(css.lastIndexOf('/* Mobile safeguard:'));
  assert.match(mobile, /@media\(max-width:760px\)/);
  assert.match(mobile, /body\.sidebar-collapsed \.sidebar\{[^}]*width:auto/);
  assert.match(mobile, /body\.sidebar-collapsed main\{margin:0/);
  assert.match(mobile, /body\.sidebar-collapsed \.navLabel\{display:inline!important\}/);
  assert.match(mobile, /body\.sidebar-collapsed \.brandText\{display:block!important/);
  assert.match(mobile, /\.sidebarToggle\{display:none!important\}/, 'mobile navigation should not show a desktop collapse control');
});

test('form controls do not use invalid font shorthand declarations', () => {
  const css = read('styles.css');
  assert.doesNotMatch(css, /font\s*:\s*[^;{}]*\b\d+(?:\.\d+)?px\s+inherit\s*;/);
});

test('main UI document exposes a page title and named navigation landmarks', () => {
  const html = read('index.html');
  assert.ok(html.includes('<h1 class="srOnly">Pioneer Billing Lead Intelligence</h1>'));
  assert.match(html, /<nav aria-label="Primary navigation">/);
  assert.match(html, /<aside class="sidebar" aria-label="Application sidebar">/);
});

test('navigation marks the selected view for assistive technology', () => {
  const renderer = read('renderer.js');
  assert.match(renderer, /setAttribute\('aria-current', 'page'\)/);
  assert.match(renderer, /removeAttribute\('aria-current'\)/);
});

test('main UI document has unique element IDs', () => {
  const html = read('index.html');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size, 'index.html must not contain duplicate IDs');
});


test('final responsive design keeps the expanded desktop sidebar at its established width', () => {
  const css = read('styles.css');
  const finalPass = css.slice(css.lastIndexOf('/* Final workspace design pass:'));
  assert.match(finalPass, /body:not\(\.sidebar-collapsed\) \.sidebar\{width:258px;min-width:258px\}/);
  assert.match(finalPass, /body:not\(\.sidebar-collapsed\) main\{margin-left:258px\}/);
});

test('every visible workspace receives the shared responsive panel and mobile layout rules', () => {
  const html = read('index.html');
  for (const id of ['dashboardView','databaseView','calledView','emailLeadsView','nppesView','npiLookupView','mapsView','mailboxView','settingsView']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing workspace ' + id);
  }
  const css = read('styles.css');
  const finalPass = css.slice(css.lastIndexOf('/* Final workspace design pass:'));
  assert.match(finalPass, /\.view\.panel\{padding:clamp/);
  assert.match(finalPass, /@media\(max-width:760px\)/);
  assert.match(finalPass, /@media\(max-width:480px\)/);
  assert.match(finalPass, /\.mailWorkspace\{grid-template-columns:1fr\}/);
  assert.match(finalPass, /#databaseFilterContent\.filters,#nppesFilterContent\.filters\{grid-template-columns:1fr\}/);
});

test('main workspace has a keyboard-accessible skip link and focus target', () => {
  const html = read('index.html');
  assert.match(html, /<a class="skipLink" href="#mainContent">Skip to main content<\/a>/);
  assert.match(html, /<main id="mainContent" tabindex="-1">/);
  const css = read('styles.css');
  assert.match(css, /\.skipLink:focus\{transform:translateY\(0\)\}/);
});


test('desktop sidebar navigation retains the original fixed 258px and 78px collapsed layout', () => {
  const css = read('styles.css');
  const restored = css.slice(css.lastIndexOf('/* Restore the established desktop sidebar navigation'));
  assert.match(restored, /@media\(min-width:761px\)/);
  assert.match(restored, /\.sidebar\{[\s\S]*?position:fixed!important[\s\S]*?width:258px!important[\s\S]*?height:100vh!important/);
  assert.match(restored, /body:not\(\.sidebar-collapsed\) main\{margin-left:258px!important\}/);
  assert.match(restored, /body\.sidebar-collapsed \.sidebar\{width:78px!important;min-width:78px!important/);
  assert.match(restored, /body\.sidebar-collapsed main\{margin-left:78px!important\}/);
  assert.match(restored, /body\.sidebar-collapsed \.sidebar \.sidebarToggle\{position:absolute;left:50%;right:auto;top:49px;transform:translateX\(-50%\)/);
  assert.match(restored, /\.sidebar nav\{display:grid!important;grid-template-columns:minmax\(0,1fr\)!important/);
});


test('mailbox has an editable, persistent email template library', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const styles = read('styles.css');
  for (const id of ['mailTemplateManager', 'mailTemplateList', 'mailTemplateName', 'mailTemplateSubject', 'mailTemplateBody', 'saveMailTemplateBtn', 'newMailTemplateBtn', 'deleteMailTemplateBtn']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(renderer, /MAIL_TEMPLATE_STORAGE_KEY/);
  assert.match(renderer, /localStorage\.setItem\(MAIL_TEMPLATE_STORAGE_KEY/);
  assert.match(renderer, /function saveCurrentMailTemplate/);
  assert.match(renderer, /function deleteCurrentMailTemplate/);
  assert.match(renderer, /refreshComposeTemplateOptions/);
  assert.match(styles, /\.mailTemplateManager/);
});

test('mail folders use an Outlook sidebar while templates remain in the action toolbar', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const styles = read('styles.css');
  const navStart = html.indexOf('<nav class="mailSectionNav"');
  const navEnd = html.indexOf('</nav>', navStart);
  const nav = html.slice(navStart, navEnd);
  assert.ok(!nav.includes('id="mailFolderList"'), 'folders should live in the dedicated Outlook-style sidebar');
  assert.ok(nav.includes('data-mail-section="templates"'), 'email templates should remain in the action toolbar');
  assert.ok(nav.includes('id="mailManageAccountBtnInline"'), 'mailbox settings should remain in the action toolbar');
  assert.match(html, /<aside class="mailFolders"[\s\S]*?id="mailFolderList"/);
  assert.match(html, /<section class="mailListPane">[\s\S]*?<article class="mailReader">/);
  assert.match(html, /id="mailTemplateManager"/);
  assert.doesNotMatch(html, /data-view="mailTemplates"/, 'templates should not have a separate sidebar item');
  assert.match(renderer, /function setMailboxSection\(section\)/);
  assert.match(renderer, /document\.querySelectorAll\('\.mailSectionTab'\)/);
  assert.match(styles, /\.mailFolderNav\{display:flex/);
  assert.match(styles, /\.mailFolderNav \.mailFolderBtn\.active/);
});


test('mailbox message list and email preview use responsive, independent layouts', () => {
  const styles = read('styles.css');
  const desktop = styles.slice(styles.lastIndexOf('/* Mailbox: definitive responsive layout'));
  assert.match(desktop, /grid-template-columns:minmax\(350px,40%\) minmax\(0,1fr\)!important/);
  assert.match(desktop, /\.mailboxView \.mailMessageList[\s\S]*?overflow-y:auto!important/);
  assert.match(desktop, /\.mailboxView \.mailReadBody[\s\S]*?overflow:auto!important/);
  assert.match(desktop, /@media \(min-width:761px\) and \(max-width:1100px\)/);
  assert.match(desktop, /@media \(max-width:760px\)/);
  assert.match(desktop, /height:min\(58vh,520px\)/);
});

test('renderer only binds static DOM IDs that exist in the HTML (except explicitly dynamic controls)', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const ids = new Set([...html.matchAll(/\\bid="([^"]+)"/g)].map(match => match[1]));
  const references = [...renderer.matchAll(/\\$\\(['"]([^'"]+)['"]\\)/g)].map(match => match[1]);
  const dynamicIds = new Set(['nextMapsPage']);
  const missing = [...new Set(references.filter(id => !ids.has(id) && !dynamicIds.has(id)))];
  assert.deepEqual(missing, [], 'renderer must not bind event handlers or read elements that are absent from the document');
});


test('mail reader keeps its hidden state until a message is selected and ignores stale reads', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const styles = read('styles.css');
  assert.match(html, /id="mailReaderContent" class="hidden"/);
  assert.match(styles, /#mailReaderContent:not\(\.hidden\)/);
  assert.doesNotMatch(styles, /#mailReaderContent\s*\{\s*display:\s*flex/);
  assert.match(renderer, /let mailReadRequestSequence = 0/);
  assert.match(renderer, /requestId !== mailReadRequestSequence \|\| folderAtRequest !== currentMailFolder/);
  assert.match(renderer, /Could not open this email:/);
});


test('mailbox supports bulk mark-as-read and displays live folder message counts', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const service = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailbox-service.cjs'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.cjs'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.cjs'), 'utf8');
  const styles = read('styles.css');
  assert.match(html, /id="mailMarkAllReadBtn"/);
  assert.match(renderer, /mailboxMarkAllRead\(\{ folder: folderAtRequest \}\)/);
  assert.match(renderer, /mailFolderCount/);
  assert.match(service, /async markAllRead\(folder\)/);
  assert.match(service, /client\.search\(\{ seen: false \}, \{ uid: true \}\)/);
  assert.match(service, /client\.messageFlagsAdd\(batch, \['\\\\Seen'\], \{ uid: true \}\)/);
  assert.match(service, /client\.status\(folder\.path, \{ messages: true, unseen: true \}\)/);
  assert.match(main, /mailbox:mark-all-read/);
  assert.match(preload, /mailboxMarkAllRead/);
  assert.match(styles, /\.mailFolderCount/);
});


test('mailbox uses an Outlook-style folder sidebar, message list, and reading pane', () => {
  const html = read('index.html');
  const renderer = read('renderer.js');
  const styles = read('styles.css');
  assert.match(html, /<aside class="mailFolders"/);
  assert.match(html, /<section class="mailListPane">/);
  assert.match(html, /<article class="mailReader">/);
  assert.match(renderer, /class="mailAvatar"/);
  assert.match(renderer, /class="mailUnreadDot"/);
  assert.match(styles, /grid-template-columns:190px minmax\(310px,370px\) minmax\(0,1fr\)!important/);
  assert.match(styles, /\.mailboxView \.mailFolderNav\{display:flex;flex:1 1 auto;flex-direction:column/);
  assert.match(styles, /@media \(max-width:760px\)/);
});
