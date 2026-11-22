'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const RV = require('../src/rv32.js');
const MC = require('../src/microarch.js');

const ld = (addr, w) => ({ addr, kind: 'load', width: w === undefined ? 4 : w });
const st = (addr, w) => ({ addr, kind: 'store', width: w === undefined ? 4 : w });
const PING = (() => {
  const t = [];
  for (let i = 0; i < 8; i++) { t.push(ld(0x1000)); t.push(ld(0x1080)); }
  return t;
})();

/* ------------------------------------------------------------------ *
 * Geometry and validation
 * ------------------------------------------------------------------ */
test('the default cache is 256 B direct mapped with sixteen 16 B sets', () => {
  const c = MC.createDataCache();
  assert.equal(c.config.ways, 1);
  assert.equal(c.config.sizeBytes, 256);
  assert.equal(c.config.lineBytes, 16);
  assert.equal(c.config.sets, 16);
  assert.equal(c.config.lines, 16);
  assert.equal(c.config.label, 'direct mapped');
});

test('associativity halves the set count and changes the label', () => {
  const c = MC.createDataCache({ ways: 2, sizeBytes: 256, lineBytes: 16 });
  assert.equal(c.config.sets, 8);
  assert.equal(c.config.lines, 16);
  assert.equal(c.config.label, '2 way set associative');
});

test('cache geometry is validated strictly', () => {
  assert.throws(() => MC.createDataCache({ sizeBytes: 48 }), /power of two/);
  assert.throws(() => MC.createDataCache({ sizeBytes: 16 }), />= 32/);
  assert.throws(() => MC.createDataCache({ lineBytes: 12 }), /power of two/);
  assert.throws(() => MC.createDataCache({ sizeBytes: 64, lineBytes: 128 }), /size/);
  assert.throws(() => MC.createDataCache({ ways: 3 }), /associativity/);
});

test('four way associativity is accepted and geometry stays sane', () => {
  const c = MC.createDataCache({ ways: 4, sizeBytes: 128, lineBytes: 16 });
  assert.equal(c.config.sets, 2);
  assert.equal(c.config.ways, 4);
});

test('hit and miss costs are configurable', () => {
  const c = MC.createDataCache({ hitCycles: 2, missCycles: 30 });
  assert.equal(c.stats().hitCycles, 2);
  assert.equal(c.stats().missCycles, 30);
});

/* ------------------------------------------------------------------ *
 * Access behavior
 * ------------------------------------------------------------------ */
test('a cold access is a compulsory miss, the next same-line access hits', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const a = c.access(0x1000, 'load', 4);
  assert.equal(a.hit, false);
  assert.equal(a.missType, 'compulsory');
  const b = c.access(0x1008, 'load', 4);
  assert.equal(b.hit, true);
  assert.equal(b.missType, null);
});

test('accesses and kinds are counted separately', () => {
  const c = MC.createDataCache();
  c.access(0x1000, 'load', 4);
  c.access(0x1000, 'store', 4);
  c.access(0x1010, 'load', 2);
  const s = c.stats();
  assert.equal(s.accesses, 3);
  assert.equal(s.loads, 2);
  assert.equal(s.stores, 1);
  assert.equal(s.hits, 1);
  assert.equal(s.misses, 2);
});

test('a store marks its line dirty and eviction counts it', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  c.access(0x1000, 'store', 4);
  c.access(0x1080, 'load', 4); // same set, evicts the dirty line
  const s = c.stats();
  assert.equal(s.evictions, 1);
  assert.equal(s.dirtyEvictions, 1);
  const snap = c.snapshot();
  assert.equal(snap[0].ways[0].valid, true);
  assert.equal(snap[0].ways[0].dirty, false);
});

test('loads leave the resident line clean', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  c.access(0x1000, 'load', 4);
  assert.equal(c.snapshot()[0].ways[0].dirty, false);
});

test('AMAT, hit rate and stall cycles follow the textbook formulas', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16, hitCycles: 1, missCycles: 12 });
  c.access(0x1000, 'load', 4);
  c.access(0x1000, 'load', 4);
  const s = c.stats();
  assert.equal(s.hitRate, 0.5);
  assert.equal(s.missRate, 0.5);
  assert.equal(s.amat, 7);
  assert.equal(s.extraCycles, 12);
});

test('a zero-access cache reports a clean zeroed summary', () => {
  const s = MC.createDataCache().stats();
  assert.equal(s.accesses, 0);
  assert.equal(s.hitRate, 0);
  assert.equal(s.amat, 1);
  assert.equal(s.extraCycles, 0);
});

/* ------------------------------------------------------------------ *
 * 3C classification and LRU
 * ------------------------------------------------------------------ */
test('direct mapped ping pong produces only compulsory then conflict misses', () => {
  const c = MC.simulateCache({ ways: 1, sizeBytes: 64, lineBytes: 16 }, PING);
  const s = c.stats();
  assert.equal(s.accesses, 16);
  assert.equal(s.compulsory, 2);
  assert.equal(s.conflict, 14);
  assert.equal(s.capacity, 0);
  assert.equal(s.hits, 0);
});

test('two way associativity turns the same ping pong into hits', () => {
  const c = MC.simulateCache({ ways: 2, sizeBytes: 64, lineBytes: 16 }, PING);
  const s = c.stats();
  assert.equal(s.compulsory, 2);
  assert.equal(s.conflict, 0);
  assert.equal(s.capacity, 0);
  assert.equal(s.hits, 14);
});

test('LRU evicts the least recently used way, not the newest', () => {
  const c = MC.createDataCache({ ways: 2, sizeBytes: 64, lineBytes: 16 });
  c.access(0x1000, 'load', 4); // set 0 way 0, tag 0x80
  c.access(0x1080, 'load', 4); // set 0 way 1, tag 0x84
  c.access(0x1000, 'load', 4); // hit on way 0, refreshes it
  c.access(0x1100, 'load', 4); // miss: must evict way 1 (tag 0x84)
  const set = c.snapshot()[0];
  assert.equal(set.ways[0].tag, 0x80);
  assert.equal(set.ways[1].tag, 0x88);
  const s = c.stats();
  assert.equal(s.evictions, 1);
});

test('capacity misses need more lines than the cache holds', () => {
  const trace = [];
  for (let round = 0; round < 3; round++) {
    for (let b = 0; b < 8; b++) trace.push(ld(0x1000 + b * 16));
  }
  const c = MC.simulateCache({ ways: 1, sizeBytes: 64, lineBytes: 16 }, trace);
  const s = c.stats();
  assert.equal(s.compulsory, 8);
  assert.equal(s.capacity, 16);
  assert.equal(s.conflict, 0);
  assert.equal(s.hits, 0);
});

test('four way associativity also eliminates the ping pong', () => {
  const c = MC.simulateCache({ ways: 4, sizeBytes: 64, lineBytes: 16 }, PING);
  assert.equal(c.stats().hits, 14);
  assert.equal(c.stats().conflict, 0);
});

test('stores and loads classify identically through the shadow cache', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  c.access(0x1000, 'store', 4);
  c.access(0x1080, 'load', 4);
  c.access(0x1000, 'store', 4);
  const s = c.stats();
  assert.equal(s.compulsory, 2);
  assert.equal(s.conflict, 1);
});

/* ------------------------------------------------------------------ *
 * Spans, widths and records
 * ------------------------------------------------------------------ */
test('a word spanning two lines touches both lines', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const r = c.access(0x100e, 'load', 4); // bytes 14..17 across lines 0x100 and 0x101
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].block, 0x100);
  assert.equal(r.lines[1].block, 0x101);
  assert.equal(r.hit, false);
});

test('a halfword inside one line touches exactly one', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const r = c.access(0x100e, 'load', 2); // bytes 14..15
  assert.equal(r.lines.length, 1);
});

test('byte and halfword widths ride through the record', () => {
  const c = MC.createDataCache();
  const r = c.access(0x1001, 'store', 1);
  assert.equal(r.width, 1);
  assert.equal(r.kind, 'store');
});

test('each log entry records set, way, outcome and classification', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  c.access(0x1000, 'load', 4);
  c.access(0x1000, 'load', 4);
  assert.equal(c.log.length, 2);
  const e = c.log[0];
  assert.equal(e.hit, false);
  assert.equal(e.missType, 'compulsory');
  assert.equal(e.set, 0);
  assert.equal(e.way, 0);
  assert.equal(c.log[1].hit, true);
});

test('the access log is capped so long runs stay bounded', () => {
  const c = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  for (let i = 0; i < 1100; i++) c.access(i * 16, 'load', 4);
  assert.equal(c.log.length, 1024);
  assert.equal(c.stats().accesses, 1100);
});

test('snapshot reports every way with validity, tag, dirty and base address', () => {
  const c = MC.createDataCache({ ways: 2, sizeBytes: 64, lineBytes: 16 });
  c.access(0x1000, 'store', 4);
  const snap = c.snapshot();
  assert.equal(snap.length, 2);
  const way = snap[0].ways[0];
  assert.equal(way.valid, true);
  assert.equal(way.dirty, true);
  assert.equal(way.tag, 0x80);
  assert.equal(way.base, 0x1000);
  assert.equal(snap[0].ways[1].valid, false);
  assert.equal(snap[0].ways[1].base, null);
});

/* ------------------------------------------------------------------ *
 * Program tracing and simulators
 * ------------------------------------------------------------------ */
test('memTrace collects every load and store the program performs', () => {
  const t = MC.memTrace(RV.assemble(RV.PRESETS[1].source));
  assert.equal(t.length, 4);
  assert.equal(t.filter(x => x.kind === 'load').length, 3);
  assert.equal(t.filter(x => x.kind === 'store').length, 1);
});

test('memTrace reports nothing for a pure arithmetic program', () => {
  const t = MC.memTrace(RV.assemble(RV.PRESETS[0].source));
  assert.equal(t.length, 0);
});

test('simulateCache replays a trace into a fresh cache', () => {
  const prog = RV.assemble(RV.PRESETS[1].source);
  const c = MC.simulateCache({ sizeBytes: 64, lineBytes: 16 }, MC.memTrace(prog));
  const s = c.stats();
  assert.equal(s.accesses, 4);
  assert.equal(s.hits, 2);
  assert.equal(s.compulsory, 2);
});

test('compareCaches scores each configuration on the same trace', () => {
  const rows = MC.compareCaches([
    { ways: 1, sizeBytes: 64, lineBytes: 16 },
    { ways: 2, sizeBytes: 64, lineBytes: 16 }
  ], PING);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].stats.conflict, 14);
  assert.equal(rows[1].stats.conflict, 0);
  assert.ok(rows[1].stats.hitRate > rows[0].stats.hitRate);
});

/* ------------------------------------------------------------------ *
 * Engine instrumentation: cache sees what the machines touch
 * ------------------------------------------------------------------ */
test('the functional CPU feeds its data cache on every load and store', () => {
  const prog = RV.assemble(RV.PRESETS[1].source);
  const cache = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const cpu = RV.createCPU(prog, { dataCache: cache });
  cpu.run();
  const s = cache.stats();
  assert.equal(s.accesses, 4);
  assert.equal(s.loads, 3);
  assert.equal(s.stores, 1);
});

test('the pipeline feeds the same cache once per committed memory access', () => {
  const prog = RV.assemble(RV.PRESETS[1].source);
  const cache = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const p = RV.createPipeline(prog, { dataCache: cache });
  p.run();
  const s = cache.stats();
  assert.equal(s.accesses, 4);
  assert.equal(s.loads, 3);
  assert.equal(s.stores, 1);
});

test('cache events ride on the pipeline records as structured results', () => {
  const prog = RV.assemble(RV.PRESETS[1].source);
  const cache = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const p = RV.createPipeline(prog, { dataCache: cache });
  p.run();
  const memEvents = p.timeline.filter(r => r.MEM && r.MEM.memAccess);
  assert.ok(memEvents.length >= 2);
  const rec = memEvents[0].MEM.memAccess.cache;
  assert.ok(rec);
  assert.equal(typeof rec.hit, 'boolean');
  assert.ok(Array.isArray(rec.lines));
});

test('squashed loads do not access the cache', () => {
  // a load younger than a mispredicted branch is flushed before MEM
  const src = [
    'li t0, 1',
    'bnez t0, skip',   // predicts not taken, resolves taken
    'lw t1, 0(sp)',    // squashed before MEM
    'skip:',
    'lw t2, 0(sp)',
    'ebreak'
  ].join('\n');
  const cache = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const p = RV.createPipeline(RV.assemble(src),
    { dataCache: cache, branchPrediction: 'not-taken' });
  p.run();
  assert.equal(p.flushes, 2);
  assert.equal(cache.stats().accesses, 1);
});

test('the cache never changes architectural results', () => {
  const prog = RV.assemble(RV.PRESETS[6].source);
  const cpu = RV.createCPU(prog).run();
  const cache = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  const pipe = RV.createPipeline(prog, { dataCache: cache }).run();
  for (let r = 0; r < 32; r++) assert.equal(pipe.regs[r], cpu.regs[r], 'x' + r);
  assert.equal(JSON.stringify(pipe.snapshot().data),
    JSON.stringify(cpu.snapshot().data));
  assert.ok(cache.stats().accesses > 0);
});

test('the misaligned preset exercises byte, half and word spans', () => {
  const prog = RV.assemble(RV.PRESETS[6].source);
  const cache = MC.createDataCache({ sizeBytes: 64, lineBytes: 16 });
  RV.createCPU(prog, { dataCache: cache }).run();
  const s = cache.stats();
  assert.equal(s.accesses, 6);
  assert.equal(s.hits, 5);
  assert.equal(s.compulsory, 1);
});
