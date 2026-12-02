'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../src/rv32.js');

const repo = path.join(__dirname, '..');
const hx = v => R.formatWord(v >>> 0);

/* ------------------------------------------------------------------ *
 * 1. Module surface and encoding constants
 * ------------------------------------------------------------------ */
test('module exposes the full public API', () => {
  const required = ['decode', 'disassemble', 'disassembleProgram', 'formatAsm',
    'assemble', 'executeAlu', 'branchTaken', 'createMemory', 'createCPU',
    'createPipeline', 'controlSignals', 'wordBits', 'formatWord', 'parseReg',
    'regName', 'programToJSON', 'traceToCSV', 'pipelineToCSV', 'DATAPATH',
    'PRESETS', 'ABI', 'VERSION'];
  required.forEach(k => assert.ok(R[k] !== undefined, 'missing ' + k));
});

test('memory layout constants match the RV32I studio design', () => {
  assert.equal(R.TEXT_BASE, 0);
  assert.equal(R.DATA_BASE, 0x1000);
  assert.equal(R.MEM_SIZE, 65536);
  assert.equal(R.ABI.length, 32);
  assert.equal(R.ABI[0], 'zero');
  assert.equal(R.ABI[2], 'sp');
  assert.equal(R.ABI[10], 'a0');
});

test('register parsing accepts numeric and ABI names in either case', () => {
  assert.equal(R.parseReg('x0'), 0);
  assert.equal(R.parseReg('X31'), 31);
  assert.equal(R.parseReg('a0'), 10);
  assert.equal(R.parseReg('RA'), 1);
  assert.equal(R.parseReg('fp'), 8);
  assert.equal(R.parseReg('nonsense'), -1);
  assert.equal(R.parseReg(null), -1);
});

test('regName honors the xNames option', () => {
  assert.equal(R.regName(10), 'a0');
  assert.equal(R.regName(10, { xNames: true }), 'x10');
});

/* ------------------------------------------------------------------ *
 * 2. Instruction decoding and disassembly
 * ------------------------------------------------------------------ */
test('decode recognizes every RV32I opcode family', () => {
  const p = R.assemble([
    'lui   t0, 1', 'auipc t1, 2', 'jal   ra, 8', 'jalr  ra, 0(t0)',
    'beq   t0, t1, 8', 'lw    t2, 0(t0)', 'sw    t2, 4(t0)',
    'addi  t3, t0, 5', 'add   t4, t0, t1', 'ebreak'
  ].join('\n'));
  const kinds = p.text.map(t => R.decode(t.word).kind);
  assert.deepEqual(kinds, ['lui', 'auipc', 'jal', 'jalr', 'branch', 'load',
    'store', 'alu', 'alu', 'system']);
});

test('decode rejects illegal funct3 branch and JALR encodings', () => {
  const badBranch = (0x63 | (2 << 12)) >>> 0;
  assert.equal(R.decode(badBranch).kind, 'unknown');
  assert.equal(R.decode(badBranch).mnemonic, '.word');
  const badJalr = (0x67 | (1 << 12)) >>> 0;
  assert.equal(R.decode(badJalr).kind, 'unknown');
});

test('decode extracts signed immediates of every type', () => {
  const p = R.assemble('addi t0, zero, -1\njal zero, -4\nbeq zero, zero, -2\nsw zero, -4(zero)');
  assert.equal(R.decode(p.text[0].word).imm, -1);
  assert.equal(R.decode(p.text[1].word).imm, -4);
  assert.equal(R.decode(p.text[2].word).imm, -2);
  assert.equal(R.decode(p.text[3].word).imm, -4);
});

test('wordBits partitions all 32 bits without overlap or gaps', () => {
  for (const word of [0xffffffff, 0, 0x00700293, 0x00100073, 0xdeadbeef]) {
    const f = R.wordBits(word);
    assert.equal(f.length, 6);
    const widths = f.map(x => x.hi - x.lo + 1);
    assert.equal(widths.reduce((a, b) => a + b, 0), 32);
    f.forEach(x => {
      assert.equal(x.bits.length, x.hi - x.lo + 1);
      assert.equal(parseInt(x.bits, 2), x.value);
    });
    assert.equal(f[5].value, word & 0x7f);
  }
});

test('formatAsm supports x register names and .word fallback', () => {
  const w = R.assemble('addi a0, zero, 7').text[0].word;
  assert.equal(R.disassemble(w), 'addi a0, zero, 7');
  assert.equal(R.disassemble(w, { xNames: true }), 'addi x10, x0, 7');
  assert.match(R.disassemble(0xffffffff), /^\.word 0xffffffff$/);
});

test('controlSignals describe each instruction class', () => {
  const alu = R.controlSignals(R.decode(R.assemble('add t0, t1, t2').text[0].word));
  assert.equal(alu.regWrite, true);
  assert.equal(alu.memRead, false);
  assert.equal(alu.aluSrc, false);
  const addi = R.controlSignals(R.decode(R.assemble('addi t0, t1, 3').text[0].word));
  assert.equal(addi.aluSrc, true);
  const lw = R.controlSignals(R.decode(R.assemble('lw t0, 0(t1)').text[0].word));
  assert.equal(lw.memRead, true);
  assert.equal(lw.memToReg, true);
  assert.equal(lw.memWidth, 4);
  const sw = R.controlSignals(R.decode(R.assemble('sw t0, 0(t1)').text[0].word));
  assert.equal(sw.memWrite, true);
  assert.equal(sw.regWrite, false);
  const eb = R.controlSignals(R.decode(R.assemble('ebreak').text[0].word));
  assert.equal(eb.halt, true);
  const branch = R.controlSignals(R.decode(R.assemble('beq t0, t1, 4').text[0].word));
  assert.equal(branch.branch, true);
});

test('DATAPATH lists every pipeline stage', () => {
  const stages = new Set(R.DATAPATH.map(c => c.stage));
  ['IF', 'ID', 'EX', 'MEM', 'WB'].forEach(s => assert.ok(stages.has(s)));
  assert.equal(R.DATAPATH.length, 12);
});

/* ------------------------------------------------------------------ *
 * 3. ALU and branch semantics
 * ------------------------------------------------------------------ */
test('executeAlu implements all ten integer operations', () => {
  assert.equal(R.executeAlu('ADD', 7, 3, 0), 10);
  assert.equal(R.executeAlu('SUB', 7, 3, 0), 4);
  assert.equal(R.executeAlu('SLL', 1, 0, 4), 16);
  assert.equal(R.executeAlu('SRL', -16, 0, 4), 0x0fffffff);
  assert.equal(R.executeAlu('SRA', -16, 0, 4), -1);
  assert.equal(R.executeAlu('SLT', -1, 1, 0), 1);
  assert.equal(R.executeAlu('SLTU', -1, 1, 0), 0);
  assert.equal(R.executeAlu('XOR', 12, 10, 0), 6);
  assert.equal(R.executeAlu('OR', 12, 10, 0), 14);
  assert.equal(R.executeAlu('AND', 12, 10, 0), 8);
});

test('shift counts are masked to five bits', () => {
  assert.equal(R.executeAlu('SLL', 1, 0, 32), 1);
  assert.equal(R.executeAlu('SLL', 1, 0, 63), 1 << 31);
});

test('branchTaken covers signed and unsigned comparisons', () => {
  const mk = m => R.decode(R.assemble(m + ' zero, zero, 4').text[0].word);
  assert.equal(R.branchTaken(mk('beq'), 5, 5), true);
  assert.equal(R.branchTaken(mk('beq'), 5, 6), false);
  assert.equal(R.branchTaken(mk('bne'), 5, 6), true);
  assert.equal(R.branchTaken(mk('blt'), -1, 1), true);
  assert.equal(R.branchTaken(mk('bge'), 1, 1), true);
  assert.equal(R.branchTaken(mk('bltu'), -1, 1), false);
  assert.equal(R.branchTaken(mk('bgeu'), -1, 1), true);
});

/* ------------------------------------------------------------------ *
 * 4. Two pass assembler
 * ------------------------------------------------------------------ */
test('assembler produces four byte aligned words and a text segment starting at zero', () => {
  const p = R.assemble('addi t0, zero, 1\naddi t1, zero, 2\nebreak');
  assert.equal(p.text.length, 3);
  p.text.forEach((t, i) => assert.equal(t.addr, i * 4));
  assert.equal(p.entry, 0);
  assert.equal(p.length, 3);
});

test('labels on their own line resolve to instruction and data addresses', () => {
  const p = R.assemble([
    '  .data', 'buf:', '  .word 5, 6', '  .text',
    '  jal ra, target', '  ebreak', 'target:', '  li a0, buf', '  ret'
  ].join('\n'));
  assert.equal(p.labels.buf, R.DATA_BASE);
  assert.equal(p.labels.target, 8);
  assert.equal(p.symbols.buf, R.DATA_BASE);
});

test('pseudo instructions expand to fixed word counts', () => {
  const cases = [
    ['nop', 1], ['mv t0, t1', 1], ['li t0, 7', 1], ['li t0, 70000', 2],
    ['j 8', 1], ['ret', 1], ['not t0, t1', 1], ['neg t0, t1', 1],
    ['seqz t0, t1', 1], ['snez t0, t1', 1], ['beqz t0, 8', 1],
    ['bnez t0, 8', 1]
  ];
  cases.forEach(([src, n]) => {
    const p = R.assemble(src + '\nebreak');
    assert.equal(p.text.length, n + 1, src);
  });
});

test('li builds large 32 bit constants with correct hi and lo pieces', () => {
  for (const v of [0x12345678, -1, 0x7fffffff, -0x80000000, 0xfffff800, 2048, -2048]) {
    const p = R.assemble('li a0, ' + v + '\nebreak');
    const cpu = R.createCPU(p).run();
    assert.equal(cpu.regs[10], v | 0, 'li ' + v + ' produced ' + cpu.regs[10]);
  }
});

test('comment styles and whitespace are stripped', () => {
  const p = R.assemble([
    '  # hash comment',
    '  addi t0, zero, 1 ; semicolon comment',
    '  addi t1, zero, 2 // slash comment',
    '  ebreak'
  ].join('\n'));
  assert.equal(p.text.length, 3);
  assert.equal(p.text[0].word, R.assemble('addi t0, zero, 1').text[0].word);
});

test('data directives emit little endian bytes and strings', () => {
  const p = R.assemble([
    '  .data', '  .word 0x11223344', '  .half 0xaabb',
    '  .byte 1, 2, 3', '  .ascii "AB"', '  .asciz "C"', '  .space 3',
    '  .text', '  ebreak'
  ].join('\n'));
  const d = Array.from(p.data);
  assert.deepEqual(d.slice(0, 4), [0x44, 0x33, 0x22, 0x11]);
  assert.deepEqual(d.slice(4, 6), [0xbb, 0xaa]);
  assert.deepEqual(d.slice(6, 9), [1, 2, 3]);
  assert.deepEqual(d.slice(9, 11), [65, 66]);
  assert.deepEqual(d.slice(11, 13), [67, 0]);
  assert.deepEqual(d.slice(13, 16), [0, 0, 0]);
});

test('.equ and .align resolve symbols and pad the data segment', () => {
  const p = R.assemble([
    '  .equ SIZE, 3', '  .data', '  .byte 1', '  .p2align 2',
    'vals:', '  .word SIZE, SIZE + 0', '  .text', '  li t0, vals', '  ebreak'
  ].join('\n'));
  assert.equal(Array.from(p.data).length, 12);
  assert.equal(p.labels.vals, R.DATA_BASE + 4);
});

test('assembler rejects instructions in the data section and unknown mnemonics', () => {
  assert.throws(() => R.assemble('.data\naddi t0, zero, 1'), /instruction in \.data section/);
  assert.throws(() => R.assemble('frobnicate t0'), /cannot encode/);
  assert.throws(() => R.assemble('li t0, missing'), /unknown symbol/);
  assert.throws(() => R.assemble('lw t0, 0(nope)'), /bad base register/);
});

test('disassembleProgram keeps source lines and pseudo tags', () => {
  const src = '  li a0, 70000\n  nop\n  ebreak';
  const lines = R.disassembleProgram(R.assemble(src));
  assert.equal(lines.length, 4);
  assert.equal(lines[0].pseudo, 'li');
  assert.equal(lines[2].pseudo, 'nop');
  assert.equal(lines[0].line, 1);
  assert.match(lines[0].source, /li a0/);
});

/* ------------------------------------------------------------------ *
 * 5. Memory model
 * ------------------------------------------------------------------ */
test('memory reads signed and unsigned subwords with sign extension', () => {
  const p = R.assemble('.data\n.byte 0xff, 0xff, 0x80, 0x00\n.text\nebreak');
  const m = R.createMemory(p);
  assert.equal(m.read(R.DATA_BASE, 1, false), -1);
  assert.equal(m.read(R.DATA_BASE, 1, true), 255);
  assert.equal(m.read(R.DATA_BASE, 2, false), -1);
  assert.equal(m.read(R.DATA_BASE, 2, true), 65535);
  assert.equal(m.read(R.DATA_BASE + 2, 2, false), 128);
  assert.equal(m.read(R.DATA_BASE, 4, true), 0x0080ffff);
});

test('memory writes are little endian and text is protected', () => {
  const p = R.assemble('addi t0, zero, 1\nebreak');
  const m = R.createMemory(p);
  assert.equal(m.write(R.DATA_BASE, 0x12345678, 4), true);
  assert.equal(m.read(R.DATA_BASE, 4, true), 0x12345678);
  assert.equal(m.read(R.DATA_BASE, 1, true), 0x78);
  assert.equal(m.write(0, 0, 4), false);
  assert.equal(m.read(0, 4, true), p.text[0].word);
});

test('out of range addresses read as zero and refuse writes', () => {
  const p = R.assemble('ebreak');
  const m = R.createMemory(p);
  assert.equal(m.read(R.MEM_SIZE - 1, 4, true), 0);
  assert.equal(m.write(R.MEM_SIZE - 1, 5, 4), false);
});

test('a write crossing out of protected text leaves no partial bytes behind', () => {
  const p = R.assemble('addi t0, zero, 1\nebreak');
  const m = R.createMemory(p);
  const before = m.read(8, 4, true);
  assert.equal(m.write(6, 0x11223344, 4), false);
  assert.equal(m.read(8, 4, true), before);
});

test('text cannot overlap the data segment or leave the memory model', () => {
  const tooLong = Array.from({ length: 1025 }, () => 'nop').join('\n') + '\nebreak';
  assert.throws(() => R.assemble(tooLong), /text segment.*memory|memory.*text segment/);
  const atLimit = Array.from({ length: 1023 }, () => 'nop').join('\n') + '\nebreak';
  assert.equal(R.assemble(atLimit).text.length, 1024);
});

test('data larger than the 64 KiB memory model is rejected instead of truncated', () => {
  const capacity = R.MEM_SIZE - R.DATA_BASE;
  assert.throws(() => R.assemble('.data\n.space ' + (capacity + 1)), /data segment.*memory|memory.*data segment/);
  assert.equal(R.assemble('.data\n.space ' + capacity).data.length, capacity);
});
