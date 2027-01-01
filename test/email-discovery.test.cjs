'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractEmails, isValidEmail, candidateContactPaths, isPublicHttpUrl, isAllowedByRobots } = require('../src/email-discovery.cjs');
test('extracts published email addresses and decodes common obfuscation', () => {
  assert.deepEqual(extractEmails('<a href="mailto:info@clinic.com">info</a> admin [at] clinic [dot] org'), ['info@clinic.com','admin@clinic.org']);
});
test('finds same-site contact page links for bounded discovery', () => {
  assert.deepEqual(candidateContactPaths('<a href="/contact-us">Contact</a><a href="/about">About</a><a href="mailto:x@y.com">Email</a>'), ['/contact-us','/about']);
});
test('only permits public HTTP/HTTPS website URLs', () => {
  assert.equal(isPublicHttpUrl('https://clinic.com'), true);
  assert.equal(isPublicHttpUrl('file:///etc/passwd'), false);
  assert.equal(isPublicHttpUrl('http://127.0.0.1'), false);
  assert.equal(isPublicHttpUrl('http://192.168.1.5'), false);
});

test('respects robots.txt disallow rules for the wildcard crawler', () => { assert.equal(isAllowedByRobots('User-agent: *\nDisallow: /contact', '/contact'), false); assert.equal(isAllowedByRobots('User-agent: *\nDisallow: /private', '/about'), true); });

test('accepts proper email addresses and rejects website URLs or malformed addresses', () => {
  for (const email of ['info@clinic.com', 'first.last+sales@health-system.org']) assert.equal(isValidEmail(email), true, email);
  for (const value of ['//605a7baede844d278b89dc95ae0a9123@sentry-next.wixpress.com', '605a7baede844d278b89dc95ae0a9123@sentry.io', 'https://clinic.com', 'www.clinic.com', 'mailto:info@clinic.com', 'info@', 'info@clinic', 'first..last@clinic.com', '.info@clinic.com', 'info@-clinic.com', 'info@clinic..com', 'info @clinic.com']) assert.equal(isValidEmail(value), false, value);
});
test('extracts valid email addresses only, not URLs or malformed addresses', () => {
  assert.deepEqual(extractEmails('https://clinic.com info@clinic.com info@@clinic.com user@bad..com'), ['info@clinic.com']);
});

test('filters Sentry telemetry and HTML scrape artefact addresses', () => {
  assert.deepEqual(extractEmails('<td><br>//605a7baede844d278b89dc95ae0a9123@sentry-next.wixpress.com</td> info@clinic.com'), ['info@clinic.com']);
  assert.equal(isValidEmail('//605a7baede844d278b89dc95ae0a9123@sentry-next.wixpress.com'), false);
  assert.equal(isValidEmail('605a7baede844d278b89dc95ae0a9123@sentry.io'), false);
});
