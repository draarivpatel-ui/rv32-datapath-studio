'use strict';
/* Adversarial regression tests: every case below was a reproduced
 * defect from the hostile audit, now locked in. */

const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rv32.js');

function runBoth(src, pipeOpts) {
  const prog = R.assemble(src);
  const cpu = R.createCPU(prog).run();
  const pipe = R.createPipeline(prog, pipeOpts || {}).run();
  return { prog, cpu, pipe };
}

/* ------------------------------------------------------------------ *
 * 1. R-type shifts must use the rs2 register VALUE, not the field.
 * ------------------------------------------------------------------ */
test('R-type sll/srl/sra shift by the rs2 register value', () => {
  const { cpu, pipe } = runBoth(
    'li t0, 1024\nli t1, 3\nsll a0, t0, t1\nsrl a1, t0, t1\nsra a2, t0, t1\nebreak');
  assert.equal(cpu.regs[10], 8192);
  assert.equal(cpu.regs[11], 128);
  assert.equal(cpu.regs[12], 128);
  assert.equal(pipe.regs[10], cpu.regs[10]);
  assert.equal(pipe.regs[11], cpu.regs[11]);
  assert.equal(pipe.regs[12], cpu.regs[12]);
});

test('R-type shift sweep: every register-number vs value mismatch case', () => {
  // rs2 field numbers that do not equal (value & 31) catch the old bug.
  const cases = [[5, 1], [6, 3], [7, 2], [11, 7], [31, 12]];
  for (const [field, val] of cases) {
    const src = 'li s1, 1024\nli x' + field + ', ' + val +
      '\nsll a0, s1, x' + field + '\nebreak';
    const { cpu, pipe } = runBoth(src);
    const want = (1024 << (val & 31)) | 0;
    assert.equal(cpu.regs[10], want, 'x' + field + '=' + val + ' functional');
    assert.equal(pipe.regs[10], want, 'x' + field + '=' + val + ' pipeline');
  }
});

test('I-type shift-immediate forms still use the shamt field', () => {
  const { cpu } = runBoth('li t0, 1024\nslli a0, t0, 4\nsrli a1, t0, 4\nsrai a2, t0, 4\nebreak');
  assert.equal(cpu.regs[10], 16384);
  assert.equal(cpu.regs[11], 64);
  assert.equal(cpu.regs[12], 64);
});

/* ------------------------------------------------------------------ *
 * 2. Pipeline default maxCycles matches the functional maxSteps.
 * ------------------------------------------------------------------ */
test('default budgets agree: a 3000-iteration loop retires identically', () => {
  const src = 'li t0, 3000\nloop:\naddi t0, t0, -1\nbnez t0, loop\nmv a0, t0\nebreak';
  const { cpu, pipe } = runBoth(src);
  assert.equal(pipe.retired, cpu.retired);
  assert.equal(pipe.done, true);
});

/* ------------------------------------------------------------------ *
 * 3. Running off the end of .text: identical retired counts + halted.
 * ------------------------------------------------------------------ */
test('runoff programs report identical retired counts and halt flags', () => {
  for (const src of ['nop', '']) {
    const prog = R.assemble(src);
    const cpu = R.createCPU(prog).run();
    const pipe = R.createPipeline(prog).run();
    assert.equal(cpu.retired, pipe.retired, JSON.stringify(src));
    assert.equal(cpu.halted, true);
    assert.equal(pipe.halted, true);
    assert.equal(pipe.done, true);
  }
});

/* ------------------------------------------------------------------ *
 * 4. Out-of-range and odd immediates are rejected, not truncated.
 * ------------------------------------------------------------------ */
test('out-of-range immediates throw instead of silently truncating', () => {
  const bad = [
    'addi t0, t1, 3000', 'addi t0, t1, -3000', 'addi t0, t1, 2048',
    'slli t0, t1, 40', 'slli t0, t1, 32', 'srai t0, t1, -1',
    'jal ra, 0x200000', 'beq x0, x0, 5000',
    'sw t0, 4096(t1)', 'lw t0, -3000(t1)', 'jalr t0, 4096(t1)',
    'lui t0, 0x1fffff', 'auipc t0, 0x200000'
  ];
  for (const line of bad) {
    assert.throws(() => R.assemble(line), /out of range/, line);
  }
});

test('odd branch and jump offsets are rejected', () => {
  assert.throws(() => R.assemble('beq x0, x0, 3'), /halfword aligned/);
  assert.throws(() => R.assemble('jal ra, 7'), /halfword aligned/);
});

test('boundary immediates still assemble correctly', () => {
  const p = R.assemble('addi t0, x0, 2047\naddi t1, x0, -2048\nslli t2, t0, 31\nlui t3, 0xfffff\nebreak');
  assert.equal(p.text.length, 5);
});

/* ------------------------------------------------------------------ *
 * 5. Operand-count violations are rejected.
 * ------------------------------------------------------------------ */
test('wrong operand counts throw on base and pseudo instructions', () => {
  const bad = [
    'ebreak 1, 2', 'ecall foo', 'nop garbage', 'ret foo', 'j a, b',
    'addi t0, t1, 5, 99', 'mv t0, t1, t2', 'sw t0, 0(t1), 99',
    'lw t0, 0(t1), 7', 'beq t0, t1', 'li t0', 'call a, b', 'jal ra, a, b',
    'jalr t0, t1, t2'
  ];
  for (const line of bad) {
    assert.throws(() => R.assemble(line), /operand|expects/, line);
  }
});

test('correct operand counts still assemble', () => {
  const p = R.assemble('nop\nret\necall\nebreak');
  assert.equal(p.text.length, 4);
});

/* ------------------------------------------------------------------ *
 * 6/7. Labels on one line, before directives, and .equ collisions.
 * ------------------------------------------------------------------ */
test('multiple labels on one line all bind', () => {
  const p = R.assemble('foo: bar: nop\njal ra, bar\nebreak');
  assert.equal(p.labels.foo, 0);
  assert.equal(p.labels.bar, 0);
});

test('labels before section/equ/globl directives are defined', () => {
  const p1 = R.assemble('foo: .data\n.word 1\n.text\nla t0, foo\nebreak');
  assert.equal(typeof p1.labels.foo, 'number');
  const p2 = R.assemble('foo: .equ bar, 5\naddi t0, x0, bar\nebreak');
  assert.equal(p2.labels.foo, 0);
  const p3 = R.assemble('foo: .globl bar\nnop\nebreak');
  assert.equal(p3.labels.foo, 0);
});

test('.equ colliding with a label or another .equ is an error', () => {
  assert.throws(() => R.assemble('foo: nop\n.equ foo, 12\njal ra, foo\nebreak'),
    /redefines existing symbol/);
  assert.throws(() => R.assemble('.equ a, 1\n.equ a, 2\naddi t0, x0, a\nebreak'),
    /redefines existing symbol/);
});

/* ------------------------------------------------------------------ *
 * 8/9/10. Data directive validation.
 * ------------------------------------------------------------------ */
test('.space/.zero resolve symbols and reject bad sizes', () => {
  const p = R.assemble('.data\n.equ SZ, 4\n.space SZ\nX: .word 1\n.text\nla t0, X\nebreak');
  assert.equal(p.labels.X - R.DATA_BASE, 4);
  assert.throws(() => R.assemble('.data\n.space -5'), /out of range/);
  assert.throws(() => R.assemble('.data\n.space nosuchsym'), /unknown symbol/);
  assert.throws(() => R.assemble('.data\n.space 300000'), /out of range/);
});

test('.byte/.half/.word reject out-of-range values', () => {
  assert.throws(() => R.assemble('.data\n.byte 300'), /out of range/);
  assert.throws(() => R.assemble('.data\n.byte -200'), /out of range/);
  assert.throws(() => R.assemble('.data\n.half 70000'), /out of range/);
  assert.throws(() => R.assemble('.data\n.word 0x1FFFFFFFF'), /out of range/);
  const p = R.assemble('.data\n.byte 255\n.byte -128\n.half 65535\n.word 0xFFFFFFFF\n.word -2147483648');
  assert.equal(p.data[0], 255);
  assert.equal(p.data[1], 128);
});

test('.align/.balign/.p2align validate arguments', () => {
  assert.throws(() => R.assemble('.data\n.align -1'), /out of range/);
  assert.throws(() => R.assemble('.data\n.align 33'), /out of range/);
  assert.throws(() => R.assemble('.data\n.balign 0'), /power of two/);
  assert.throws(() => R.assemble('.data\n.balign 3'), /power of two/);
  const p = R.assemble('.data\n.byte 1,2,3\n.align 2\nX: .word 0x11223344');
  assert.equal(p.labels.X - R.DATA_BASE, 4);
  assert.equal(p.data[4], 0x44);
  assert.equal(p.data[7], 0x11);
});

test('.ascii requires quoted strings; single-quoted forms work', () => {
  assert.throws(() => R.assemble('.data\n.ascii unquoted'), /quoted string/);
  const p = R.assemble(".data\n.ascii '#ok'\n.asciz 'a'");
  assert.deepEqual(Array.from(p.data.slice(0, 4)), [35, 111, 107, 97]);
});

/* ------------------------------------------------------------------ *
 * 11. Comment stripping respects single-quoted literals.
 * ------------------------------------------------------------------ */
test('comment characters inside single quotes are literal', () => {
  const p = R.assemble(".data\n.byte '#'\n.byte ';'\n.byte '/'\n.text\nebreak");
  assert.deepEqual(Array.from(p.data), [35, 59, 47]);
  const p2 = R.assemble("li t0, '#' # real comment\nli t1, ';' ; another\nebreak");
  const cpu = R.createCPU(p2).run();
  assert.equal(cpu.regs[5], 35);
  assert.equal(cpu.regs[6], 59);
});

test('real comments still strip', () => {
  const p = R.assemble('li t0, 1 # comment\nli t1, 2 ; comment\nli t2, 3 // comment\nebreak');
  assert.equal(p.text.length, 4);
});

/* ------------------------------------------------------------------ *
 * 12. controlSignals: aluSrc true for stores (rs1 + imm addressing).
 * ------------------------------------------------------------------ */
test('controlSignals().aluSrc is true for stores', () => {
  const prog = R.assemble('sw t0, 4(t1)\nsh t0, 4(t1)\nsb t0, 4(t1)\nlw t0, 4(t1)\nadd t0, t1, t2\nebreak');
  assert.equal(R.controlSignals(prog.text[0].decoded || R.decode(prog.text[0].word)).aluSrc, true);
  assert.equal(R.controlSignals(R.decode(prog.text[1].word)).aluSrc, true);
  assert.equal(R.controlSignals(R.decode(prog.text[2].word)).aluSrc, true);
  assert.equal(R.controlSignals(R.decode(prog.text[3].word)).aluSrc, true);
  assert.equal(R.controlSignals(R.decode(prog.text[4].word)).aluSrc, false);
});

/* ------------------------------------------------------------------ *
 * Cross-cutting: the shift fix must not break forwarding paths.
 * ------------------------------------------------------------------ */
test('R-type shifts forward correctly through the pipeline', () => {
  // Produce rs2 value via ALU op immediately before the shift.
  const src = 'li t0, 8\nli t1, 2\nadd t1, t1, t0\nsll a0, t0, t1\nsrl a1, t0, t1\nebreak';
  for (const fwd of [true, false]) {
    const prog = R.assemble(src);
    const cpu = R.createCPU(prog).run();
    const pipe = R.createPipeline(prog, { forwarding: fwd }).run();
    assert.equal(pipe.regs[10], cpu.regs[10], 'forwarding=' + fwd);
    assert.equal(cpu.regs[10], 8 << 10);
  }
});
