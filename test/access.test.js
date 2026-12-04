'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('../scripts/dom-harness.cjs');

const repo = path.join(__dirname, '..');
const app = options => boot(repo, options);
const click = (h, id) => h.get(id).click();
const event = (h, node, type, extra) => h.event(node, type, extra || {});

/* ------------------------------------------------------------------ *
 * 1. Security posture: CSP and offline behavior
 * ------------------------------------------------------------------ */
test('index.html ships a restrictive content security policy', () => {
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const m = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  assert.ok(m, 'CSP meta tag missing');
  const csp = m[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.ok(!/frame-ancestors/i.test(csp), 'frame-ancestors is ignored inside a meta CSP');
});

test('the app runs fully offline with no fetch or external asset', () => {
  const h = app();
  assert.deepEqual(h.errors, []);
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  assert.ok(!/src="https?:|href="https?:|url\(|@import|@font-face/.test(html));
  const icon = html.match(/<link\b[^>]*rel=["']icon["'][^>]*>/i);
  assert.ok(icon, 'explicit favicon missing');
  const href = icon[0].match(/href=["']([^"']+)["']/i);
  assert.ok(href, 'favicon href missing');
  const embedded = href[1].match(/^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/);
  assert.ok(embedded, 'favicon must be embedded as a data URL so no favicon request can 404');
  assert.ok(Buffer.from(embedded[1], 'base64').toString('utf8').includes('<svg'),
    'svg favicon data decodes to svg markup');
  const css = fs.readFileSync(path.join(repo, 'style.css'), 'utf8');
  assert.ok(!/@import|url\(/.test(css));
});

test('user source never becomes HTML: injected markup stays inert text', () => {
  const h = app();
  h.get('asmSource').value = '<img src=x onerror=alert(1)>';
  click(h, 'assembleBtn');
  assert.equal(h.get('asmErrors').hidden, false);
  assert.ok(h.get('asmErrors').textContent.length > 0);
  assert.equal(h.document.querySelectorAll('img').length, 0);
});

/* ------------------------------------------------------------------ *
 * 2. WCAG 2.1.4: single key shortcuts can be turned off
 * ------------------------------------------------------------------ */
test('the shortcuts checkbox disables and reenables single key shortcuts', () => {
  const h = app();
  click(h, 'keysChk');
  assert.equal(h.sandbox.RV32Studio.state.shortcuts, false);
  event(h, h.document, 'keydown', { key: 's' });
  assert.equal(h.get('statCycle').textContent, '0');
  click(h, 'keysChk');
  assert.equal(h.sandbox.RV32Studio.state.shortcuts, true);
  event(h, h.document, 'keydown', { key: 's' });
  assert.equal(h.get('statCycle').textContent, '1');
});

test('the shortcuts preference persists to local storage', () => {
  const h = app();
  click(h, 'keysChk');
  const h2 = boot(repo, {
    beforeBoot: ({ sandbox }) => {
      const realGet = sandbox.localStorage.getItem;
      sandbox.localStorage.getItem = k => (k === 'rv32-keys' ? 'off' : realGet(k));
    }
  });
  assert.equal(h2.sandbox.RV32Studio.state.shortcuts, false);
  assert.equal(h2.get('keysChk').checked, false);
});

test('Escape still closes the help dialog when shortcuts are off', () => {
  const h = app();
  click(h, 'keysChk');
  click(h, 'helpBtn');
  assert.equal(h.get('helpDialog').hidden, false);
  event(h, h.document, 'keydown', { key: 'Escape' });
  assert.equal(h.get('helpDialog').hidden, true);
});

test('the hidden attribute beats display flex on the help dialog backdrop', () => {
  const css = fs.readFileSync(path.join(repo, 'style.css'), 'utf8');
  assert.match(css, /\.dialog-backdrop\[hidden\]\s*\{[^}]*display:\s*none/);
  const h = app();
  assert.equal(h.get('helpDialog').hidden, true, 'dialog must start hidden');
});

/* ------------------------------------------------------------------ *
 * 3. WCAG 2.4.7 and tab semantics
 * ------------------------------------------------------------------ */
test('interactive elements get a visible focus indicator rule', () => {
  const css = fs.readFileSync(path.join(repo, 'style.css'), 'utf8');
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  assert.match(css, /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
  assert.match(css, /@media\s+print\b[\s\S]*\.top-actions[\s\S]*display:\s*none/, 'print CSS must hide interactive header controls');
  assert.match(css, /\.check\s*\{[^}]*min-height:\s*28px/, 'checkbox labels must be WCAG-sized click targets');
  assert.match(css, /@media\s+print\b[\s\S]*overflow-x:\s*auto/, 'print tables must not widen the page');
  assert.match(css, /@media\s+print\b[\s\S]*:root\[data-theme="dark"\]/, 'print tokens must override the active theme');
  assert.match(css, /@media\s+print\b[\s\S]*textarea#asmSource\s*\{[^}]*font:\s*10px\/1\.3/, 'printed source must fit the preset program');
  assert.match(html, /<button\b(?=[^>]*id=["']judgeDemoBtn["'])(?=[^>]*type=["']button["'])[^>]*>/,
    'the 30s judge demo button stays type=button outside any form submission path');
  assert.match(html, /<div\b(?=[^>]*id=["']judgeProof["'])(?=[^>]*aria-live=["']polite["'])[^>]*>/,
    'the judge proof card stays aria-live polite');
  assert.match(css, /@media\s*\(max-width:\s*1100px\)\s*\{[\s\S]*?\.layout\s*\{\s*grid-template-columns:\s*1fr/,
    'mobile layout collapses to one grid track');
  assert.match(css, /\.panel\s*\{[\s\S]*?min-width:\s*0/,
    'panels can shrink inside narrow mobile tracks');
  assert.match(css, /\.timeline-wrap, \.table-scroll, \.trace-scroll \{ overflow-x:\s*auto; \}/,
    'wide pipeline tables stay inside horizontal scroll containers');
  assert.match(css, /textarea#asmSource\s*\{[\s\S]*?width:\s*100%/,
    'the source editor is constrained to its mobile panel');
});

test('tabs expose aria-controls wiring to their panels', () => {
  const h = app();
  assert.equal(h.get('tabDecode').getAttribute('aria-controls'), 'decodeView');
  assert.equal(h.get('tabFields').getAttribute('aria-controls'), 'fieldsView');
  const tablist = h.document.querySelector('[role="tablist"]');
  assert.ok(tablist.getAttribute('aria-label'));
});

test('arrow keys move between tabs and activate them', () => {
  const h = app();
  event(h, h.get('tabDecode'), 'keydown', { key: 'ArrowRight' });
  assert.equal(h.get('fieldsView').hidden, false);
  assert.equal(h.get('tabFields').getAttribute('aria-selected'), 'true');
  assert.equal(h.document.activeElement.id, 'tabFields');
  event(h, h.get('tabFields'), 'keydown', { key: 'ArrowRight' });
  assert.equal(h.get('decodeView').hidden, false);
  assert.equal(h.document.activeElement.id, 'tabDecode');
});

/* ------------------------------------------------------------------ *
 * 4. Verification caching
 * ------------------------------------------------------------------ */
test('the differential result is computed once per assembly and cached', () => {
  const h = app();
  const first = h.sandbox.RV32Studio.state.verifyResult;
  assert.ok(first && first.ok);
  for (let i = 0; i < 3; i++) click(h, 'stepBtn');
  assert.equal(h.sandbox.RV32Studio.state.verifyResult, first,
    'stepping must not recompute the whole verification');
  h.get('asmSource').value = 'li a0, 1\nebreak';
  click(h, 'assembleBtn');
  const second = h.sandbox.RV32Studio.state.verifyResult;
  assert.ok(second && second.ok);
  assert.notEqual(second, first);
});

test('the misaligned preset is offered and verifies', () => {
  const h = app();
  const buttons = [...h.document.querySelectorAll('.preset-btn')];
  assert.equal(buttons.length, 8);
  const mis = buttons.find(b => b.dataset.preset === 'misaligned');
  assert.ok(mis, 'misaligned preset button missing');
  mis.click();
  assert.equal(h.get('asmErrors').hidden, true);
  assert.equal(h.get('verificationBadge').className, 'verification ok');
  assert.match(h.get('asmSource').value, /lhu\s+t2, 1\(t0\)/);
});

test('misaligned preset final registers show little endian lanes', () => {
  const h = app();
  const buttons = [...h.document.querySelectorAll('.preset-btn')];
  buttons.find(b => b.dataset.preset === 'misaligned').click();
  click(h, 'runBtn');
  const cells = h.get('regGrid').children;
  assert.match(cells[7].textContent, /0x00003322/);
  assert.match(cells[28].textContent, /0x55443322/);
});

/* ------------------------------------------------------------------ *
 * 5. Error reporting quality
 * ------------------------------------------------------------------ */
test('assembly errors name the source line', () => {
  const h = app();
  h.get('asmSource').value = 'nop\nnop\nfrobnicate t0\nebreak';
  click(h, 'assembleBtn');
  assert.match(h.get('asmErrors').textContent, /line 3/);
});

test('a duplicate label surfaces a readable error in the UI', () => {
  const h = app();
  h.get('asmSource').value = 'top:\nnop\ntop:\nebreak';
  click(h, 'assembleBtn');
  assert.match(h.get('asmErrors').textContent, /duplicate label: top/);
});
