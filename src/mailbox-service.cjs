'use strict';

const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');
const fs = require('node:fs');
const dns = require('node:dns').promises;

const MAX_MESSAGES = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanText(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}
function safePort(value, fallback) {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a valid mail server port.');
  return port;
}

class MailboxService {
  constructor({ app, safeStorage }) {
    this.app = app;
    this.safeStorage = safeStorage;
    this.accountFile = require('node:path').join(app.getPath('userData'), 'mailbox-account.enc.json');
  }

  _readStored() {
    try { return JSON.parse(fs.readFileSync(this.accountFile, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw new Error('Saved mailbox settings could not be read.'); }
  }

  _decode(stored) {
    if (!stored?.encryptedPassword || !this.safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows secure storage is unavailable. Mailbox credentials cannot be unlocked safely.');
    }
    return this.safeStorage.decryptString(Buffer.from(stored.encryptedPassword, 'base64'));
  }

  getStatus() {
    const stored = this._readStored();
    return stored ? { configured: true, email: stored.email, imapHost: stored.imapHost, smtpHost: stored.smtpHost } : { configured: false };
  }

  async saveAccount(input) {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Windows secure storage is unavailable. Cannot save mailbox credentials safely.');
    const email = cleanText(input?.email, 254).toLowerCase();
    const username = cleanText(input?.username || email, 254);
    const password = String(input?.password || '');
    const imapHost = cleanText(input?.imapHost || 'imap.hostinger.com', 253);
    const smtpHost = cleanText(input?.smtpHost || 'smtp.hostinger.com', 253);
    if (!EMAIL_RE.test(email) || !EMAIL_RE.test(username)) throw new Error('Enter a valid mailbox email address and username.');
    if (!password || password.length > 1024) throw new Error('Enter the mailbox password (maximum 1,024 characters).');
    if (!/^[a-z0-9.-]+$/i.test(imapHost) || !/^[a-z0-9.-]+$/i.test(smtpHost)) throw new Error('Mail server hostname is invalid.');
    const stored = {
      email, username, imapHost, smtpHost,
      imapPort: safePort(input?.imapPort, 993),
      smtpPort: safePort(input?.smtpPort, 465),
      imapSecure: input?.imapSecure !== false,
      smtpSecure: input?.smtpPort ? Number(input.smtpPort) === 465 : true,
      encryptedPassword: this.safeStorage.encryptString(password).toString('base64')
    };
    fs.mkdirSync(require('node:path').dirname(this.accountFile), { recursive: true });
    const temp = this.accountFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(stored), { mode: 0o600 });
    fs.renameSync(temp, this.accountFile);
    return this.getStatus();
  }

  async removeAccount() {
    try { fs.rmSync(this.accountFile, { force: true }); } catch {}
    return { configured: false };
  }

  _config() {
    const stored = this._readStored();
    if (!stored) throw new Error('Connect an email account in Settings first.');
    return { ...stored, password: this._decode(stored) };
  }

  _imap(config) {
    return new ImapFlow({
      host: config.imapHost, port: config.imapPort, secure: config.imapSecure,
      auth: { user: config.username, pass: config.password },
      logger: false, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000
    });
  }

  _smtp(config) {
    return nodemailer.createTransport({
      host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure,
      auth: { user: config.username, pass: config.password },
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
      requireTLS: config.smtpPort === 587, tls: { minVersion: 'TLSv1.2' }
    });
  }

  async testConnection() {
    const config = this._config();
    const imap = this._imap(config);
    const smtp = this._smtp(config);
    try {
      await imap.connect();
      await smtp.verify();
      return { success: true, imap: 'connected', smtp: 'authenticated' };
    } catch (error) {
      throw new Error('Mailbox connection test failed: ' + cleanText(error.message, 350));
    } finally {
      try { if (imap.usable) await imap.logout(); else imap.close(); } catch {}
      try { smtp.close(); } catch {}
    }
  }

  async listFolders() {
    const config = this._config();
    const client = this._imap(config);
    try {
      await client.connect();
      let folders = await client.list();
      const definitions = [
        { key: 'inbox', label: 'Inbox', specialUse: '\\Inbox', names: ['inbox'], create: null },
        { key: 'outbox', label: 'Outbox', specialUse: '', names: ['outbox'], create: 'Outbox' },
        { key: 'sent', label: 'Sent Items', specialUse: '\\Sent', names: ['sent', 'sent items', 'sent mail'], create: 'Sent Items' },
        { key: 'junk', label: 'Spam / Junk', specialUse: '\\Junk', names: ['spam', 'junk', 'junk email'], create: 'Junk' },
        { key: 'trash', label: 'Trash', specialUse: '\\Trash', names: ['trash', 'deleted items', 'deleted messages'], create: 'Trash' }
      ];
      const result = [];
      for (const definition of definitions) {
        let folder = folders.find(item => definition.specialUse && item.specialUse === definition.specialUse)
          || folders.find(item => definition.names.includes(String(item.name || '').toLowerCase()));
        if (!folder && definition.create) {
          try {
            await client.mailboxCreate(definition.create);
            folders = await client.list();
            folder = folders.find(item => item.path === definition.create)
              || folders.find(item => definition.names.includes(String(item.name || '').toLowerCase()));
          } catch (error) {
            // Some providers disallow custom folders or use a non-default namespace.
            // Keep the rest of the mailbox available and omit only the unavailable folder.
          }
        }
        if (folder) result.push({
          path: folder.path, name: definition.label, label: definition.label,
          specialUse: folder.specialUse || definition.specialUse,
          flags: folder.flags ? [...folder.flags] : []
        });
      }
      // Keep any additional provider folders available after the standard folders.
      const standardPaths = new Set(result.map(folder => folder.path));
      for (const folder of folders) {
        if (!standardPaths.has(folder.path)) result.push({
          path: folder.path, name: folder.name, label: folder.name,
          specialUse: folder.specialUse || '', flags: folder.flags ? [...folder.flags] : []
        });
      }
      // Attach live message totals so the folder navigation can show useful counts.
      for (const folder of result) {
        try {
          const status = await client.status(folder.path, { messages: true, unseen: true });
          folder.messageCount = Number(status.messages || 0);
          folder.unreadCount = Number(status.unseen || 0);
        } catch {
          folder.messageCount = null;
          folder.unreadCount = null;
        }
      }
      return result;
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }

  async listMessages(folder = 'INBOX', limit = 40, offset = 0, query = '', unreadOnly = false) {
    const config = this._config();
    const safeFolder = cleanText(folder, 200);
    const safeLimit = Math.max(1, Math.min(MAX_MESSAGES, Number(limit) || 40));
    const safeOffset = Math.max(0, Math.min(10000, Number(offset) || 0));
    const safeQuery = cleanText(query, 120);
    const criteria = {};
    if (unreadOnly === true) criteria.seen = false;
    if (safeQuery) criteria.text = safeQuery;
    if (!Object.keys(criteria).length) criteria.all = true;
    const client = this._imap(config);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(safeFolder);
      try {
        // For the normal Inbox view, use the mailbox's message count and fetch only
        // the requested sequence-number window. Searching every UID in a large
        // mailbox on every page load is needlessly expensive.
        const mailboxTotal = Number(client.mailbox?.exists || 0);
        const useWindowFetch = !safeQuery && unreadOnly !== true;
        let total = mailboxTotal;
        let fetchSet;
        let fetchOptions = { uid: true };

        if (useWindowFetch) {
          const end = mailboxTotal - safeOffset;
          const start = Math.max(1, end - safeLimit + 1);
          if (end < 1 || start > end) return { folder: safeFolder, total: mailboxTotal, messages: [] };
          fetchSet = `${start}:${end}`;
          // Sequence numbers are used for the range, so UID mode must be off.
          fetchOptions = { uid: false };
        } else {
          const uids = await client.search(criteria, { uid: true });
          total = uids.length;
          const selected = uids.slice(Math.max(0, uids.length - safeOffset - safeLimit), uids.length - safeOffset).reverse();
          if (!selected.length) return { folder: safeFolder, total, messages: [] };
          fetchSet = selected.join(',');
        }

        const messages = [];
        for await (const message of client.fetch(fetchSet, { uid: true, envelope: true, flags: true, internalDate: true, size: true }, fetchOptions)) {
          messages.push({
            uid: message.uid, subject: cleanText(message.envelope?.subject || '(no subject)', 500),
            from: (message.envelope?.from || []).map(a => ({ name: cleanText(a.name, 120), address: cleanText(a.address, 254) })),
            to: (message.envelope?.to || []).map(a => ({ name: cleanText(a.name, 120), address: cleanText(a.address, 254) })),
            date: message.internalDate?.toISOString?.() || null, flags: [...(message.flags || [])], size: message.size || 0
          });
        }
        // Sequence-window fetch returns oldest to newest; show newest first.
        if (useWindowFetch) messages.reverse();
        return { folder: safeFolder, total, messages };
      } finally { lock.release(); }
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }

  async readMessage(folder, uid) {
    const config = this._config();
    const safeFolder = cleanText(folder, 200);
    const messageUid = Number(uid);
    if (!Number.isSafeInteger(messageUid) || messageUid < 1) throw new Error('Invalid message identifier.');
    const client = this._imap(config);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(safeFolder);
      try {
        const message = await client.fetchOne(messageUid, { uid: true, source: true, envelope: true, flags: true, internalDate: true }, { uid: true });
        if (!message?.source) throw new Error('Email no longer exists in this folder.');
        const parsed = await simpleParser(message.source);
        // Mark as read on the already-open IMAP session; avoid a second login.
        if (!(message.flags || new Set()).has('\\Seen')) {
          await client.messageFlagsAdd(messageUid, ['\\Seen'], { uid: true });
        }
        return {
          uid: messageUid, folder: safeFolder, subject: cleanText(parsed.subject || '(no subject)', 500),
          from: parsed.from?.text || '', to: parsed.to?.text || '', cc: parsed.cc?.text || '',
          date: parsed.date?.toISOString?.() || message.internalDate?.toISOString?.() || null,
          text: cleanText(parsed.text || '', 100000), html: typeof parsed.html === 'string' ? parsed.html.slice(0, 150000) : '',
          attachments: (parsed.attachments || []).map((a, index) => ({ index, filename: cleanText(a.filename || 'attachment', 180), contentType: cleanText(a.contentType, 100), size: a.size || 0 }))
        };
      } finally { lock.release(); }
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }



  async moveMessage(folder, uid, action) {
    const config = this._config();
    const messageUid = Number(uid);
    if (!Number.isSafeInteger(messageUid) || messageUid < 1) throw new Error('Invalid message identifier.');
    if (!['archive','trash'].includes(action)) throw new Error('Unsupported mailbox action.');
    const client = this._imap(config);
    try {
      await client.connect();
      const folders = await client.list();
      const target = action === 'trash'
        ? folders.find(item => item.specialUse === '\\Trash') || folders.find(item => /^(trash|deleted items)$/i.test(item.name))
        : folders.find(item => item.specialUse === '\\Archive') || folders.find(item => /^archive$/i.test(item.name));
      if (!target) throw new Error('The destination folder is not available on this mail server.');
      const lock = await client.getMailboxLock(cleanText(folder, 200));
      try { await client.messageMove(messageUid, target.path, { uid: true }); return { success: true, folder: target.path }; }
      finally { lock.release(); }
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }

  async getAttachment(folder, uid, index) {
    const config = this._config();
    const safeFolder = cleanText(folder, 200);
    const messageUid = Number(uid);
    const attachmentIndex = Number(index);
    if (!Number.isSafeInteger(messageUid) || messageUid < 1 || !Number.isInteger(attachmentIndex) || attachmentIndex < 0 || attachmentIndex > 20) throw new Error('Invalid email attachment reference.');
    const client = this._imap(config);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(safeFolder);
      try {
        const message = await client.fetchOne(messageUid, { source: true }, { uid: true });
        if (!message?.source) throw new Error('Email no longer exists in this folder.');
        const parsed = await simpleParser(message.source);
        const attachment = parsed.attachments?.[attachmentIndex];
        if (!attachment) throw new Error('Attachment not found.');
        if (attachment.size > 20 * 1024 * 1024) throw new Error('Attachment exceeds the 20 MB download limit.');
        return { filename: cleanText(attachment.filename || 'attachment', 180), contentType: cleanText(attachment.contentType, 100), content: attachment.content.toString('base64') };
      } finally { lock.release(); }
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }

  async markAllRead(folder) {
    const safeFolder = cleanText(folder, 200);
    if (!safeFolder) throw new Error('Choose a valid mail folder.');
    const config = this._config();
    const client = this._imap(config);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(safeFolder);
      try {
        const unreadUids = await client.search({ seen: false }, { uid: true });
        let updated = 0;
        for (let index = 0; index < unreadUids.length; index += 500) {
          const batch = unreadUids.slice(index, index + 500);
          if (!batch.length) continue;
          await client.messageFlagsAdd(batch, ['\\Seen'], { uid: true });
          updated += batch.length;
        }
        return { success: true, updated };
      } finally { lock.release(); }
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }

  async setSeen(folder, uid, seen = true) {
    const config = this._config();
    const client = this._imap(config);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(cleanText(folder, 200));
      try { if (seen) await client.messageFlagsAdd(Number(uid), ['\\Seen'], { uid: true }); else await client.messageFlagsRemove(Number(uid), ['\\Seen'], { uid: true }); return { success: true, seen: Boolean(seen) }; }
      finally { lock.release(); }
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }


  async checkDeliverability() {
    const config = this._config();
    const domain = config.email.split('@').pop().toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(domain) || !domain.includes('.')) throw new Error('Mailbox domain is invalid.');
    const checks = [];
    const lookupTxt = async name => {
      try { return (await dns.resolveTxt(name)).map(parts => parts.join('')); }
      catch (error) { if (['ENODATA','ENOTFOUND','ENOTIMP'].includes(error.code)) return []; throw error; }
    };
    let mx = [];
    try { mx = await dns.resolveMx(domain); } catch {}
    checks.push({ key: 'MX', label: 'Mail routing (MX)', status: mx.length ? 'pass' : 'fail', detail: mx.length ? mx.map(item => item.exchange).join(', ') : 'No MX records found for this domain.' });
    const txt = await lookupTxt(domain);
    const spf = txt.filter(value => /^v=spf1(?:\s|$)/i.test(value));
    checks.push({ key: 'SPF', label: 'Sender Policy Framework', status: spf.length === 1 ? 'pass' : 'warning', detail: spf.length === 1 ? 'One SPF policy found.' : spf.length > 1 ? 'Multiple SPF records found. Merge them into one policy.' : 'No SPF policy found. Publish an SPF TXT record for your sending provider.' });
    const dmarc = await lookupTxt('_dmarc.' + domain);
    const dmarcRecords = dmarc.filter(value => /^v=DMARC1(?:\s|$)/i.test(value));
    checks.push({ key: 'DMARC', label: 'DMARC policy', status: dmarcRecords.length === 1 ? 'pass' : 'warning', detail: dmarcRecords.length === 1 ? dmarcRecords[0].slice(0, 240) : 'No single valid DMARC record found at _dmarc.' + domain });
    const selectors = ['hostingermail-a','hostingermail-b','default','selector1','selector2'];
    const dkim = [];
    for (const selector of selectors) {
      const records = await lookupTxt(selector + '._domainkey.' + domain);
      if (records.some(value => /(?:v=DKIM1|p=)/i.test(value))) dkim.push(selector);
    }
    checks.push({ key: 'DKIM', label: 'DKIM signing key (common selectors)', status: dkim.length ? 'pass' : 'warning', detail: dkim.length ? 'DKIM TXT record found for: ' + dkim.join(', ') : 'No DKIM record found for the common selectors checked. Confirm the exact selector in your email provider.' });
    return { domain, checks, checkedAt: new Date().toISOString(), note: 'DNS presence checks only. They cannot verify message alignment, reputation, recipient engagement or inbox placement.' };
  }


  async saveDraft(input) {
    const config = this._config();
    const to = cleanText(input?.to, 1000);
    const cc = cleanText(input?.cc, 1000);
    const bcc = cleanText(input?.bcc, 1000);
    const subject = cleanText(input?.subject, 998);
    const text = String(input?.text || '').slice(0, 100000);
    for (const [label, value] of [['Draft recipient', to], ['Cc recipient', cc], ['Bcc recipient', bcc]]) {
      if (value && !value.split(',').every(address => EMAIL_RE.test(address.trim()))) throw new Error(label + ' email address is invalid.');
    }
    const attachments = Array.isArray(input?.attachments) ? input.attachments.slice(0, 10).map(file => {
      const filePath = String(file?.path || '');
      if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error('A draft attachment could not be accessed.');
      if (fs.statSync(filePath).size > 20 * 1024 * 1024) throw new Error('Each attachment must be 20 MB or smaller.');
      return { filename: cleanText(file.name || require('node:path').basename(filePath), 180), path: filePath };
    }) : [];
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    try {
      const rendered = await transport.sendMail({
        from: { name: 'Pioneer Billing', address: config.email },
        ...(to ? { to } : {}), ...(cc ? { cc } : {}), ...(bcc ? { bcc } : {}), subject, text, attachments
      });
      const client = this._imap(config);
      await client.connect();
      try {
        const folders = await client.list();
        const drafts = folders.find(folder => folder.specialUse === '\\Drafts') || folders.find(folder => /^drafts$/i.test(folder.name));
        if (!drafts) throw new Error('The Drafts folder is not available on this mail server.');
        await client.append(drafts.path, rendered.message, ['\\Draft']);
        return { success: true, folder: drafts.path };
      } finally { if (client.usable) await client.logout(); else client.close(); }
    } finally { transport.close(); }
  }

  async send(input) {
    const config = this._config();
    const to = cleanText(input?.to, 1000);
    const cc = cleanText(input?.cc, 1000);
    const bcc = cleanText(input?.bcc, 1000);
    const subject = cleanText(input?.subject, 998);
    const text = String(input?.text || '').slice(0, 100000);
    const html = typeof input?.html === 'string' ? input.html.slice(0, 150000) : undefined;
    for (const [label, value] of [['To', to], ['Cc', cc], ['Bcc', bcc]]) {
      if (value && !value.split(',').every(address => EMAIL_RE.test(address.trim()))) throw new Error(label + ' contains an invalid email address.');
    }
    if (!to) throw new Error('Enter at least one To recipient.');
    if (!text.trim() && !html?.trim()) throw new Error('Email message cannot be empty.');
    const attachments = Array.isArray(input?.attachments) ? input.attachments.slice(0, 10).map(file => {
      const filePath = String(file?.path || '');
      if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error('An attachment could not be accessed.');
      if (fs.statSync(filePath).size > 20 * 1024 * 1024) throw new Error('Each attachment must be 20 MB or smaller.');
      return { filename: cleanText(file.name || require('node:path').basename(filePath), 180), path: filePath };
    }) : [];
    const mailOptions = {
      from: { name: 'Pioneer Billing', address: config.email }, to, ...(cc ? { cc } : {}), ...(bcc ? { bcc } : {}), subject,
      text, ...(html ? { html } : {}), attachments,
      headers: { 'X-Mailer': 'Pioneer Billing Lead Intelligence' }
    };
    const previewTransport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const transporter = this._smtp(config);
    let rawMessage;
    try {
      const rendered = await previewTransport.sendMail(mailOptions);
      rawMessage = rendered.message;
      const result = await transporter.sendMail(mailOptions);
      let savedInSent = false;
      try {
        const client = this._imap(config);
        await client.connect();
        try {
          const folders = await client.list();
          const sentFolder = folders.find(folder => folder.specialUse === '\\Sent') || folders.find(folder => /^(sent|sent items|sent mail)$/i.test(folder.name));
          if (sentFolder) {
            await client.append(sentFolder.path, rawMessage, ['\\Seen']);
            savedInSent = true;
          }
        } finally { if (client.usable) await client.logout(); else client.close(); }
      } catch {}
      return { success: true, messageId: result.messageId, accepted: result.accepted, rejected: result.rejected, response: cleanText(result.response, 300), savedInSent };
    } catch (error) {
      throw new Error('Email send failed: ' + cleanText(error.message, 350));
    } finally { transporter.close(); previewTransport.close(); }
  }
}

module.exports = { MailboxService };
