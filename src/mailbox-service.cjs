'use strict';

const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');
const fs = require('node:fs');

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
      const folders = await client.list();
      return folders.map(folder => ({ path: folder.path, name: folder.name, specialUse: folder.specialUse || '', flags: folder.flags ? [...folder.flags] : [] }));
    } finally { try { if (client.usable) await client.logout(); else client.close(); } catch {} }
  }

  async listMessages(folder = 'INBOX', limit = 40, offset = 0) {
    const config = this._config();
    const safeFolder = cleanText(folder, 200);
    const safeLimit = Math.max(1, Math.min(MAX_MESSAGES, Number(limit) || 40));
    const safeOffset = Math.max(0, Math.min(10000, Number(offset) || 0));
    const client = this._imap(config);
    try {
      await client.connect();
      const lock = await client.getMailboxLock(safeFolder);
      try {
        const uids = await client.search({ all: true }, { uid: true });
        const selected = uids.slice(Math.max(0, uids.length - safeOffset - safeLimit), uids.length - safeOffset).reverse();
        if (!selected.length) return { folder: safeFolder, total: uids.length, messages: [] };
        const messages = [];
        for await (const message of client.fetch(selected.join(','), { uid: true, envelope: true, flags: true, internalDate: true, size: true }, { uid: true })) {
          messages.push({
            uid: message.uid, subject: cleanText(message.envelope?.subject || '(no subject)', 500),
            from: (message.envelope?.from || []).map(a => ({ name: cleanText(a.name, 120), address: cleanText(a.address, 254) })),
            to: (message.envelope?.to || []).map(a => ({ name: cleanText(a.name, 120), address: cleanText(a.address, 254) })),
            date: message.internalDate?.toISOString?.() || null, flags: [...(message.flags || [])], size: message.size || 0
          });
        }
        return { folder: safeFolder, total: uids.length, messages };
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

  async send(input) {
    const config = this._config();
    const to = cleanText(input?.to, 1000);
    const subject = cleanText(input?.subject, 998);
    const text = String(input?.text || '').slice(0, 100000);
    const html = typeof input?.html === 'string' ? input.html.slice(0, 150000) : undefined;
    if (!to || !to.split(',').every(address => EMAIL_RE.test(address.trim()))) throw new Error('Enter one or more valid recipient email addresses.');
    if (!text.trim() && !html?.trim()) throw new Error('Email message cannot be empty.');
    const attachments = Array.isArray(input?.attachments) ? input.attachments.slice(0, 10).map(file => {
      const filePath = String(file?.path || '');
      if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw new Error('An attachment could not be accessed.');
      if (fs.statSync(filePath).size > 20 * 1024 * 1024) throw new Error('Each attachment must be 20 MB or smaller.');
      return { filename: cleanText(file.name || require('node:path').basename(filePath), 180), path: filePath };
    }) : [];
    const mailOptions = {
      from: { name: 'Pioneer Billing', address: config.email }, to, subject,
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
            await client.append(rawMessage, ['\\Seen'], { mailbox: sentFolder.path });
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
