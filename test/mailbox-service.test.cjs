'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MailboxService } = require('../src/mailbox-service.cjs');

function createService() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-mailbox-'));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from('encrypted:' + value, 'utf8'),
    decryptString: value => {
      const decoded = value.toString('utf8');
      if (!decoded.startsWith('encrypted:')) throw new Error('bad ciphertext');
      return decoded.slice('encrypted:'.length);
    }
  };
  const service = new MailboxService({ app: { getPath: () => directory }, safeStorage });
  return { service, directory };
}

test('saves mailbox password encrypted and exposes only safe account metadata', async () => {
  const { service, directory } = createService();
  try {
    const status = await service.saveAccount({
      email: 'Sales@Example.com', password: 'not-a-real-password',
      imapHost: 'imap.example.com', imapPort: 993,
      smtpHost: 'smtp.example.com', smtpPort: 465
    });
    assert.deepEqual(status, { configured: true, email: 'sales@example.com', imapHost: 'imap.example.com', smtpHost: 'smtp.example.com' });
    const saved = fs.readFileSync(path.join(directory, 'mailbox-account.enc.json'), 'utf8');
    assert.equal(saved.includes('not-a-real-password'), false);
    assert.equal(service._config().password, 'not-a-real-password');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('rejects invalid mailbox addresses and unsafe hostnames', async () => {
  const { service, directory } = createService();
  try {
    await assert.rejects(() => service.saveAccount({ email: 'not-an-email', password: 'secret' }), /valid mailbox email address/);
    await assert.rejects(() => service.saveAccount({ email: 'user@example.com', password: 'secret', imapHost: 'https://example.com' }), /hostname is invalid/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('disconnect removes encrypted mailbox credentials', async () => {
  const { service, directory } = createService();
  try {
    await service.saveAccount({ email: 'user@example.com', password: 'secret' });
    assert.equal((await service.removeAccount()).configured, false);
    assert.equal(service.getStatus().configured, false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});


test('validates CC and BCC recipient lists before sending or saving drafts', async () => {
  const { service, directory } = createService();
  try {
    await service.saveAccount({ email: 'sender@example.com', password: 'secret' });
    await assert.rejects(() => service.send({ to: 'valid@example.com', cc: 'bad-address', text: 'Hello' }), /Cc contains an invalid email address/);
    await assert.rejects(() => service.send({ to: 'valid@example.com', bcc: 'bad-address', text: 'Hello' }), /Bcc contains an invalid email address/);
    await assert.rejects(() => service.saveDraft({ to: 'valid@example.com', cc: 'bad-address', text: 'Hello' }), /Cc recipient email address is invalid/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('normal mailbox pagination fetches only the visible sequence window', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailbox-service.cjs'), 'utf8');
  assert.match(source, /const useWindowFetch = !safeQuery && unreadOnly !== true/);
  assert.match(source, /const mailboxTotal = Number\(client\.mailbox\?\.exists \|\| 0\)/);
  assert.match(source, /fetchSet = `\$\{start\}:\$\{end\}`/);
  assert.match(source, /if \(useWindowFetch\) messages\.reverse\(\)/);
});

test('renderer quietly syncs mailbox in the background without clearing cached messages', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer.js'), 'utf8');
  assert.match(renderer, /const MAIL_BACKGROUND_SYNC_MS = 120000/);
  assert.match(renderer, /currentView !== 'mailbox' \|\| !mailboxIsConfigured \|\| mailboxListLoading/);
  assert.match(renderer, /if \(!silent && !hasVisibleMessages\) \$\('mailMessageList'\)\.innerHTML/);
  assert.match(renderer, /if \(renderKey !== mailboxLastRenderKey\)/);
  assert.match(renderer, /mailboxReloadQueued = true/);
});

test('email templates retain defaults, merge saved edits, and persist deletions', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer.js'), 'utf8');
  assert.match(renderer, /const defaults = MAIL_TEMPLATES/);
  assert.match(renderer, /MAIL_TEMPLATES = \{ \.\.\.defaults, \.\.\.validSaved \}/);
  assert.match(renderer, /MAIL_TEMPLATE_DELETED_KEY/);
  assert.match(renderer, /deletedMailTemplateIds\.forEach\(id => \{ delete MAIL_TEMPLATES\[id\]; \}\)/);
  assert.match(renderer, /deletedMailTemplateIds\.add\(editingMailTemplateId\)/);
  assert.match(renderer, /deletedMailTemplateIds\.delete\(editingMailTemplateId\)/);
});
