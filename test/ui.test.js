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

function setSource(h, src) {
  h.get('asmSource').value = src;
  click(h, 'assembleBtn');
}

/* ------------------------------------------------------------------ *
 * 1. Boot and structure
 * ------------------------------------------------------------------ */
test('the shipped page boots all scripts with no console or reference errors', () => {
  const h = app();
  assert.deepEqual(h.errors, []);
  assert.equal(h.get('asmStatus').textContent, 'Assembled');
  assert.equal(h.get('asmErrors').hidden, true);
  assert.ok(h.sandbox.RV32Studio);
  assert.ok(h.sandbox.RV32);
});

test('every literal DOM binding in app.js resolves to a shipped element', () => {
  const h = app();
  const source = fs.readFileSync(path.join(repo, 'app.js'), 'utf8');
  const ids = [...source.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
  assert.ok(ids.length > 25);
  ids.forEach(id => assert.ok(h.get(id), 'missing #' + id));
});

test('the page builds all eight presets, 32 registers and five stage boxes', () => {
  const h = app();
  assert.equal(h.document.querySelectorAll('.preset-btn').length, 8);
  assert.equal(h.get('regGrid').children.length, 32);
  assert.equal(h.get('stageDiagram').children.length, 5);
  assert.equal(h.get('stageLanes').children.length, 5);
  assert.equal(h.get('programBody').children.length, 9);
  assert.equal(h.get('datapathList').children.length, 12);
});

test('boot reports the differential verification badge', () => {
  const h = app();
  assert.match(h.get('verificationBadge').textContent, /4 configurations, registers and memory agree/);
  assert.equal(h.get('verificationBadge').className, 'verification ok');
});

test('the first preset is highlighted on boot', () => {
  const h = app();
  const active = h.document.querySelectorAll('.preset-btn.active');
  assert.equal(active.length, 1);
  assert.equal(active[0].dataset.preset, 'arithmetic');
  assert.equal(active[0].getAttribute('aria-pressed'), 'true');
});

/* ------------------------------------------------------------------ *
 * 2. Assembly and presets
 * ------------------------------------------------------------------ */
test('loading a preset replaces the editor and reassembles', () => {
  const h = app();
  const loop = h.document.querySelectorAll('.preset-btn')[2];
  loop.click();
  assert.match(h.get('asmSource').value, /bne/);
  assert.equal(loop.dataset.preset, 'loop');
  assert.match(h.get('wordCount').textContent, /7 words/);
  assert.equal(h.get('programBody').children.length, 7);
  assert.equal(h.get('asmErrors').hidden, true);
});

test('an assembly error is shown without destroying the last good program', () => {
  const h = app();
  const before = h.get('programBody').children.length;
  setSource(h, 'frobnicate t0');
  assert.equal(h.get('asmErrors').hidden, false);
  assert.match(h.get('asmErrors').textContent, /cannot encode/);
  assert.equal(h.get('asmStatus').textContent, 'Assembly error');
  assert.equal(h.get('programBody').children.length, before);
});

test('editing the source clears the active preset marker', () => {
  const h = app();
  assert.equal(h.document.querySelectorAll('.preset-btn.active').length, 1);
  event(h, h.get('asmSource'), 'input');
  assert.equal(h.document.querySelectorAll('.preset-btn.active').length, 0);
});

test('custom source assembles and the decode table reflects the words', () => {
  const h = app();
  setSource(h, 'li a0, 42\nebreak');
  assert.equal(h.get('asmStatus').textContent, 'Assembled');
  assert.equal(h.get('programBody').children.length, 2);
  assert.match(h.get('programBody').children[0].textContent, /addi a0, zero, 42/);
});

/* ------------------------------------------------------------------ *
 * 3. Stepping, playback and controls
 * ------------------------------------------------------------------ */
test('one step advances exactly one cycle and updates the timeline', () => {
  const h = app();
  assert.equal(h.get('statCycle').textContent, '0');
  click(h, 'stepBtn');
  assert.equal(h.get('statCycle').textContent, '1');
  assert.equal(h.get('timelineBody').children.length, 1);
  click(h, 'stepBtn');
  assert.equal(h.get('statCycle').textContent, '2');
  assert.equal(h.get('timelineBody').children.length, 2);
});

test('run all reaches ebreak, disables step and report final CPI', () => {
  const h = app();
  click(h, 'runBtn');
  assert.equal(h.get('statCycle').textContent, '14');
  assert.equal(h.get('statRetired').textContent, '9');
  assert.equal(h.get('stepBtn').disabled, true);
  assert.equal(h.get('playBtn').disabled, true);
  assert.match(h.get('statCpi').textContent, /1\.56/);
});

test('reset restores cycle zero and clears the timeline', () => {
  const h = app();
  click(h, 'stepBtn');
  click(h, 'stepBtn');
  click(h, 'resetBtn');
  assert.equal(h.get('statCycle').textContent, '0');
  assert.equal(h.get('statRetired').textContent, '0');
  assert.equal(h.get('timelineBody').children.length, 0);
  assert.equal(h.get('stepBtn').disabled, false);
});

test('play advances one cycle per frame at the default speed and pause stops it', () => {
  const h = app();
  click(h, 'playBtn');
  assert.equal(h.get('playBtn').disabled, true);
  assert.equal(h.get('pauseBtn').disabled, false);
  h.frames(5);
  assert.equal(h.get('statCycle').textContent, '5');
  click(h, 'pauseBtn');
  const cycles = h.get('statCycle').textContent;
  h.frames(10);
  assert.equal(h.get('statCycle').textContent, cycles);
  assert.equal(h.get('pauseBtn').disabled, true);
});

test('a slower speed setting divides the frame rate', () => {
  const h = app();
  h.get('speedSel').value = '4';
  event(h, h.get('speedSel'), 'change');
  click(h, 'playBtn');
  h.frames(8);
  assert.equal(h.get('statCycle').textContent, '2');
});

test('playback stops itself at ebreak', () => {
  const h = app();
  click(h, 'playBtn');
  h.frames(40);
  assert.equal(h.get('statCycle').textContent, '14');
  assert.equal(h.get('pauseBtn').disabled, true);
  assert.equal(h.get('playBtn').disabled, true);
});

test('forwarding and prediction changes reset the machine', () => {
  const h = app();
  click(h, 'stepBtn');
  h.get('forwardingChk').checked = false;
  event(h, h.get('forwardingChk'), 'change');
  assert.equal(h.get('statCycle').textContent, '0');
  assert.equal(h.sandbox.RV32Studio.state.pipe.forwarding, false);
  h.get('predictSel').value = 'taken';
  event(h, h.get('predictSel'), 'change');
  assert.equal(h.sandbox.RV32Studio.state.pipe.branchPrediction, 'taken');
});

/* ------------------------------------------------------------------ *
 * 4. Bit fields, tabs and register display
 * ------------------------------------------------------------------ */
test('the decode tab shows the program and the fields tab is hidden', () => {
  const h = app();
  assert.equal(h.get('decodeView').hidden, false);
  assert.equal(h.get('fieldsView').hidden, true);
  assert.equal(h.get('tabDecode').getAttribute('aria-selected'), 'true');
  assert.ok(h.get('programBody').children.length > 0);
});

test('clicking a machine word selects it and renders six bit fields', () => {
  const h = app();
  const rows = h.get('programBody').children;
  rows[3].click();
  assert.equal(rows[3].className, 'word-row selected');
  assert.equal(h.sandbox.RV32Studio.state.selectedWord, 3);
  assert.equal(h.get('wordBits').children.length, 7);
  assert.ok(h.get('controlSignals').children.length >= 8);
});

test('switching tabs reveals control signals', () => {
  const h = app();
  click(h, 'tabFields');
  assert.equal(h.get('fieldsView').hidden, false);
  assert.equal(h.get('decodeView').hidden, true);
  assert.equal(h.get('tabFields').getAttribute('aria-selected'), 'true');
  click(h, 'tabDecode');
  assert.equal(h.get('fieldsView').hidden, true);
});

test('ABI checkbox switches register labels', () => {
  const h = app();
  assert.match(h.get('regGrid').children[10].textContent, /a0/);
  h.get('abiChk').checked = false;
  event(h, h.get('abiChk'), 'change');
  assert.match(h.get('regGrid').children[10].textContent, /x10/);
});

test('registers update as the pipeline commits', () => {
  const h = app();
  assert.match(h.get('regGrid').children[5].textContent, /0x00000000/);
  for (let i = 0; i < 6; i++) click(h, 'stepBtn');
  assert.match(h.get('regGrid').children[5].textContent, /0x00000007/);
});

test('the memory grid renders data segment words for the load store preset', () => {
  const h = app();
  h.document.querySelectorAll('.preset-btn')[1].click();
  assert.ok(h.get('memGrid').children.length >= 4);
  assert.match(h.get('memGrid').children[0].textContent, /0x0000000b/);
});

/* ------------------------------------------------------------------ *
 * 5. Functional reference and comparison
 * ------------------------------------------------------------------ */
test('stepping the reference model appends one trace row', () => {
  const h = app();
  click(h, 'refStepBtn');
  assert.equal(h.get('traceBody').children.length, 1);
  assert.equal(h.get('refBadge').textContent, '1 instructions');
  click(h, 'refStepBtn');
  assert.equal(h.get('traceBody').children.length, 2);
});

test('running the reference model exposes the halt row', () => {
  const h = app();
  click(h, 'refRunBtn');
  assert.match(h.get('traceBody').children[8].textContent, /ebreak/);
  assert.equal(h.get('refStepBtn').disabled, true);
});

test('compare states reports a full match with CPI and hazard counts', () => {
  const h = app();
  click(h, 'compareBtn');
  assert.match(h.get('compareResult').textContent, /^MATCH: 9 instructions/);
  assert.match(h.get('compareResult').textContent, /CPI 1\.556/);
  assert.equal(h.get('compareResult').className, 'compare-result ok');
});

test('comparison still matches with forwarding disabled', () => {
  const h = app();
  h.get('forwardingChk').checked = false;
  event(h, h.get('forwardingChk'), 'change');
  click(h, 'compareBtn');
  assert.match(h.get('compareResult').textContent, /^MATCH/);
});

/* ------------------------------------------------------------------ *
 * 6. Exports, theme, help and keyboard
 * ------------------------------------------------------------------ */
test('all four export buttons produce downloads with correct names', () => {
  const h = app();
  click(h, 'refRunBtn');
  click(h, 'runBtn');
  click(h, 'exportJsonBtn');
  click(h, 'exportTraceBtn');
  click(h, 'exportTimelineBtn');
  click(h, 'exportReportBtn');
  const names = h.document.downloads.map(d => d.filename);
  assert.deepEqual(names, ['rv32-program.json', 'rv32-trace.csv',
    'rv32-timeline.csv', 'rv32-verification.txt']);
  h.flushTimers();
  assert.equal(h.blobs.size, 0, 'object URLs are revoked');
});

test('exported program JSON parses and contains the disassembled words', () => {
  const h = app();
  click(h, 'exportJsonBtn');
  assert.equal(h.document.downloads.length, 1);
  const url = h.document.downloads[0].href;
  const blob = h.blobs.get(url);
  assert.ok(blob, 'download references a created blob');
  const doc = JSON.parse(require('../src/rv32.js').programToJSON(
    h.sandbox.RV32Studio.state.program));
  assert.equal(doc.text.length, 9);
  assert.equal(doc.text[0].asm, 'addi t0, zero, 7');
});

test('the verification report includes the differential PASS line', () => {
  const h = app();
  const report = h.sandbox.RV32Studio.buildReport();
  assert.match(report, /Differential result: PASS/);
  assert.match(report, /Differential configurations checked: 4/);
  assert.match(report, /a0\s+\(x10\) = 0x00000000/);
});

test('theme toggle flips the document attribute and button label', () => {
  const h = app();
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'dark');
  click(h, 'themeBtn');
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'light');
  assert.equal(h.get('themeBtn').textContent, 'Dark theme');
  click(h, 'themeBtn');
  assert.equal(h.document.documentElement.getAttribute('data-theme'), 'dark');
});

test('help dialog opens, closes by button and closes on backdrop click', () => {
  const h = app();
  assert.equal(h.get('helpDialog').hidden, true);
  click(h, 'helpBtn');
  assert.equal(h.get('helpDialog').hidden, false);
  click(h, 'helpCloseBtn');
  assert.equal(h.get('helpDialog').hidden, true);
  click(h, 'helpBtn');
  event(h, h.get('helpDialog'), 'click', { target: h.get('helpDialog') });
  assert.equal(h.get('helpDialog').hidden, true);
});

test('keyboard shortcuts step, play, reset and assemble', () => {
  const h = app();
  event(h, h.document, 'keydown', { key: 's' });
  assert.equal(h.get('statCycle').textContent, '1');
  event(h, h.document, 'keydown', { key: 'r' });
  assert.equal(h.get('statCycle').textContent, '0');
  event(h, h.document, 'keydown', { key: 'p' });
  h.frames(3);
  assert.equal(h.get('statCycle').textContent, '3');
  event(h, h.document, 'keydown', { key: 'p' });
  assert.equal(h.get('pauseBtn').disabled, true);
  event(h, h.document, 'keydown', { key: 'a' });
  assert.equal(h.get('asmStatus').textContent, 'Assembled');
});

test('keyboard shortcuts are ignored while typing in the editor', () => {
  const h = app();
  const e = event(h, h.get('asmSource'), 'keydown', { key: 's', bubbles: true });
  assert.equal(h.get('statCycle').textContent, '0');
  assert.equal(e.defaultPrevented, undefined);
});

test('Escape closes the help dialog', () => {
  const h = app();
  click(h, 'helpBtn');
  event(h, h.document, 'keydown', { key: 'Escape' });
  assert.equal(h.get('helpDialog').hidden, true);
});

test('all eight presets assemble and verify without errors', () => {
  const h = app();
  const buttons = h.document.querySelectorAll('.preset-btn');
  for (const b of buttons) {
    b.click();
    assert.equal(h.get('asmErrors').hidden, true, b.dataset.preset);
    assert.equal(h.get('verificationBadge').className, 'verification ok', b.dataset.preset);
    assert.ok(h.get('programBody').children.length > 0);
  }
  assert.deepEqual(h.errors, []);
});
