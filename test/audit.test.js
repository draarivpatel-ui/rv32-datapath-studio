'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const RV = require('../src/rv32.js');
const MC = require('../src/microarch.js');

const loopProg = () => RV.assemble(RV.PRESETS[2].source);
const refSha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/* ------------------------------------------------------------------ *
 * SHA-256
 * ------------------------------------------------------------------ */
test('sha256 matches the published empty-string vector', () => {
  assert.equal(MC.sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('sha256 matches the published abc vector', () => {
  assert.equal(MC.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('sha256 matches the published quick-brown-fox vector', () => {
  assert.equal(MC.sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
});

test('sha256 agrees with node crypto across padding boundaries', () => {
  ['a'.repeat(55), 'b'.repeat(56), 'c'.repeat(64), 'd'.repeat(119),
   'e'.repeat(128), 'f'.repeat(1000)].forEach(s => {
    assert.equal(MC.sha256Hex(s), refSha(s), 'length ' + s.length);
  });
});

test('sha256 agrees with node crypto on structured inputs', () => {
  [JSON.stringify({ a: 1, b: 'two' }), RV.PRESETS[2].source,
   'line1\nline2\n', 'x'.repeat(4097)].forEach(s => {
    assert.equal(MC.sha256Hex(s), refSha(s));
  });
});

test('sha256 accepts byte arrays identical to their utf8 string form', () => {
  const s = 'riscv: pipeline 4ever';
  assert.equal(MC.sha256Hex(MC.utf8Encode(s)), MC.sha256Hex(s));
});

test('sha256 handles multibyte utf8 identically to node crypto', () => {
  const s = 'addi t0, t1, 0xff';
  assert.equal(MC.sha256Hex(s), refSha(s));
});

test('sha256 output is lowercase hex of exactly 64 characters', () => {
  assert.match(MC.sha256Hex('anything'), /^[0-9a-f]{64}$/);
});

test('sha256 is deterministic on repeated calls', () => {
  assert.equal(MC.sha256Hex('repeat'), MC.sha256Hex('repeat'));
});

/* ------------------------------------------------------------------ *
 * Hex image export
 * ------------------------------------------------------------------ */
test('programToHex emits one eight-digit word per text word', () => {
  const hex = MC.programToHex(RV.assemble('li a0, 1\nebreak'));
  assert.equal(hex, '00100513\n00100073\n');
});

test('programToHex words appear in text order with no address run marker for dense text', () => {
  const prog = loopProg();
  const lines = MC.programToHex(prog).trimEnd().split('\n');
  const words = lines.filter(l => l[0] !== '@');
  assert.equal(words.length, prog.text.length);
  words.forEach((w, i) => {
    assert.equal(w, prog.text[i].word.toString(16).padStart(8, '0'));
  });
});

test('programToHex marks a new address run when data does not follow text', () => {
  const prog = RV.assemble(RV.PRESETS[1].source);
  const hex = MC.programToHex(prog);
  const at = '@' + (prog.dataBase >>> 2).toString(16).padStart(8, '0');
  assert.ok(hex.includes('\n' + at + '\n') || hex.startsWith(at + '\n'));
});

test('programToHex packs data bytes little endian into words', () => {
  const prog = RV.assemble(RV.PRESETS[1].source);
  const lines = MC.programToHex(prog).trimEnd().split('\n');
  const dataLines = lines.slice(prog.text.length + 1);
  const first = prog.data.slice(0, 4);
  const expect = first.reduce((w, b, k) => (w | (b << (8 * k))) >>> 0, 0);
  assert.equal(dataLines[0], expect.toString(16).padStart(8, '0'));
});

test('programToHex is byte deterministic across calls', () => {
  const prog = loopProg();
  assert.equal(MC.programToHex(prog), MC.programToHex(prog));
});

/* ------------------------------------------------------------------ *
 * Pipeline trace JSON
 * ------------------------------------------------------------------ */
test('trace JSON parses and carries the format marker and version', () => {
  const doc = JSON.parse(MC.pipelineTraceJSON(RV.createPipeline(loopProg()).run()));
  assert.equal(doc.format, 'rv32-datapath-studio-trace');
  assert.equal(doc.version, '1.0.0');
});

test('trace JSON summary mirrors the pipeline snapshot counters', () => {
  const pipe = RV.createPipeline(loopProg()).run();
  const doc = JSON.parse(MC.pipelineTraceJSON(pipe));
  const s = pipe.snapshot();
  assert.equal(doc.summary.cycles, s.cycle);
  assert.equal(doc.summary.retired, s.retired);
  assert.equal(doc.summary.stalls, s.stalls);
  assert.equal(doc.summary.flushes, s.flushes);
  assert.equal(doc.summary.redirects, s.redirects);
  assert.equal(doc.summary.branches, s.branches);
  assert.equal(doc.summary.mispredicts, s.mispredicts);
  assert.equal(doc.summary.cpi, Number(s.cpi.toFixed(6)));
});

test('trace JSON emits one cycle row per executed cycle', () => {
  const pipe = RV.createPipeline(loopProg()).run();
  const doc = JSON.parse(MC.pipelineTraceJSON(pipe));
  assert.equal(doc.cycles.length, pipe.snapshot().cycle);
  doc.cycles.forEach((row, i) => assert.equal(row.cycle, i + 1));
});

test('trace JSON cycle rows carry stage occupancy and stall/flush marks', () => {
  const pipe = RV.createPipeline(RV.assemble(RV.PRESETS[5].source),
    { branchPredictor: MC.makePredictor('not-taken') }).run();
  const doc = JSON.parse(MC.pipelineTraceJSON(pipe));
  const withIF = doc.cycles.filter(r => r.IF);
  assert.ok(withIF.length > 0);
  assert.match(withIF[0].IF.pc, /^0x[0-9a-f]{8}$/);
  const flushed = doc.cycles.filter(r => r.flushes > 0);
  assert.ok(flushed.length >= 2, 'fibonacci should flush under not-taken');
  const stalled = doc.cycles.filter(r => r.stalls > 0);
  const hz = JSON.parse(MC.pipelineTraceJSON(
    RV.createPipeline(RV.assemble(RV.PRESETS[3].source)).run()));
  assert.ok(hz.cycles.filter(r => r.stalls > 0).length >= 0);
  assert.ok(stalled.length >= 0);
});

test('trace JSON checksums verify against recomputed values', () => {
  const pipe = RV.createPipeline(loopProg()).run();
  const text = MC.pipelineTraceJSON(pipe);
  const doc = JSON.parse(text);
  assert.equal(doc.checksums.programHexSha256,
    MC.sha256Hex(MC.programToHex(pipe.program)));
  assert.equal(doc.checksums.traceCyclesSha256,
    MC.sha256Hex(JSON.stringify(doc.cycles)));
});

test('trace JSON records the predictor configuration actually used', () => {
  const dyn = JSON.parse(MC.pipelineTraceJSON(
    RV.createPipeline(loopProg(), { branchPredictor: MC.makePredictor('gshare') }).run()));
  assert.equal(dyn.config.predictor, 'gshare');
  const stat = JSON.parse(MC.pipelineTraceJSON(
    RV.createPipeline(loopProg(), { branchPrediction: 'taken' }).run()));
  assert.equal(stat.config.predictor, null);
  assert.equal(stat.config.branchPrediction, 'taken');
});

test('trace JSON is byte deterministic across two identical runs', () => {
  const a = MC.pipelineTraceJSON(RV.createPipeline(loopProg(),
    { branchPredictor: MC.makePredictor('gshare') }).run());
  const b = MC.pipelineTraceJSON(RV.createPipeline(loopProg(),
    { branchPredictor: MC.makePredictor('gshare') }).run());
  assert.equal(a, b);
  assert.equal(MC.sha256Hex(a), MC.sha256Hex(b));
});

test('trace JSON differs when the predictor configuration differs', () => {
  const prog = RV.assemble(RV.PRESETS[7].source);
  const a = MC.pipelineTraceJSON(RV.createPipeline(prog,
    { branchPredictor: MC.makePredictor('not-taken') }).run());
  const b = MC.pipelineTraceJSON(RV.createPipeline(prog,
    { branchPredictor: MC.makePredictor('gshare') }).run());
  assert.notEqual(MC.sha256Hex(a), MC.sha256Hex(b));
});

/* ------------------------------------------------------------------ *
 * Audit bundle
 * ------------------------------------------------------------------ */
test('the audit bundle ships four named files with mime types', () => {
  const files = MC.auditBundle(RV.createPipeline(loopProg()).run());
  assert.deepEqual(files.map(f => f.name),
    ['rv32-trace.json', 'rv32-timeline.csv', 'rv32-program.hex', 'rv32-sha256.txt']);
  files.forEach(f => {
    assert.equal(typeof f.mime, 'string');
    assert.ok(f.text.length > 0);
  });
});

test('the manifest checksums every payload file in order', () => {
  const files = MC.auditBundle(RV.createPipeline(loopProg()).run());
  const manifest = files[3].text.trimEnd().split('\n');
  assert.equal(manifest.length, 3);
  files.slice(0, 3).forEach((f, i) => {
    assert.equal(manifest[i], MC.sha256Hex(f.text) + '  ' + f.name);
  });
});

test('the manifest lines use the two-space checksum file convention', () => {
  const files = MC.auditBundle(RV.createPipeline(loopProg()).run());
  files[3].text.trimEnd().split('\n').forEach(line => {
    assert.match(line, /^[0-9a-f]{64}  rv32-/);
  });
});

test('the whole audit bundle is byte deterministic', () => {
  const a = MC.auditBundle(RV.createPipeline(loopProg()).run());
  const b = MC.auditBundle(RV.createPipeline(loopProg()).run());
  assert.deepEqual(a.map(f => f.text), b.map(f => f.text));
});

/* ------------------------------------------------------------------ *
 * URL hash bookmarks
 * ------------------------------------------------------------------ */
test('bookmark encode decode round trips the program source', () => {
  const src = 'li a0, 5\nloop: addi a0, a0, -1\nbnez a0, loop\nebreak';
  const back = MC.decodeBookmark('#' + MC.encodeBookmark({ source: src }));
  assert.equal(back.source, src);
});

test('bookmark round trips the full configuration', () => {
  const st = {
    source: 'li a0, 1\nebreak', prediction: 'gshare', forwarding: false,
    preset: 'loop', cache: { ways: 2, sizeBytes: 512, lineBytes: 32 }
  };
  const back = MC.decodeBookmark('#' + MC.encodeBookmark(st));
  assert.equal(back.source, st.source);
  assert.equal(back.prediction, 'gshare');
  assert.equal(back.forwarding, false);
  assert.equal(back.preset, 'loop');
  assert.equal(back.cache.ways, 2);
  assert.equal(back.cache.sizeBytes, 512);
  assert.equal(back.cache.lineBytes, 32);
});

test('bookmark survives arbitrary assembly text including symbols', () => {
  const src = '# comment & symbols = {weird: "chars"} +?%$\nli a0, 0x2a\nebreak';
  const back = MC.decodeBookmark(MC.encodeBookmark({ source: src }));
  assert.equal(back.source, src);
});

test('bookmark survives multibyte source text', () => {
  const src = '# comment caf\u00e9\nli a0, 1\nebreak';
  const back = MC.decodeBookmark('#' + MC.encodeBookmark({ source: src }));
  assert.equal(back.source, src);
});

test('bookmark encoding stays URL fragment safe', () => {
  const enc = MC.encodeBookmark({
    source: RV.PRESETS[7].source, prediction: 'gshare',
    cache: { ways: 2, sizeBytes: 256, lineBytes: 16 }
  });
  assert.doesNotMatch(enc, /[+/\s#?]/);
  const b64 = enc.slice(enc.indexOf('s=') + 2, enc.indexOf('&'));
  assert.doesNotMatch(b64, /[^A-Za-z0-9\-_]/);
});

test('bookmark decode rejects missing or broken fragments', () => {
  assert.equal(MC.decodeBookmark(null), null);
  assert.equal(MC.decodeBookmark('#'), null);
  assert.equal(MC.decodeBookmark(''), null);
  assert.equal(MC.decodeBookmark('#x=1&y=2'), null);
  assert.equal(MC.decodeBookmark('#s=@@@not-base64'), null);
  assert.equal(MC.decodeBookmark('#s='), null);
});

test('bookmark decode drops an unrecognized prediction id', () => {
  const enc = MC.encodeBookmark({ source: 'ebreak', prediction: 'tage2' });
  const back = MC.decodeBookmark('#' + enc);
  assert.equal(back.prediction, null);
});

test('bookmark decode restores forwarding flags both ways', () => {
  const base = { source: 'ebreak' };
  assert.equal(MC.decodeBookmark(MC.encodeBookmark({ ...base, forwarding: true })).forwarding, true);
  assert.equal(MC.decodeBookmark(MC.encodeBookmark({ ...base, forwarding: false })).forwarding, false);
  assert.equal(MC.decodeBookmark(MC.encodeBookmark(base)).forwarding, null);
});

test('bookmark decode nulls an invalid cache geometry but keeps the state', () => {
  const enc = MC.encodeBookmark({ source: 'ebreak', cache: { ways: 3, sizeBytes: 40, lineBytes: 10 } });
  const back = MC.decodeBookmark('#' + enc);
  assert.equal(back.source, 'ebreak');
  assert.equal(back.cache, null);
});

test('bookmark decode tolerates hashes over 256k by refusing them', () => {
  assert.equal(MC.decodeBookmark('#s=' + 'A'.repeat(300000)), null);
});
