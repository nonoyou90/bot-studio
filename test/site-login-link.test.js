'use strict';
// A clinic owner who lands on the marketing page needs a visible way into the
// app. There was none: the header and the footer both pointed at nothing but
// marketing pages, so /inbox/login was reachable only by typing it.
const test = require('node:test');
const assert = require('node:assert');
const { siteShell } = require('../src/views/site');

const html = siteShell({ title: 'الرئيسية', body: '<p>x</p>', path: '/' });
const head = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
const foot = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));

test('the marketing header has a link to the clinic login', () => {
  assert.match(head, /href="\/inbox\/login"[^>]*>دخول</);
});

test('the marketing footer has a link to the clinic login', () => {
  assert.match(foot, /href="\/inbox\/login"[^>]*>دخول فريق العيادة</);
});

test('both links are in the rendered page, not only in one block', () => {
  const hits = html.match(/href="\/inbox\/login"/g) || [];
  assert.equal(hits.length, 2);
});
