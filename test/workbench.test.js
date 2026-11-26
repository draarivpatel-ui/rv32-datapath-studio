'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { boot } = require('../scripts/dom-harness.cjs');
const RV = require('../src/rv32.js');
const MC = require('../src/microarch.js');

const repo = path.join(__dirname, '..');
const app = options => boot(repo, options);
const click = (h, id) => h.get(id).click();
const event = (h, node, type, extra) => h.event(node, type, extra || {});
const rows = (h, id) => h.get(id).querySelectorAll('tr').length;

function runAll(h) {
  h.sandbox.RV32Studio.state.pipe.run();
  h.sandbox.RV32Studio.state.cpu.run();
}

/* ------------------------------------------------------------------ *
 * Self test battery (engine level)
 * ------------------------------------------------------------------ */
test('the self test battery reports a full pass across every category', () => {
  const out = MC.selfTests();
  assert.equal(out.total, 60);
  assert.equal(out.pass, 60);
  assert.equal(out.fail, 0);
});

test('every self test entry carries a name, a flag and a detail', () => {
  const out = MC.selfTests();
  const names = new Set();
  out.results.forEach(r => {
    assert.equal(typeof r.name, 'string');
    assert.equal(typeof r.ok, 'boolean');
    assert.equal(typeof r.detail, 'string');
    assert.ok(!names.has(r.name), 'duplicate check ' + r.name);
    names.add(r.name);
  });
});

test('the battery covers every preset under four static configurations and two dynamic', () => {
  const out = MC.selfTests();
  const eq = out.results.filter(r => r.name.startsWith('equivalence '));
  const dyn = out.results.filter(r => /^dynamic (bimodal|gshare) /.test(r.name));
  assert.equal(eq.length, RV.PRESETS.length * 4);
  assert.equal(dyn.length, RV.PRESETS.length * 2);
});

/* ------------------------------------------------------------------ *
 * New workbench controls exist and boot clean
 * ------------------------------------------------------------------ */
test('the page ships the new workbench controls and panels', () => {
  const h = app();
  assert.deepEqual(h.errors, []);
  ['exportBundleBtn', 'bookmarkBtn', 'selftestBtn', 'bookmarkOut',
   'selftestResult', 'selftestList', 'predBadge', 'predBody', 'siteBody',
   'predState', 'cacheBadge', 'cacheWaySel', 'cacheSizeSel', 'cacheLineSel',
   'cacheCompareBody', 'cacheTraceBody', 'cacheLinesBody', 'cacheBreakdown',
   'cacheStatAccess', 'cacheStatHit', 'cacheStatMiss', 'cacheStatRate',
   'cacheStatAmat', 'cacheStatStall'].forEach(id => assert.ok(h.get(id), '#' + id));
});

test('seven export actions are offered including bundle, bookmark and self tests', () => {
  const h = app();
  const actions = h.document.querySelectorAll('.export-actions .btn');
  assert.equal(actions.length, 7);
});

test('the predictor select offers both static modes and both dynamic predictors', () => {
  const h = app();
  const options = h.get('predictSel').querySelectorAll('option');
  assert.deepEqual([...options].map(o => o.value),
    ['not-taken', 'taken', 'bimodal', 'gshare']);
});

/* ------------------------------------------------------------------ *
 * Predictor tournament panel
 * ------------------------------------------------------------------ */
test('the tournament table renders one row per predictor with metrics', () => {
  const h = app();
  assert.equal(rows(h, 'predBody'), 3);
  const first = h.get('predBody').querySelectorAll('tr')[0];
  assert.equal(first.querySelectorAll('td').length, 9);
  assert.match(first.querySelectorAll('td')[0].textContent, /not-taken/i);
});

test('the tournament badge names the winning predictor with its accuracy', () => {
  const h = app();
  const badge = h.get('predBadge').textContent;
  assert.match(badge, /wins/);
  assert.match(badge, /% accuracy/);
});

test('gshare wins the tournament on the predictor playground preset', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[7].click();
  assert.match(h.get('predBadge').textContent, /gshare wins/);
  const bestRow = h.document.querySelector('#predBody .best-row');
  assert.ok(bestRow);
  assert.match(bestRow.querySelectorAll('td')[0].textContent, /GShare/i);
});

test('the branch site table lists per-site resolves and mispredicts', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[2].click(); // loop preset
  assert.ok(rows(h, 'siteBody') >= 1);
  const cells = h.get('siteBody').querySelectorAll('tr')[0].querySelectorAll('td');
  assert.match(cells[0].textContent, /^0x/);
  assert.match(cells[1].textContent, /bne|beq|blt|bge/);
});

test('the predictor state box shows the four saturating counter buckets', () => {
  const h = app();
  h.get('predictSel').value = 'bimodal';
  event(h, h.get('predictSel'), 'change');
  const bars = h.document.querySelectorAll('#predState .pht-row');
  assert.equal(bars.length, 4);
  const fills = h.document.querySelectorAll('#predState .pht-fill');
  assert.equal(fills.length, 4);
});

test('choosing gshare shows the global history register', () => {
  const h = app();
  h.get('predictSel').value = 'gshare';
  event(h, h.get('predictSel'), 'change');
  const ghr = h.document.querySelector('#predState .ghr-bits');
  assert.ok(ghr);
  assert.match(ghr.textContent, /^[01]{8}$/);
});

test('selecting a dynamic predictor drives the live pipeline', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[2].click(); // loop preset
  h.get('predictSel').value = 'bimodal';
  event(h, h.get('predictSel'), 'change');
  click(h, 'runBtn');
  const s = h.sandbox.RV32Studio.state.pipe.snapshot();
  assert.equal(s.predictor, 'bimodal');
  assert.equal(s.branches, 5);
  assert.equal(s.mispredicts, 1);
  assert.equal(s.cycle, 26);
});

test('the compare button still proves equivalence under a dynamic predictor', () => {
  const h = app();
  h.get('predictSel').value = 'gshare';
  event(h, h.get('predictSel'), 'change');
  click(h, 'compareBtn');
  assert.match(h.get('compareResult').textContent, /^MATCH/);
  assert.equal(h.get('compareResult').classList.contains('ok'), true);
});

/* ------------------------------------------------------------------ *
 * L1 cache panel
 * ------------------------------------------------------------------ */
test('the cache badge reports off until an organization is chosen', () => {
  const h = app();
  assert.equal(h.get('cacheBadge').textContent, 'off');
  assert.match(h.get('cacheBreakdown').textContent, /Cache off/);
  assert.equal(h.get('cacheStatAccess').textContent, '0');
});

test('the direct vs two way comparison table is always populated', () => {
  const h = app();
  assert.equal(rows(h, 'cacheCompareBody'), 2);
  const cells = h.get('cacheCompareBody').querySelectorAll('tr')[0].querySelectorAll('td');
  assert.match(cells[0].textContent, /direct mapped/);
});

test('enabling the cache traces every load and store of the running program', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[1].click(); // loadstore preset
  h.get('cacheWaySel').value = '1';
  event(h, h.get('cacheWaySel'), 'change');
  click(h, 'runBtn');
  assert.equal(h.get('cacheStatAccess').textContent, '4');
  assert.match(h.get('cacheBadge').textContent, /hit rate/);
  assert.match(h.get('cacheBreakdown').textContent, /compulsory/);
});

test('the cache trace table records recent accesses after a run', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[1].click();
  h.get('cacheWaySel').value = '2';
  event(h, h.get('cacheWaySel'), 'change');
  click(h, 'runBtn');
  assert.ok(rows(h, 'cacheTraceBody') >= 4);
  assert.match(h.get('cacheTraceHint').textContent, /line accesses/);
});

test('the line state table shows every set and way with validity bits', () => {
  const h = app();
  h.get('cacheWaySel').value = '1';
  h.get('cacheSizeSel').value = '64';
  event(h, h.get('cacheWaySel'), 'change');
  const c = h.sandbox.RV32Studio.state.cache;
  assert.equal(rows(h, 'cacheLinesBody'), c.config.sets * c.config.ways);
});

test('switching the cache size re-traces with the new geometry', () => {
  const h = app();
  h.get('cacheWaySel').value = '1';
  event(h, h.get('cacheWaySel'), 'change');
  h.get('cacheSizeSel').value = '128';
  event(h, h.get('cacheSizeSel'), 'change');
  const c = h.sandbox.RV32Studio.state.cache;
  assert.equal(c.config.sizeBytes, 128);
  assert.equal(c.stats().accesses, 0);
});

test('the cache panel works on the stepping path, not just run-all', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[1].click();
  h.get('cacheWaySel').value = '1';
  event(h, h.get('cacheWaySel'), 'change');
  for (let i = 0; i < 30; i++) click(h, 'stepBtn');
  assert.ok(Number(h.get('cacheStatAccess').textContent) >= 1);
});

/* ------------------------------------------------------------------ *
 * Exports, bookmark and self tests in the page
 * ------------------------------------------------------------------ */
test('the audit bundle button downloads four checksummed files', () => {
  const h = app();
  click(h, 'exportBundleBtn');
  const names = h.document.downloads.map(d => d.filename);
  assert.deepEqual(names,
    ['rv32-trace.json', 'rv32-timeline.csv', 'rv32-program.hex', 'rv32-sha256.txt']);
});

test('the bookmark button fills a shareable link and updates the hash', () => {
  const h = app({
    beforeBoot: ({ sandbox }) => {
      sandbox.location = { hash: '', href: 'https://aariv.me/rv32-datapath-studio/' };
      sandbox.history = { replaceState(a, b, url) { sandbox.location.hash = url.slice(1) ? url : ''; sandbox.location.hash = url.startsWith('#') ? url : url; } };
    }
  });
  click(h, 'bookmarkBtn');
  const link = h.get('bookmarkOut').value;
  assert.match(link, /#s=/);
  const decoded = MC.decodeBookmark(link.slice(link.indexOf('#')));
  assert.equal(decoded.source, h.get('asmSource').value);
});

test('a bookmarked program restores from the URL hash on boot', () => {
  const source = 'li a1, 42\nebreak';
  const enc = MC.encodeBookmark({
    source, prediction: 'gshare', forwarding: false,
    cache: { ways: 2, sizeBytes: 256, lineBytes: 16 }
  });
  const h = app({
    beforeBoot: ({ sandbox }) => {
      sandbox.location = { hash: '#' + enc, href: 'https://aariv.me/rv32-datapath-studio/#' + enc };
      sandbox.history = { replaceState() {} };
    }
  });
  assert.equal(h.get('asmSource').value, source);
  assert.equal(h.get('predictSel').value, 'gshare');
  assert.equal(h.get('forwardingChk').checked, false);
  assert.equal(h.get('cacheWaySel').value, '2');
  assert.equal(h.get('asmStatus').textContent, 'Assembled');
});

test('a page without a hash boots the first preset as before', () => {
  const h = app();
  assert.match(h.get('asmSource').value, /li   t0, 7/);
});

test('the self tests button runs the battery and reports a full pass', () => {
  const h = app();
  click(h, 'selftestBtn');
  assert.match(h.get('selftestResult').textContent, /^60\/60 checks passed/);
  assert.equal(h.get('selftestResult').classList.contains('ok'), true);
  assert.equal(h.document.querySelectorAll('#selftestList .st-row').length, 60);
  assert.equal(h.document.querySelectorAll('#selftestList .st-row.bad').length, 0);
});

test('the new panels keep the page keyboard and layout invariants intact', () => {
  const h = app();
  assert.equal(h.document.querySelectorAll('.panel.predictor-panel').length, 1);
  assert.equal(h.document.querySelectorAll('.panel.cache-panel').length, 1);
  assert.ok(h.sandbox.RV32Studio.runSelfTests);
  assert.ok(h.sandbox.RV32Studio.writeBookmark);
});
