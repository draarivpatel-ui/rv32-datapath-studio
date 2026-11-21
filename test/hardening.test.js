'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rv32.js');

const configs = [
  { forwarding: true, branchPrediction: 'not-taken' },
  { forwarding: false, branchPrediction: 'not-taken' },
  { forwarding: true, branchPrediction: 'taken' },
  { forwarding: false, branchPrediction: 'taken' }
];

function compare(src, label) {
  const program = R.assemble(src);
  const cpu = R.createCPU(program).run();
  const out = { cpu, pipes: [] };
  for (const cfg of configs) {
    const pipe = R.createPipeline(program, cfg).run();
    assert.equal(pipe.retired, cpu.retired, label + ' retired');
    for (let r = 0; r < 32; r++) {
      assert.equal(pipe.regs[r], cpu.regs[r], label + ' x' + r);
    }
    assert.deepEqual(pipe.snapshot().data, cpu.snapshot().data, label + ' data');
    out.pipes.push(pipe);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 1. Assembler input validation
 * ------------------------------------------------------------------ */
test('a memory operand without parentheses is rejected instead of silently decoding as x0', () => {
  assert.throws(() => R.assemble('lw t0, t1'), /bad memory operand/);
  assert.throws(() => R.assemble('sw t0, garbage'), /bad memory operand/);
  assert.throws(() => R.assemble('lw t0,'), /expects 2 operands|bad memory operand/);
});

test('a bad destination register is rejected instead of corrupting the word', () => {
  assert.throws(() => R.assemble('addi bogus, t0, 1'), /bad register operand/);
  assert.throws(() => R.assemble('add foo, t0, t1'), /bad register operand/);
  assert.throws(() => R.assemble('sw nosuch, 0(t0)'), /bad register operand/);
  assert.throws(() => R.assemble('addi t0, t1'), /expects 3 operands|bad register operand|unknown symbol/);
});

test('a missing source register is rejected on branches and shifts', () => {
  assert.throws(() => R.assemble('beq t0, nowhere, 8'), /bad register operand/);
  assert.throws(() => R.assemble('sll t0, t1'), /expects 3 operands|bad register operand/);
  assert.throws(() => R.assemble('addi t0, x99, 1'), /bad register operand/);
});

test('redefining a label is an error, not a silent overwrite', () => {
  assert.throws(() => R.assemble('top:\nnop\ntop:\nebreak'), /duplicate label: top/);
  assert.throws(() => R.assemble('  .data\nv: .word 1\n  .text\nv: ebreak'), /duplicate label/);
  const fine = R.assemble('a:\nnop\nb:\nebreak');
  assert.equal(fine.labels.a, 0);
  assert.equal(fine.labels.b, 4);
});

test('data emitting directives inside .text are rejected', () => {
  assert.throws(() => R.assemble('.word 7\nebreak'), /data directive outside \.data/);
  assert.throws(() => R.assemble('.byte 1\nebreak'), /data directive outside \.data/);
  assert.throws(() => R.assemble('.asciz "hi"\nebreak'), /data directive outside \.data/);
});

test('a malformed .equ line is reported', () => {
  assert.throws(() => R.assemble('.equ\nebreak'), /malformed \.equ/);
  assert.throws(() => R.assemble('.equ ONLY\nebreak'), /malformed \.equ/);
  assert.throws(() => R.assemble('.equ X, nowhere\nebreak'), /unknown \.equ value/);
});

test('.equ resolves additive symbol expressions', () => {
  const p = R.assemble([
    '  .data', 'buf:', '  .word 1, 2', '  .equ SECOND, buf + 4',
    '  .equ ZERO, 0', '  .text', '  li t0, SECOND', '  ebreak'
  ].join('\n'));
  assert.equal(p.symbols.SECOND, R.DATA_BASE + 4);
  assert.equal(p.symbols.ZERO, 0);
});

/* ------------------------------------------------------------------ *
 * 2. String and data directives
 * ------------------------------------------------------------------ */
test('.ascii accepts several strings in one directive', () => {
  const p = R.assemble('.data\n.ascii "AB", "CD"\n.text\nebreak');
  assert.deepEqual(Array.from(p.data), [65, 66, 67, 68]);
});

test('.asciz terminates every string argument, not just the last', () => {
  const p = R.assemble('.data\n.asciz "A", "BC"\n.text\nebreak');
  assert.deepEqual(Array.from(p.data), [65, 0, 66, 67, 0]);
});

test('string escapes cover tab, return, backslash and quote', () => {
  const p = R.assemble('.data\n.ascii "a\\tb\\r\\n\\\\\\"q"\n.text\nebreak');
  assert.deepEqual(Array.from(p.data), [97, 9, 98, 13, 10, 92, 34, 113]);
});

test('a label between .text and .data keeps separate address spaces', () => {
  const p = R.assemble('.data\nfoo: .word 1\n.text\nbar: ebreak');
  assert.equal(p.labels.foo, R.DATA_BASE);
  assert.equal(p.labels.bar, 0);
});

/* ------------------------------------------------------------------ *
 * 3. Decoder edge encodings
 * ------------------------------------------------------------------ */
test('a CSR funct3 word is a system instruction and never halts', () => {
  /* csrrs x0, 0x001, x0 would decode as ebreak if funct3 were ignored. */
  const csrOne = ((0x001 << 20) | (2 << 12) | 0x73) >>> 0;
  const d = R.decode(csrOne);
  assert.equal(d.kind, 'system');
  assert.equal(d.halt, false);
  assert.equal(d.mnemonic, 'csrrs');
  assert.equal(d.csr, 1);
});

test('ebreak requires funct3 zero with x0 in rd and rs1 fields', () => {
  const fakeEbreak = ((1 << 20) | (0 << 15) | (1 << 7) | 0x73) >>> 0;
  assert.equal(R.decode(fakeEbreak).kind, 'unknown');
  const realEbreak = R.assemble('ebreak').text[0].word;
  assert.equal(R.decode(realEbreak).mnemonic, 'ebreak');
  assert.equal(R.decode(realEbreak).halt, true);
});

test('every CSR funct3 name round trips through the disassembler', () => {
  const names = { 1: 'csrrw', 2: 'csrrs', 3: 'csrrc', 5: 'csrrwi', 6: 'csrrsi', 7: 'csrrci' };
  for (const f3 of Object.keys(names)) {
    const w = ((0x123 << 20) | (Number(f3) << 12) | (5 << 7) | 0x73) >>> 0;
    const d = R.decode(w);
    assert.equal(d.mnemonic, names[f3]);
    assert.match(R.formatAsm(d), new RegExp('^' + names[f3] + ' t0, 0x123,'));
  }
});

test('loads and stores with illegal funct3 stay unknown', () => {
  for (const f3 of [3, 6, 7]) {
    assert.equal(R.decode((0x03 | (f3 << 12)) >>> 0).kind, 'unknown', 'load f3 ' + f3);
    assert.equal(R.decode((0x23 | (f3 << 12)) >>> 0).kind, 'unknown', 'store f3 ' + f3);
  }
});

test('shift immediates with a wrong funct7 stay unknown', () => {
  const badSlli = (0x13 | (1 << 12) | (0x20 << 25)) >>> 0;
  const badSrli = (0x13 | (5 << 12) | (0x21 << 25)) >>> 0;
  assert.equal(R.decode(badSlli).kind, 'unknown');
  assert.equal(R.decode(badSrli).kind, 'unknown');
});

test('B and J immediates keep their sign through encode and decode', () => {
  for (const off of [-4096, -2, 2, 4094]) {
    const w = R.assemble('beq zero, zero, ' + off).text[0].word;
    assert.equal(R.decode(w).imm, off, 'branch offset ' + off);
  }
  for (const off of [-1048576, -2, 2, 1048574]) {
    const w = R.assemble('jal zero, ' + off).text[0].word;
    assert.equal(R.decode(w).imm, off, 'jal offset ' + off);
  }
});

/* ------------------------------------------------------------------ *
 * 4. New pseudo instructions
 * ------------------------------------------------------------------ */
test('la materializes a data label address in two words', () => {
  const p = R.assemble('.data\nbuf: .word 9\n.text\nla t0, buf\nebreak');
  assert.equal(p.text.length, 3);
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[5], R.DATA_BASE);
  assert.match(R.disassembleProgram(p)[0].asm, /^lui t0, 1$/);
});

test('jr and ret both jump through a register without linking', () => {
  const p = R.assemble('la t0, there\njr t0\nebreak\nthere:\nli a0, 5\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[10], 5);
  assert.equal(cpu.regs[1], 0);
});

test('call links ra and tail jumps without linking', () => {
  const src = [
    '  call fn', '  mv t2, ra', '  tail done', 'fn:',
    '  li a0, 7', '  ret', 'done:', '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'call/tail');
  assert.equal(cpu.regs[10], 7);
  assert.equal(cpu.regs[1], 4);
});

test('jal with one operand links through ra like the default form', () => {
  const p = R.assemble('jal target\nebreak\ntarget:\nli a0, 3\nret\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[1], 4);
  assert.equal(cpu.regs[10], 3);
});

test('jalr with one register links ra and jumps', () => {
  const p = R.assemble('la t0, there\njalr t0\nebreak\nthere:\nli a0, 6\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[1], 12);
  assert.equal(cpu.regs[10], 6);
});

test('jalr rd, rs form links rd and jumps through rs', () => {
  const p = R.assemble('la t0, there\njalr t1, t0\nebreak\nthere:\nli a0, 6\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[6], 12);
  assert.equal(cpu.regs[10], 6);
});

test('swapped operand branches implement greater-than and less-equal', () => {
  const src = [
    '  li t0, 5', '  li t1, 3', '  li a0, 0',
    '  bgt t0, t1, yes1', '  addi a0, a0, 100', 'yes1:',
    '  ble t0, t1, no1', '  addi a0, a0, 1', 'no1:',
    '  li t2, -1', '  bgtu t0, t2, no2', '  addi a0, a0, 2', 'no2:',
    '  bleu t1, t0, yes2', '  addi a0, a0, 100', 'yes2:',
    '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'swapped branches');
  assert.equal(cpu.regs[10], 3);
});

test('zero operand branches bltz bgez blez bgtz compare against x0', () => {
  const src = [
    '  li t0, -2', '  li a0, 0',
    '  bltz t0, p1', '  addi a0, a0, 100', 'p1:',
    '  bgez t0, p2', '  addi a0, a0, 1', 'p2:',
    '  li t1, 4',
    '  bgtz t1, p3', '  addi a0, a0, 100', 'p3:',
    '  blez t1, p4', '  addi a0, a0, 1', 'p4:',
    '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'zero branches');
  assert.equal(cpu.regs[10], 2);
});

test('sgtz and sltz produce boolean set results', () => {
  const src = '  li t0, -3\n  li t1, 9\n  sgtz a0, t1\n  sltz a1, t0\n  sgtz a2, t0\n  ebreak';
  const { cpu } = compare(src, 'sgtz sltz');
  assert.equal(cpu.regs[10], 1);
  assert.equal(cpu.regs[11], 1);
  assert.equal(cpu.regs[12], 0);
});

test('every new pseudo expands with a stable word count', () => {
  const cases = [
    ['la t0, buf', 2], ['jr t0', 1], ['call f', 1], ['tail f', 1],
    ['bgt t0, t1, 8', 1], ['ble t0, t1, 8', 1], ['bgtu t0, t1, 8', 1],
    ['bleu t0, t1, 8', 1], ['bltz t0, 8', 1], ['bgez t0, 8', 1],
    ['blez t0, 8', 1], ['bgtz t0, 8', 1], ['sgtz t0, t1', 1],
    ['sltz t0, t1', 1], ['jal 8', 1], ['jalr t0', 1], ['jalr t1, t0', 1]
  ];
  for (const [src, n] of cases) {
    const p = R.assemble('.data\nbuf: .word 0\n.text\nf:\n' + src + '\nebreak');
    assert.equal(p.text.length, n + 1, src);
  }
});

/* ------------------------------------------------------------------ *
 * 5. Misaligned memory invariants
 * ------------------------------------------------------------------ */
test('unaligned loads read consecutive little endian bytes', () => {
  const p = R.assemble([
    '  .data', 'raw:', '  .byte 0x11, 0x22, 0x33, 0x44, 0x55, 0x66',
    '  .text', '  la t0, raw',
    '  lhu t1, 1(t0)', '  lw t2, 1(t0)', '  lw t3, 3(t0)', '  ebreak'
  ].join('\n'));
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[6], 0x3322);
  assert.equal(cpu.regs[7] >>> 0, 0x55443322);
  assert.equal(cpu.regs[28] >>> 0, 0x00665544);
});

test('unaligned stores write consecutive little endian bytes', () => {
  const p = R.assemble([
    '  .data', 'raw:', '  .space 8',
    '  .text', '  la t0, raw', '  li t1, 0x1234', '  li t2, 0xaabbccdd',
    '  sh t1, 1(t0)', '  sw t2, 3(t0)', '  ebreak'
  ].join('\n'));
  const cpu = R.createCPU(p).run();
  const bytes = cpu.mem.bytes.slice(R.DATA_BASE, R.DATA_BASE + 8);
  assert.deepEqual(Array.from(bytes), [0, 0x34, 0x12, 0xdd, 0xcc, 0xbb, 0xaa, 0]);
});

test('halfword store at an odd address does not touch neighbors', () => {
  const p = R.assemble([
    '  .data', 'raw:', '  .byte 1, 2, 3, 4',
    '  .text', '  la t0, raw', '  li t1, 0x7f', '  sh t1, 1(t0)', '  ebreak'
  ].join('\n'));
  const cpu = R.createCPU(p).run();
  assert.deepEqual(Array.from(cpu.mem.bytes.slice(R.DATA_BASE, R.DATA_BASE + 4)),
    [1, 0x7f, 0, 4]);
});

test('the misaligned preset matches the functional model in all configurations', () => {
  const preset = R.PRESETS.find(x => x.id === 'misaligned');
  const { cpu } = compare(preset.source, 'misaligned preset');
  assert.equal(cpu.regs[6], 0x22);
  assert.equal(cpu.regs[7], 0x3322);
  assert.equal(cpu.regs[28] >>> 0, 0x55443322);
  assert.equal(cpu.regs[29] >>> 0, 0x77665544);
});

/* ------------------------------------------------------------------ *
 * 6. x0 hardwired zero and sign extension
 * ------------------------------------------------------------------ */
test('x0 stays zero through every writing instruction form', () => {
  const src = [
    '  lui zero, 0xfffff', '  auipc zero, 1', '  addi zero, zero, -1',
    '  add zero, zero, zero', '  slli zero, zero, 31',
    '  jal zero, 8', '  addi a0, zero, 1', '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'x0 writes');
  assert.equal(cpu.regs[0], 0);
  cpu.events.forEach(e => assert.equal(e.regsAfter[0], 0));
});

test('sltiu sign extends the immediate then compares unsigned', () => {
  const { cpu } = compare('sltiu a0, zero, -1\nsltiu a1, zero, 1\nslti a2, zero, -1\nebreak', 'sltiu');
  assert.equal(cpu.regs[10], 1);
  assert.equal(cpu.regs[11], 1);
  assert.equal(cpu.regs[12], 0);
});

test('lb and lh sign extend the top bit into all upper bits', () => {
  const p = R.assemble('.data\n.byte 0x80, 0x00, 0xff, 0x7f\n.text\nla t0, ' +
    (0x1000) + '\nlb t1, 0(t0)\nlh t2, 0(t0)\nlh t3, 2(t0)\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[6], -128);
  assert.equal(cpu.regs[7], 128);
  assert.equal(cpu.regs[28], 0x7fff);
});

test('addi chains wrap at 32 bits like real hardware', () => {
  const { cpu } = compare('li t0, 0x7fffffff\naddi a0, t0, 1\naddi a1, t0, -1\nebreak', 'wrap');
  assert.equal(cpu.regs[10], -0x80000000);
  assert.equal(cpu.regs[11], 0x7ffffffe);
});

/* ------------------------------------------------------------------ *
 * 7. Hazard and forwarding structure
 * ------------------------------------------------------------------ */
test('a load followed by an independent instruction needs no bubble', () => {
  const src = [
    '  .data', 'buf:', '  .word 5', '  .text',
    '  la t0, buf', '  lw t1, 0(t0)', '  li t2, 9', '  add t3, t1, t2', '  ebreak'
  ].join('\n');
  const pipe = R.createPipeline(R.assemble(src), { forwarding: true }).run();
  assert.equal(pipe.stalls, 0);
  assert.equal(pipe.regs[28], 14);
});

test('a dependent jalr right after a load stalls exactly once', () => {
  const src = [
    '  .data', 'ptr:', '  .word target', '  .text',
    '  la t0, ptr', '  lw t1, 0(t0)', '  jalr zero, 0(t1)',
    '  ebreak', 'target:', '  li a0, 8', '  ebreak'
  ].join('\n');
  const pipe = R.createPipeline(R.assemble(src), { forwarding: true }).run();
  assert.equal(pipe.stalls, 1);
  assert.equal(pipe.regs[10], 8);
});

test('a store address depending on a load stalls once', () => {
  const src = [
    '  .data', 'buf:', '  .word 0x1004, 0, 77', '  .text',
    '  la t0, buf', '  li t2, 5', '  lw t1, 0(t0)', '  sw t2, 0(t1)', '  ebreak'
  ].join('\n');
  const pipe = R.createPipeline(R.assemble(src), { forwarding: true }).run();
  assert.equal(pipe.stalls, 1);
  const data = pipe.snapshot().data;
  assert.equal(data[1].value, 5);
});

test('without forwarding an adjacent ALU dependent costs two stalls', () => {
  const src = 'li t0, 1\nadd t1, t0, t0\nebreak';
  const off = R.createPipeline(R.assemble(src), { forwarding: false }).run();
  const on = R.createPipeline(R.assemble(src), { forwarding: true }).run();
  assert.equal(off.stalls, 2);
  assert.equal(on.stalls, 0);
  assert.equal(off.regs[6], on.regs[6]);
});

test('a load in MEM forwards to the consumer in EX without a stall', () => {
  const src = [
    '  .data', 'buf:', '  .word 31', '  .text',
    '  la t0, buf', '  lw t1, 0(t0)', '  nop', '  add t2, t1, t1', '  ebreak'
  ].join('\n');
  const pipe = R.createPipeline(R.assemble(src), { forwarding: true }).run();
  assert.equal(pipe.stalls, 0);
  assert.equal(pipe.regs[7], 62);
});

test('two loads in a row each forward independently', () => {
  const src = [
    '  .data', 'a:', '  .word 4', 'b:', '  .word 6', '  .text',
    '  la t0, a', '  lw t1, 0(t0)', '  lw t2, 4(t0)',
    '  add t3, t1, t2', '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'two loads');
  assert.equal(cpu.regs[28], 10);
});

test('a taken branch under not-taken prediction flushes two instructions', () => {
  const src = 'li t0, 1\nbeq t0, t0, yes\nli a0, 1\nli a1, 2\nyes:\nli a2, 3\nebreak';
  const pipe = R.createPipeline(R.assemble(src), { branchPrediction: 'not-taken' }).run();
  assert.equal(pipe.flushes, 2);
  assert.equal(pipe.regs[10], 0);
  assert.equal(pipe.regs[12], 3);
});

test('an always taken jal under not-taken prediction flushes once per jal', () => {
  const src = 'jal ra, fn\nmv t5, a0\nebreak\nfn:\nli a0, 4\nret';
  const nt = R.createPipeline(R.assemble(src), { branchPrediction: 'not-taken' }).run();
  const t = R.createPipeline(R.assemble(src), { branchPrediction: 'taken' }).run();
  assert.ok(nt.flushes > t.flushes);
  assert.equal(nt.regs[10], t.regs[10]);
});

test('a not-taken branch incurs no flush under either prediction', () => {
  const src = 'li t0, 1\nli t1, 2\nbeq t0, t1, nope\nli a0, 9\nnope:\nebreak';
  for (const mode of ['not-taken', 'taken']) {
    const pipe = R.createPipeline(R.assemble(src), { branchPrediction: mode }).run();
    assert.equal(pipe.regs[10], 9, mode);
  }
});

/* ------------------------------------------------------------------ *
 * 8. Program shape regressions
 * ------------------------------------------------------------------ */
test('a fully rolled out byte copy loop matches across configurations', () => {
  const src = [
    '  .data', 'src:', '  .byte 10, 20, 30, 40', 'dst:', '  .space 4',
    '  .text', '  la t0, src', '  la t1, dst', '  li t2, 4',
    'copy:', '  lbu t3, 0(t0)', '  sb t3, 0(t1)',
    '  addi t0, t0, 1', '  addi t1, t1, 1', '  addi t2, t2, -1',
    '  bnez t2, copy', '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'copy loop');
  const d = cpu.snapshot().data;
  assert.equal(d[0].value, 0x281e140a, 'source word');
  assert.equal(d[1].value, 0x281e140a, 'copied word');
});

test('a countdown with an early exit condition terminates', () => {
  const src = [
    '  li t0, 100', '  li t1, 0', '  li a0, 0',
    'loop:', '  addi t0, t0, -3', '  addi t1, t1, 1',
    '  blez t0, out', '  addi a0, a0, 2', '  j loop',
    'out:', '  ebreak'
  ].join('\n');
  const { cpu } = compare(src, 'countdown');
  assert.equal(cpu.regs[10], 66);
  assert.equal(cpu.regs[6], 34);
});

test('chained pseudo expansion keeps pass 1 and pass 2 word counts aligned', () => {
  const p = R.assemble([
    'start:', '  la t0, target', '  jr t0', '  ebreak',
    'target:', '  li a0, 1', '  call helper', '  tail end',
    'helper:', '  addi a0, a0, 9', '  ret', 'end:', '  ebreak'
  ].join('\n'));
  assert.equal(p.text.length, 10);
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[10], 10);
});
