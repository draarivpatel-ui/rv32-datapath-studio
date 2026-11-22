'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const RV = require('../src/rv32.js');
const MC = require('../src/microarch.js');

const BR = { isBranch: true, isJump: false, kind: 'beq' };
const JAL = { isBranch: false, isJump: true, kind: 'jal' };
const JALR = { isBranch: false, isJump: true, kind: 'jalr' };
const ALU = { isBranch: false, isJump: false, kind: 'alu' };

function drive(pred, pc, outcome) {
  const d = BR;
  const predTaken = pred.predict(pc, d);
  const ctx = pred._lastCtx;
  const miss = pred.update(pc, outcome, ctx, predTaken);
  return { predTaken, ctx, miss };
}
function sameArch(prog, opts) {
  const cpu = RV.createCPU(prog).run(5000);
  const pipe = RV.createPipeline(prog, opts).run(5000);
  const diffs = [];
  for (let r = 0; r < 32; r++) if (cpu.regs[r] !== pipe.regs[r]) diffs.push('x' + r);
  if (JSON.stringify(cpu.snapshot().data) !== JSON.stringify(pipe.snapshot().data)) diffs.push('data');
  if (cpu.retired !== pipe.retired) diffs.push('retired');
  return diffs;
}

/* ------------------------------------------------------------------ *
 * Construction and validation
 * ------------------------------------------------------------------ */
test('all four predictor ids build with names and the shared API', () => {
  ['not-taken', 'taken', 'bimodal', 'gshare'].forEach(id => {
    const p = MC.makePredictor(id);
    assert.equal(p.id, id);
    assert.equal(typeof p.name, 'string');
    assert.ok(p.name.length > 3);
    assert.equal(typeof p.predict, 'function');
    assert.equal(typeof p.update, 'function');
    assert.equal(typeof p.siteList, 'function');
  });
});

test('unknown predictor ids are rejected', () => {
  assert.throws(() => MC.makePredictor('tage'), /unknown predictor/);
  assert.throws(() => MC.makePredictor(''), /unknown predictor/);
});

test('bimodal validates its geometry', () => {
  assert.throws(() => MC.makePredictor('bimodal', { entries: 300 }), /power of two/);
  assert.throws(() => MC.makePredictor('bimodal', { entries: 2 }), />= 4/);
  assert.throws(() => MC.makePredictor('bimodal', { init: 4 }), /init/);
  assert.throws(() => MC.makePredictor('bimodal', { init: -1 }), /init/);
});

test('bimodal accepts custom table sizes and initial states', () => {
  const p = MC.makePredictor('bimodal', { entries: 1024, init: 0 });
  const s = p.state();
  assert.equal(s.entries, 1024);
  assert.equal(s.init, 0);
  assert.equal(s.table.length, 1024);
  assert.deepEqual(s.histogram, [1024, 0, 0, 0]);
});

test('gshare validates its geometry', () => {
  assert.throws(() => MC.makePredictor('gshare', { entries: 100 }), /power of two/);
  assert.throws(() => MC.makePredictor('gshare', { historyBits: 0 }), /history/);
  assert.throws(() => MC.makePredictor('gshare', { historyBits: 17 }), /history/);
  assert.throws(() => MC.makePredictor('gshare', { init: 5 }), /init/);
});

test('gshare accepts custom tables, history width and state shape', () => {
  const p = MC.makePredictor('gshare', { entries: 64, historyBits: 4, init: 3 });
  const s = p.state();
  assert.equal(s.kind, 'gshare');
  assert.equal(s.entries, 64);
  assert.equal(s.historyBits, 4);
  assert.equal(s.ghrBits.length, 4);
  assert.equal(s.table.length, 64);
});

test('static predictors expose no learned state', () => {
  assert.equal(MC.makePredictor('not-taken').state, null);
  assert.equal(MC.makePredictor('taken').state, null);
});

/* ------------------------------------------------------------------ *
 * Static predictors
 * ------------------------------------------------------------------ */
test('not-taken predicts every control transfer not taken', () => {
  const p = MC.makePredictor('not-taken');
  assert.equal(p.predict(0, BR), false);
  assert.equal(p.predict(0, JAL), false);
  assert.equal(p.predict(0, JALR), false);
  assert.equal(p.predict(0, ALU), false);
});

test('taken predicts branches and jal taken but never jalr', () => {
  const p = MC.makePredictor('taken');
  assert.equal(p.predict(0, BR), true);
  assert.equal(p.predict(0, JAL), true);
  assert.equal(p.predict(0, JALR), false);
  assert.equal(p.predict(0, ALU), false);
});

test('update scores a site even for static predictors', () => {
  const p = MC.makePredictor('not-taken');
  const t = p.predict(0x10, BR);
  p.update(0x10, true, undefined, t);
  assert.equal(p.resolves, 1);
  assert.equal(p.mispredicts, 1);
  const s = p.siteList()[0];
  assert.equal(s.pc, 0x10);
  assert.equal(s.resolves, 1);
  assert.equal(s.mispredicts, 1);
});

/* ------------------------------------------------------------------ *
 * Bimodal state machine
 * ------------------------------------------------------------------ */
test('bimodal defaults to weakly taken so a fresh branch predicts taken', () => {
  assert.equal(MC.makePredictor('bimodal').predict(0, BR), true);
});

test('bimodal init 0 starts strongly not taken', () => {
  const p = MC.makePredictor('bimodal', { init: 0 });
  assert.equal(p.predict(4, BR), false);
});

test('one not-taken resolve flips weakly taken to weakly not taken', () => {
  const p = MC.makePredictor('bimodal');
  const t = p.predict(0, BR);
  p.update(0, false, undefined, t);
  assert.equal(p.predict(0, BR), false);
});

test('two taken resolves recover the prediction through the hysteresis step', () => {
  const p = MC.makePredictor('bimodal', { init: 0 });
  const a = p.predict(0, BR);
  p.update(0, true, undefined, a);
  assert.equal(p.predict(0, BR), false);
  const b = p.predict(0, BR);
  p.update(0, true, undefined, b);
  assert.equal(p.predict(0, BR), true);
});

test('the saturating counter tops out at strongly taken', () => {
  const p = MC.makePredictor('bimodal', { entries: 16 });
  for (let i = 0; i < 8; i++) {
    const t = p.predict(0, BR);
    p.update(0, true, undefined, t);
  }
  const s = p.state();
  assert.equal(s.table[0], 3);
  assert.equal(s.histogram[3], 1);
  assert.equal(s.histogram[2], 15);
});

test('the saturating counter bottoms out at strongly not taken', () => {
  const p = MC.makePredictor('bimodal', { entries: 16 });
  for (let i = 0; i < 8; i++) {
    const t = p.predict(8, BR);
    p.update(8, false, undefined, t);
  }
  const s = p.state();
  assert.equal(s.table[2], 0);
});

test('adjacent branches use different table entries', () => {
  const p = MC.makePredictor('bimodal', { entries: 16, init: 0 });
  for (let i = 0; i < 4; i++) {
    const t = p.predict(0, BR);
    p.update(0, true, undefined, t);
  }
  assert.equal(p.predict(0, BR), true);
  assert.equal(p.predict(4, BR), false);
});

test('distant branches alias onto the same table entry', () => {
  const p = MC.makePredictor('bimodal', { entries: 4, init: 0 });
  for (let i = 0; i < 4; i++) {
    const t = p.predict(0, BR);
    p.update(0, true, undefined, t);
  }
  assert.equal(p.predict(16, BR), true);
});

test('update without a matching prediction still trains and records the site', () => {
  const p = MC.makePredictor('bimodal');
  const miss = p.update(0x20, true);
  assert.equal(miss, false);
  assert.equal(p.resolves, 1);
  assert.equal(p.mispredicts, 0);
  assert.equal(p.siteList().length, 1);
});

/* ------------------------------------------------------------------ *
 * GShare state machine
 * ------------------------------------------------------------------ */
test('gshare defaults to weakly taken and shifts the GHR at fetch', () => {
  const p = MC.makePredictor('gshare');
  assert.equal(p.state().ghr, 0);
  assert.equal(p.predict(0x40, BR), true);
  assert.equal(p.state().ghr, 1);
});

test('a correct prediction keeps the speculated history bit', () => {
  const p = MC.makePredictor('gshare');
  const t = p.predict(0x40, BR);
  p.update(0x40, true, p._lastCtx, t);
  assert.equal(p.state().ghr, 1);
});

test('a mispredict repairs the GHR to pre-branch history plus the real outcome', () => {
  const p = MC.makePredictor('gshare', { historyBits: 8 });
  const t = p.predict(0x40, BR);
  const ctx = p._lastCtx;
  p.update(0x40, false, ctx, t);
  assert.equal(p.state().ghr, 0);
});

test('the GHR distinguishes outcomes of the same site in its index', () => {
  const p = MC.makePredictor('gshare', { entries: 16, historyBits: 4, init: 0 });
  for (let i = 0; i < 4; i++) {
    const t = p.predict(0, BR);
    p.update(0, true, p._lastCtx, t);
  }
  const s = p.state();
  assert.equal(s.ghr, 0xf);
  // each resolve trained the entry indexed by its own pre-branch history
  assert.equal(s.table[0], 1);
  assert.equal(s.table[1], 1);
  assert.equal(s.table[3], 1);
  assert.equal(s.table[7], 1);
  assert.equal(s.table[15], 0);
});

test('gshare learns a strictly alternating branch bimodal cannot', () => {
  const gs = MC.makePredictor('gshare', { entries: 64, historyBits: 4 });
  const bm = MC.makePredictor('bimodal', { entries: 64 });
  for (let i = 0; i < 40; i++) {
    drive(gs, 0x30, i % 2 === 0);
    drive(bm, 0x30, i % 2 === 0);
  }
  assert.ok(gs.mispredicts < bm.mispredicts,
    'gshare ' + gs.mispredicts + ' should beat bimodal ' + bm.mispredicts);
});

test('gshare site statistics mirror resolves and mispredicts', () => {
  const p = MC.makePredictor('gshare');
  drive(p, 0x10, true);
  drive(p, 0x10, false);
  const s = p.siteList()[0];
  assert.equal(s.resolves, 2);
  assert.equal(s.mispredicts, 1);
});

test('per instruction contexts keep two in flight copies of one site distinct', () => {
  const p = MC.makePredictor('gshare', { entries: 16, historyBits: 4 });
  const a = p.predict(0, BR); const ctxA = p._lastCtx;
  const b = p.predict(0, BR); const ctxB = p._lastCtx;
  assert.equal(ctxA, 0);
  assert.equal(ctxB, 1);
  p.update(0, false, ctxA, a);
  assert.equal(p.state().ghr, 0);
  // a correct resolve does not repair: the GHR keeps the elder repair value
  p.update(0, true, ctxB, b);
  assert.equal(p.state().ghr, 0);
});

/* ------------------------------------------------------------------ *
 * Pipeline integration
 * ------------------------------------------------------------------ */
test('the snapshot records which dynamic predictor was attached', () => {
  const prog = RV.assemble(RV.PRESETS[2].source);
  const bm = RV.createPipeline(prog, { branchPredictor: MC.makePredictor('bimodal') });
  const gs = RV.createPipeline(prog, { branchPredictor: MC.makePredictor('gshare') });
  const st = RV.createPipeline(prog, { branchPrediction: 'taken' });
  assert.equal(bm.snapshot().predictor, 'bimodal');
  assert.equal(gs.snapshot().predictor, 'gshare');
  assert.equal(st.snapshot().predictor, null);
});

test('dynamic not-taken reproduces the static not-taken run exactly on every preset', () => {
  RV.PRESETS.forEach(preset => {
    const prog = RV.assemble(preset.source);
    const s = RV.createPipeline(prog, { branchPrediction: 'not-taken' }).run();
    const d = RV.createPipeline(prog,
      { branchPredictor: MC.makePredictor('not-taken') }).run();
    assert.equal(d.cycle, s.cycle, preset.id + ' cycles');
    assert.equal(d.flushes, s.flushes, preset.id + ' flushes');
    assert.equal(d.retired, s.retired, preset.id + ' retired');
    assert.equal(d.stalls, s.stalls, preset.id + ' stalls');
  });
});

test('dynamic taken reproduces the static taken run exactly on every preset', () => {
  RV.PRESETS.forEach(preset => {
    const prog = RV.assemble(preset.source);
    const s = RV.createPipeline(prog, { branchPrediction: 'taken' }).run();
    const d = RV.createPipeline(prog,
      { branchPredictor: MC.makePredictor('taken') }).run();
    assert.equal(d.cycle, s.cycle, preset.id + ' cycles');
    assert.equal(d.flushes, s.flushes, preset.id + ' flushes');
    assert.equal(d.retired, s.retired, preset.id + ' retired');
  });
});

test('bimodal and gshare keep architectural state identical to the functional model', () => {
  RV.PRESETS.forEach(preset => {
    const prog = RV.assemble(preset.source);
    ['bimodal', 'gshare'].forEach(id => {
      [true, false].forEach(fwd => {
        const diffs = sameArch(prog, { forwarding: fwd, branchPredictor: MC.makePredictor(id) });
        assert.deepEqual(diffs, [], preset.id + ' ' + id + ' fwd=' + fwd + ': ' + diffs);
      });
    });
  });
});

test('bimodal resolves the loop preset with one mispredict and 26 cycles', () => {
  const prog = RV.assemble(RV.PRESETS[2].source);
  const p = RV.createPipeline(prog, { branchPredictor: MC.makePredictor('bimodal') }).run();
  const s = p.snapshot();
  assert.equal(s.branches, 5);
  assert.equal(s.mispredicts, 1);
  assert.equal(s.cycle, 26);
});

test('gshare resolves the predictor playground with six mispredicts', () => {
  const prog = RV.assemble(RV.PRESETS[7].source);
  const p = RV.createPipeline(prog, { branchPredictor: MC.makePredictor('gshare') }).run();
  const s = p.snapshot();
  assert.equal(s.branches, 24);
  assert.equal(s.mispredicts, 6);
  assert.equal(s.cycle, 69);
});

test('a dynamic predictor saves the cycles the flushes cost on fibonacci', () => {
  const prog = RV.assemble(RV.PRESETS[5].source);
  const nt = RV.createPipeline(prog,
    { branchPredictor: MC.makePredictor('not-taken') }).run();
  const bm = RV.createPipeline(prog,
    { branchPredictor: MC.makePredictor('bimodal') }).run();
  assert.equal(nt.mispredicts, 9);
  assert.equal(bm.mispredicts, 1);
  assert.ok(bm.cycle <= nt.cycle - 2 * (nt.mispredicts - bm.mispredicts),
    'cycles saved should cover the two stage flush penalty');
});

test('branch counters exist on the snapshot with and without a predictor', () => {
  const prog = RV.assemble(RV.PRESETS[2].source);
  const s = RV.createPipeline(prog).run().snapshot();
  assert.equal(typeof s.branches, 'number');
  assert.equal(typeof s.mispredicts, 'number');
  assert.equal(typeof s.redirects, 'number');
  assert.equal(s.branches, 5);
});

test('programs without branches run clean under a dynamic predictor', () => {
  const prog = RV.assemble(RV.PRESETS[0].source);
  const p = RV.createPipeline(prog, { branchPredictor: MC.makePredictor('gshare') }).run();
  const s = p.snapshot();
  assert.equal(s.done, true);
  assert.equal(s.branches, 0);
  assert.equal(s.mispredicts, 0);
});

test('the predictor tracks per-site statistics through the pipeline', () => {
  const prog = RV.assemble(RV.PRESETS[5].source);
  const pred = MC.makePredictor('bimodal');
  RV.createPipeline(prog, { branchPredictor: pred }).run();
  const sites = pred.siteList();
  assert.equal(sites.length, 1);
  assert.equal(sites[0].resolves, 10);
  assert.equal(sites[0].mispredicts, 1);
});

/* ------------------------------------------------------------------ *
 * Tournament
 * ------------------------------------------------------------------ */
test('the tournament scores three predictors with the shared metric fields', () => {
  const prog = RV.assemble(RV.PRESETS[2].source);
  const t = MC.branchTournament(prog);
  assert.deepEqual(t.results.map(r => r.id), ['not-taken', 'bimodal', 'gshare']);
  t.results.forEach(r => {
    assert.equal(typeof r.branches, 'number');
    assert.equal(typeof r.mispredicts, 'number');
    assert.equal(typeof r.accuracy, 'number');
    assert.equal(typeof r.redirects, 'number');
    assert.equal(typeof r.flushes, 'number');
    assert.equal(typeof r.cycles, 'number');
    assert.equal(typeof r.cpi, 'number');
    assert.equal(typeof r.speedup, 'number');
    assert.equal(typeof r.cyclesSaved, 'number');
    assert.ok(r.predictor);
    assert.ok(r.pipe);
    assert.ok(Array.isArray(r.sites));
    assert.equal(r.done, true);
  });
});

test('the tournament best is the fewest cycles and gshare wins the playground', () => {
  const prog = RV.assemble(RV.PRESETS[7].source);
  const t = MC.branchTournament(prog);
  const min = Math.min.apply(null, t.results.map(r => r.cycles));
  assert.equal(t.best.cycles, min);
  assert.equal(t.best.id, 'gshare');
  const g = t.results.find(r => r.id === 'gshare');
  assert.equal(g.mispredicts, 6);
  assert.equal(g.cycles, 69);
});

test('the baseline is static not-taken so speedup is measured against it', () => {
  const prog = RV.assemble(RV.PRESETS[5].source);
  const t = MC.branchTournament(prog);
  assert.equal(t.baseline.id, 'not-taken');
  const bm = t.results.find(r => r.id === 'bimodal');
  assert.equal(bm.cyclesSaved, t.baseline.cycles - bm.cycles);
  assert.ok(bm.speedup > 1);
  assert.equal(t.baseline.speedup, 1);
});

test('the tournament honors the forwarding flag', () => {
  const prog = RV.assemble(RV.PRESETS[3].source);
  const t = MC.branchTournament(prog, { forwarding: false });
  assert.ok(t.results.every(r => r.done));
  const fwd = MC.branchTournament(prog, { forwarding: true });
  assert.ok(t.baseline.cycles >= fwd.baseline.cycles);
});

test('tournament accuracy reflects resolved branches only, jumps excluded', () => {
  const prog = RV.assemble(RV.PRESETS[4].source);
  const t = MC.branchTournament(prog);
  const nt = t.results.find(r => r.id === 'not-taken');
  assert.equal(nt.branches, 0);
  assert.equal(nt.accuracy, 1);
});
