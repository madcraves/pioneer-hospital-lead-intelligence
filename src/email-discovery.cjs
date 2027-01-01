'use strict';
const EMAIL_RE = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+/gi;
const PRIVATE_V4 = /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|255\.)/;
function isPublicHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password &&
      (!url.port || (url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) &&
      !['localhost','localhost.localdomain'].includes(url.hostname.toLowerCase()) &&
      !PRIVATE_V4.test(url.hostname) && !url.hostname.startsWith('[') && url.hostname.includes('.');
  } catch { return false; }
}
function isValidEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email || email.length > 254) return false;
  const pattern = /^[A-Z0-9.!#$%&'*+/=?^_\`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$/i;
  if (!pattern.test(email)) return false;
  const [local, domain] = email.split('@');
  // Exclude telemetry/error-reporting addresses and malformed HTML/CSS scrape artefacts.
  if (/^\/+/.test(local) || /^(?:[a-f0-9]{20,}|[a-f0-9-]{24,})$/i.test(local)) return false;
  if (/(?:^|\.)sentry(?:-next)?\./i.test(domain) || /(?:^|\.)wixpress\.com$/i.test(domain)) return false;
  if (/(?:^|\\.)sentry(?:-next)?\\./i.test(domain) || /(?:^|\\.)wixpress\\.com$/i.test(domain)) return false;
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  return labels.every(label => label.length <= 63 && !label.startsWith('-') && !label.endsWith('-')) &&
    /^[a-z]{2,63}$/i.test(labels[labels.length - 1]);
}
function extractEmails(html) {
  const text = String(html || '').slice(0, 1500000)
    .replace(/&#(?:64|x40);?/gi,'@').replace(/&commat;/gi,'@')
    .replace(/\s*(?:\[at\]|\(at\)|\sat\s)\s*/gi,'@')
    .replace(/\s*(?:\[dot\]|\(dot\)|\sdot\s)\s*/gi,'.');
  const found = new Set();
  for (const match of text.matchAll(EMAIL_RE)) {
    const email = match[0].replace(/[.,;:]+$/,'').toLowerCase();
    if (isValidEmail(email) && !/\.(?:png|jpe?g|gif|svg|webp|css|js)$/i.test(email) && !/^(?:example|test)@/i.test(email)) found.add(email);
  }
  return [...found];
}
function isAllowedByRobots(robotsText, path) {
  let active = false;
  for (const raw of String(robotsText || '').split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase(), value = match[2].trim();
    if (key === 'user-agent') active = value === '*' || /pioneerbillingleadresearch/i.test(value);
    else if (active && key === 'disallow' && value && (path === value || path.startsWith(value))) return false;
  }
  return true;
}
function candidateContactPaths(html) {
  const matches = String(html || '').matchAll(/href\s*=\s*["']([^"'#]+)["']/gi);
  const paths = [];
  for (const match of matches) {
    const href = match[1].replace(/&amp;/g,'&');
    if (/^(?:mailto:|tel:|javascript:)/i.test(href)) continue;
    if (/(contact|about|team|staff|location|office|leadership)/i.test(href)) paths.push(href);
    if (paths.length >= 8) break;
  }
  return [...new Set(paths)];
}
module.exports = { extractEmails, isValidEmail, candidateContactPaths, isPublicHttpUrl, isAllowedByRobots };
