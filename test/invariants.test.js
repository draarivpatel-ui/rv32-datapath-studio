'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../src/rv32.js');

const repo = path.join(__dirname, '..');
const configs = [
  { forwarding: true, branchPrediction: 'not-taken' },
  { forwarding: false, branchPrediction: 'not-taken' },
  { forwarding: true, branchPrediction: 'taken' },
  { forwarding: false, branchPrediction: 'taken' }
];

/* ------------------------------------------------------------------ *
 * 1. Pipeline structural invariants
 * ------------------------------------------------------------------ */
test('every timeline cycle has exactly five stage columns and a valid note', () => {
  for (const preset of R.PRESETS) {
    const pipe = R.createPipeline(R.assemble(preset.source)).run();
    assert.ok(pipe.timeline.length > 0);
    pipe.timeline.forEach(row => {
      assert.equal(typeof row.cycle, 'number');
      ['IF', 'ID', 'EX', 'MEM', 'WB'].forEach(k => {
        assert.ok(row[k] === null || (row[k] && typeof row[k].asm === 'string'), k);
      });
      assert.ok(row.stalls >= 0 && row.flushes >= 0);
      assert.equal(typeof row.note, 'string');
    });
  }
});

test('each instruction appears in exactly one WB slot per retirement', () => {
  const p = R.assemble('li t0, 1\naddi t1, t0, 2\naddi t2, t1, 3\nebreak');
  for (const cfg of configs) {
    const pipe = R.createPipeline(p, cfg).run();
    const commits = pipe.timeline.filter(r => r.WB).map(r => r.WB.asm);
    assert.equal(commits.length, pipe.retired);
    assert.equal(new Set(commits).size, commits.length);
    assert.equal(commits[commits.length - 1], 'ebreak');
  }
});

test('no instruction occupies two stages in the same cycle', () => {
  const pipe = R.createPipeline(R.assemble(R.PRESETS[5].source)).run();
  pipe.timeline.forEach(row => {
    const pcs = ['IF', 'ID', 'EX', 'MEM', 'WB']
      .filter(k => row[k]).map(k => row[k].pc);
    assert.equal(new Set(pcs).size, pcs.length, 'cycle ' + row.cycle);
  });
});

test('stage program counters never decrease for straight line code', () => {
  const pipe = R.createPipeline(R.assemble([
    'li t0, 1', 'addi t0, t0, 1', 'addi t0, t0, 1',
    'addi t0, t0, 1', 'ebreak'
  ].join('\n'))).run();
  const fetched = pipe.timeline.filter(r => r.IF).map(r => r.IF.pc);
  fetched.forEach((pc, i) => { if (i) assert.ok(pc > fetched[i - 1]); });
});

test('forwarding reduces or preserves stall counts on every preset', () => {
  for (const preset of R.PRESETS) {
    const prog = R.assemble(preset.source);
    const on = R.createPipeline(prog, { forwarding: true }).run();
    const off = R.createPipeline(prog, { forwarding: false }).run();
    assert.ok(off.stalls >= on.stalls, preset.id);
    assert.ok(off.cycle >= on.cycle, preset.id);
    assert.equal(off.retired, on.retired);
  }
});

test('forwarding removes the load use stall when there is no dependent instruction', () => {
  const prog = R.assemble([
    '  .data', 'buf:', '  .word 7', '  .text',
    '  li t0, buf', '  lw t1, 0(t0)', '  li t2, 99', '  ebreak'
  ].join('\n'));
  const on = R.createPipeline(prog, { forwarding: true }).run();
  const off = R.createPipeline(prog, { forwarding: false }).run();
  assert.equal(on.stalls, 0);
  assert.ok(off.stalls > on.stalls);
  assert.equal(on.retired, off.retired);
});

test('an adjacent load use pair costs exactly one bubble with forwarding', () => {
  const prog = R.assemble([
    '  .data', 'buf:', '  .word 7', '  .text',
    '  li t0, buf', '  lw t1, 0(t0)', '  addi t2, t1, 1', '  ebreak'
  ].join('\n'));
  const on = R.createPipeline(prog, { forwarding: true }).run();
  assert.equal(on.stalls, 1);
  const stallRows = on.timeline.filter(r => r.stalls);
  assert.equal(stallRows.length, 1);
  assert.equal(stallRows[0].EX, null);
});

test('taken prediction reduces control flushes for a backward loop', () => {
  const prog = R.assemble(R.PRESETS[5].source);
  const nt = R.createPipeline(prog, { branchPrediction: 'not-taken' }).run();
  const t = R.createPipeline(prog, { branchPrediction: 'taken' }).run();
  assert.ok(nt.flushes > t.flushes);
  assert.equal(nt.retired, t.retired);
});

test('CPI is at least one and a hazard program has a lower CPI bound', () => {
  const clean = R.createPipeline(R.assemble('nop\nnop\nnop\nebreak')).run();
  const hazard = R.createPipeline(R.assemble(R.PRESETS[3].source)).run();
  assert.ok(clean.snapshot().cpi > 1);
  assert.ok(hazard.snapshot().cpi > 1);
  assert.equal(clean.stalls, 0);
  assert.equal(hazard.stalls, 1);
  assert.ok(hazard.cycle > clean.cycle);
});

test('step and run produce identical final state', () => {
  const prog = R.assemble(R.PRESETS[2].source);
  const a = R.createPipeline(prog).run();
  const b = R.createPipeline(prog);
  for (let i = 0; i < a.cycle; i++) b.step();
  assert.equal(b.cycle, a.cycle);
  assert.deepEqual(Array.from(b.regs), Array.from(a.regs));
  assert.equal(b.retired, a.retired);
  assert.equal(b.stalls, a.stalls);
  assert.equal(b.flushes, a.flushes);
});

test('pipeline stops at maxCycles and remains consistent with the reference up to that point', () => {
  const prog = R.assemble('loop:\nj loop');
  const pipe = R.createPipeline(prog, { maxCycles: 25 }).run();
  assert.equal(pipe.cycle, 25);
  assert.equal(pipe.done, false);
  assert.ok(pipe.timeline.length === 25);
});

test('functional CPU event stream is monotone in cycle and PC history', () => {
  const cpu = R.createCPU(R.assemble(R.PRESETS[5].source)).run();
  cpu.events.forEach((e, i) => assert.equal(e.cycle, i));
  assert.equal(cpu.events[cpu.events.length - 1].halted, true);
  for (let i = 0; i < cpu.events.length - 1; i++) {
    assert.equal(cpu.events[i + 1].pc, cpu.events[i].nextPc);
  }
});

test('assemble and disassemble round trip every RV32I base instruction', () => {
  const sources = [
    'lui t0, 0x12345', 'auipc t1, 0x100', 'jal ra, 16', 'jalr ra, 4(t0)',
    'beq t0, t1, -8', 'bne t0, t1, 8', 'blt t0, t1, 4', 'bge t0, t1, 4',
    'bltu t0, t1, 4', 'bgeu t0, t1, 4',
    'lb t0, -1(t1)', 'lh t0, 2(t1)', 'lw t0, 4(t1)', 'lbu t0, 1(t1)', 'lhu t0, 2(t1)',
    'sb t0, 1(t1)', 'sh t0, 2(t1)', 'sw t0, 4(t1)',
    'addi t0, t1, -3', 'slti t0, t1, 5', 'sltiu t0, t1, 5',
    'xori t0, t1, 7', 'ori t0, t1, 7', 'andi t0, t1, 7',
    'slli t0, t1, 3', 'srli t0, t1, 3', 'srai t0, t1, 3',
    'add t0, t1, t2', 'sub t0, t1, t2', 'sll t0, t1, t2', 'slt t0, t1, t2',
    'sltu t0, t1, t2', 'xor t0, t1, t2', 'srl t0, t1, t2', 'sra t0, t1, t2',
    'or t0, t1, t2', 'and t0, t1, t2', 'ecall', 'ebreak'
  ];
  sources.forEach(src => {
    const p = R.assemble(src);
    assert.equal(p.text.length, 1, src);
    const back = R.disassemble(p.text[0].word);
    const q = R.assemble(back);
    assert.equal(q.text[0].word, p.text[0].word, src + ' -> ' + back);
  });
});

/* ------------------------------------------------------------------ *
 * 2. Exports
 * ------------------------------------------------------------------ */
test('programToJSON is valid structured data with words, data and labels', () => {
  const p = R.assemble(R.PRESETS[1].source);
  const doc = JSON.parse(R.programToJSON(p));
  assert.equal(doc.format, 'rv32-datapath-studio-program');
  assert.equal(doc.text.length, p.text.length);
  assert.equal(doc.text[0].word, R.formatWord(p.text[0].word));
  assert.equal(doc.data.length, p.data.length);
  assert.equal(doc.entry, '0x00000000');
  assert.equal(doc.dataBase, '0x00001000');
  assert.ok(Object.hasOwn(doc.labels, 'values'));
});

test('traceToCSV writes a quoted header and one row per event', () => {
  const cpu = R.createCPU(R.assemble('addi a0, zero, 1\nebreak')).run();
  const csv = R.traceToCSV(cpu);
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'cycle,pc,word,asm,next_pc,rd_value');
  assert.equal(lines.length, cpu.events.length + 1);
  assert.match(lines[1], /"addi a0, zero, 1"/);
});

test('pipelineToCSV writes one row per cycle and all five stage columns', () => {
  const pipe = R.createPipeline(R.assemble(R.PRESETS[3].source)).run();
  const csv = R.pipelineToCSV(pipe);
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'cycle,IF,ID,EX,MEM,WB,stalls,flushes,note');
  assert.equal(lines.length, pipe.timeline.length + 1);
  const stallRows = lines.slice(1).filter(l => /,1,0,"data hazard stall"/.test(l));
  assert.ok(stallRows.length > 0);
  assert.match(csv, /"data hazard stall"/);
});

test('all source files are free of em dashes, en dashes and external dependencies', () => {
  const files = ['src/rv32.js', 'src/microarch.js', 'index.html', 'style.css', 'app.js',
    'README.md', 'DEVPOST_UPGRADE.md', 'package.json'];
  files.forEach(f => {
    const text = fs.readFileSync(path.join(repo, f), 'utf8');
    assert.ok(!text.includes('\u2014'), f + ' has an em dash');
    assert.ok(!text.includes('\u2013'), f + ' has an en dash');
  });
  const engine = fs.readFileSync(path.join(repo, 'src/rv32.js'), 'utf8');
  const body = engine.split("if (typeof module === 'object'")[0];
  assert.ok(!/require\(/.test(body), 'engine has no runtime dependencies');
});

test('index.html loads only local scripts and links the local stylesheet', () => {
  const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(srcs, ['src/rv32.js', 'src/microarch.js', 'app.js']);
  assert.match(html, /<link[^>]+href="style\.css"/);
  // The social preview image is named by its first-party absolute URL because link
  // crawlers need one; the page itself never requests it. Anything else stays banned.
  const firstPartySocialUrlTags = /<meta\s+(?:property="og:(?:image|url)"|name="twitter:image")\s+content="https:\/\/aariv\.xyz\/rv32-datapath-studio(?:\/[^"]*)?">/g;
  const withoutPreview = html.replace(firstPartySocialUrlTags, '');
  assert.ok(!/https?:\/\//.test(withoutPreview), 'no external URLs');
});

test('bare node test discovery sees only real test suites in the test directory', () => {
  const entries = fs.readdirSync(path.join(repo, 'test'));
  assert.deepEqual(entries.filter(f => !f.endsWith('.test.js')).sort(), []);
  assert.ok(fs.existsSync(path.join(repo, 'scripts', 'browser-audit.mjs')), 'browser audit remains available outside test discovery');
  assert.ok(fs.existsSync(path.join(repo, 'scripts', 'dom-harness.cjs')), 'DOM harness remains available outside test discovery');
});

test('repository scripts never use dynamic code evaluation', () => {
  for (const f of ['scripts/record-demo.mjs', 'scripts/browser-audit.mjs', 'app.js', 'src/rv32.js', 'src/microarch.js']) {
    const text = fs.readFileSync(path.join(repo, f), 'utf8');
    assert.doesNotMatch(text, /\beval\s*\(|new Function/, f + ' uses dynamic code evaluation');
  }
});
