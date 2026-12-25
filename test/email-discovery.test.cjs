'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractEmails, candidateContactPaths, isPublicHttpUrl, isAllowedByRobots } = require('../src/email-discovery.cjs');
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

test('respects robots.txt disallow rules for the wildcard crawler', () => { assert.equal(isAllowedByRobots('User-agent: *\\nDisallow: /contact', '/contact'), false); assert.equal(isAllowedByRobots('User-agent: *\\nDisallow: /private', '/about'), true); });
