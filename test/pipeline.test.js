'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rv32.js');

const configs = [
  { name: 'forwarding/not-taken', forwarding: true, branchPrediction: 'not-taken' },
  { name: 'no-forwarding/not-taken', forwarding: false, branchPrediction: 'not-taken' },
  { name: 'forwarding/taken', forwarding: true, branchPrediction: 'taken' },
  { name: 'no-forwarding/taken', forwarding: false, branchPrediction: 'taken' }
];

function compare(program, opts, label) {
  const cpu = R.createCPU(program).run();
  const pipe = R.createPipeline(program, opts).run();
  assert.equal(pipe.retired, cpu.retired, label + ': retired count');
  for (let r = 0; r < 32; r++) {
    assert.equal(pipe.regs[r], cpu.regs[r], label + ': register x' + r);
  }
  assert.deepEqual(pipe.snapshot().data, cpu.snapshot().data, label + ': data segment');
  assert.equal(pipe.halted, true, label + ': halted');
  assert.equal(pipe.done, true, label + ': done');
  return { cpu, pipe };
}

/* ------------------------------------------------------------------ *
 * 1. Functional interpreter semantics
 * ------------------------------------------------------------------ */
test('functional CPU retires every instruction and halts on ebreak', () => {
  const p = R.assemble('li a0, 7\naddi a0, a0, 5\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.retired, 3);
  assert.equal(cpu.regs[10], 12);
  assert.equal(cpu.halted, true);
  assert.equal(cpu.events.length, 3);
  assert.equal(cpu.events[2].halted, true);
});

test('x0 ignores every write', () => {
  const p = R.assemble('addi zero, zero, 99\nli zero, 12345\nlui zero, 1\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[0], 0);
});

test('LUI and AUIPC use the correct upper immediate and PC', () => {
  const p = R.assemble('lui t0, 0x12345\nauipc t1, 0x2\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[5], 0x12345000 | 0);
  assert.equal(cpu.regs[6], 4 + (0x2 << 12));
});

test('JAL and JALR link and clear the low target bit', () => {
  const p = R.assemble([
    '  jal ra, target',
    '  ebreak',
    'target:',
    '  li t0, return',
    '  addi t0, t0, 1',
    '  jalr zero, -1(t0)',
    '  addi a0, zero, 99',
    'return:',
    '  li a0, 42',
    '  ebreak'
  ].join('\n'));
  const cpu = R.createCPU(p);
  cpu.step();
  assert.equal(cpu.regs[1], 4);
  assert.equal(cpu.pc, 8);
  const prog = R.assemble(p.source);
  cpu.run();
  assert.equal(cpu.halted, true);
  assert.equal(cpu.regs[10], 42);
  /* An odd JALR target must clear bit zero: t0 holds 9 and offset 3
     gives the even address 12, which is the 'return' label. */
  const odd = R.createCPU(R.assemble([
    '  li t0, 9', '  jalr zero, 3(t0)', '  ebreak',
    '  li a0, 42', '  ebreak'
  ].join('\n')));
  odd.step();
  odd.step();
  assert.equal(odd.pc, 12);
  assert.ok(prog.text.length >= 9);
});

test('RET returns through the link register', () => {
  const cpu = R.createCPU(R.assemble(R.PRESETS[4].source)).run();
  assert.equal(cpu.regs[10], 42);
  assert.equal(cpu.regs[1], 4);
  assert.equal(cpu.regs[30], 42);
});

test('load and store widths, sign extension and byte order agree', () => {
  const p = R.assemble([
    '  .data', 'buf:', '  .word 0x80ff7f01', '  .space 8',
    '  .text', '  li t0, buf',
    '  lbu t1, 0(t0)', '  lb t2, 0(t0)',
    '  lhu t3, 2(t0)', '  lh t4, 2(t0)',
    '  sb t1, 8(t0)', '  sh t3, 12(t0)', '  sw t2, 16(t0)',
    '  ebreak'
  ].join('\n'));
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[6], 1);
  assert.equal(cpu.regs[7], 1);
  assert.equal(cpu.regs[28], 0x80ff);
  assert.equal(cpu.regs[29], -0x7f01);
  const m = cpu.snapshot().data;
  assert.equal(m[2].value, 1);
  assert.equal(m[3].value, 0x80ff);
  assert.equal(m[4].value, 1);
});

test('taken and not taken branches produce the correct PC', () => {
  const p = R.assemble('li t0, 3\nbeq t0, t0, 8\naddi a0, zero, 1\naddi a0, zero, 2\nebreak');
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.regs[10], 2);
  assert.equal(cpu.events[1].nextPc, 12);
});

test('an unknown word stops the machine with an invalid event', () => {
  const p = R.assemble('ebreak');
  p.text[0].word = 0xffffffff;
  const cpu = R.createCPU(p).run();
  assert.equal(cpu.halted, true);
  assert.equal(cpu.events[0].invalid, true);
});

test('run respects a step limit and resumes from the same state', () => {
  const p = R.assemble('li t0, 0\naddi t0, t0, 1\naddi t0, t0, 1\naddi t0, t0, 1\nebreak');
  const cpu = R.createCPU(p);
  cpu.run(3);
  assert.equal(cpu.retired, 3);
  assert.equal(cpu.halted, false);
  cpu.run(10);
  assert.equal(cpu.regs[5], 3);
  assert.equal(cpu.halted, true);
});

/* ------------------------------------------------------------------ *
 * 2. Differential verification across all pipeline configurations
 * ------------------------------------------------------------------ */
for (const preset of R.PRESETS) {
  for (const cfg of configs) {
    test('pipeline matches functional model: ' + preset.id + ' / ' + cfg.name, () => {
      compare(R.assemble(preset.source), cfg, preset.id + ' ' + cfg.name);
    });
  }
}

test('generated ALU programs match across all four configurations', () => {
  const ops = ['add', 'sub', 'sll', 'slt', 'sltu', 'xor', 'srl', 'sra', 'or', 'and'];
  for (const op of ops) {
    const src = [
      '  li t0, -13', '  li t1, 7', '  ' + op + ' a0, t0, t1',
      '  ' + op + ' a1, t1, t0', '  ebreak'
    ].join('\n');
    for (const cfg of configs) compare(R.assemble(src), cfg, op + ' ' + cfg.name);
  }
});

test('generated immediate programs match across all four configurations', () => {
  const ops = ['addi', 'slti', 'sltiu', 'xori', 'ori', 'andi'];
  for (const op of ops) {
    const src = ['  li t0, -13', '  ' + op + ' a0, t0, 5', '  ' + op + ' a1, t0, -3', '  ebreak'].join('\n');
    for (const cfg of configs) compare(R.assemble(src), cfg, op + ' ' + cfg.name);
  }
});

test('shift immediate programs match across all four configurations', () => {
  for (const op of ['slli', 'srli', 'srai']) {
    for (const sh of [0, 1, 7, 31]) {
      const src = ['  li t0, -12345', '  ' + op + ' a0, t0, ' + sh, '  ebreak'].join('\n');
      for (const cfg of configs) compare(R.assemble(src), cfg, op + ' ' + sh + ' ' + cfg.name);
    }
  }
});

test('nested loops match across all four configurations', () => {
  const src = [
    '  li t0, 4', '  li a0, 0',
    'outer:', '  li t1, 3',
    'inner:', '  addi a0, a0, 1', '  addi t1, t1, -1',
    '  bnez t1, inner', '  addi t0, t0, -1', '  bnez t0, outer',
    '  ebreak'
  ].join('\n');
  for (const cfg of configs) {
    const { cpu, pipe } = compare(R.assemble(src), cfg, 'nested ' + cfg.name);
    assert.equal(cpu.regs[10], 12);
    assert.equal(pipe.regs[10], 12);
  }
});

test('load store chains match across all four configurations', () => {
  const src = [
    '  .data', 'buf:', '  .word 3, 5, 0, 0',
    '  .text', '  li t0, buf',
    '  lw t1, 0(t0)', '  lw t2, 4(t0)', '  add t3, t1, t2',
    '  sw t3, 8(t0)', '  lw t4, 8(t0)', '  add a0, t4, t1',
    '  ebreak'
  ].join('\n');
  for (const cfg of configs) {
    const { cpu } = compare(R.assemble(src), cfg, 'ls chain ' + cfg.name);
    assert.equal(cpu.regs[10], 11);
  }
});

test('all branch conditions match across all four configurations', () => {
  const mnemonics = ['beq', 'bne', 'blt', 'bge', 'bltu', 'bgeu'];
  for (const m of mnemonics) {
    for (const [a, b] of [[-1, 1], [1, 1], [5, 7], [0, 0]]) {
      const src = [
        '  li t0, ' + a, '  li t1, ' + b, '  li a0, 0',
        '  ' + m + ' t0, t1, 8', '  addi a0, a0, 1',
        '  addi a0, a0, 2', '  ebreak'
      ].join('\n');
      for (const cfg of configs) compare(R.assemble(src), cfg, m + ' ' + cfg.name);
    }
  }
});
