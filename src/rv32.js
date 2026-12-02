/* rv32-datapath-studio: zero-dependency RV32I assembler, disassembler and pipeline simulator.
   Works in Node (module.exports) and in the browser (window.RV32). */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RV32 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TEXT_BASE = 0;
  var DATA_BASE = 0x00001000;
  var MEM_SIZE = 65536;
  var EBREAK = 0x00100073;

  function u32(v) { return v >>> 0; }
  function i32(v) { return v | 0; }
  function sx(v, bits) {
    var m = 1 << (bits - 1);
    return ((v ^ m) - m) | 0;
  }
  function sx12(v) { return sx(v & 0xfff, 12); }
  function sx13(v) { return sx(v & 0x1fff, 13); }
  function sx21(v) { return sx(v & 0x1fffff, 21); }
  function hex32(v) { return '0x' + (v >>> 0).toString(16).padStart(8, '0'); }
  function hexN(v, n) { return '0x' + (v >>> 0).toString(16).padStart(n, '0'); }

  var ABI = [
    'zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2',
    's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5',
    'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7',
    's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6'
  ];
  var REG_MAP = Object.create(null);
  (function () {
    for (var i = 0; i < 32; i++) {
      REG_MAP['x' + i] = i;
      REG_MAP[ABI[i]] = i;
      REG_MAP[ABI[i].toUpperCase()] = i;
    }
    REG_MAP.fp = 8; REG_MAP.FP = 8;
  })();

  function regName(n, opts) {
    if (opts && opts.xNames) return 'x' + n;
    return ABI[n] || ('x' + n);
  }
  function parseReg(tok) {
    if (tok == null) return -1;
    var t = String(tok).trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(REG_MAP, t)) return REG_MAP[t];
    return -1;
  }

  /* ------------------------------------------------------------------ *
   * Decoder: turns a 32-bit word into a rich semantic description.
   * ------------------------------------------------------------------ */
  function decode(word) {
    word = word >>> 0;
    var opcode = word & 0x7f;
    var rd = (word >>> 7) & 31;
    var f3 = (word >>> 12) & 7;
    var rs1 = (word >>> 15) & 31;
    var rs2 = (word >>> 20) & 31;
    var f7 = (word >>> 25) & 0x7f;
    var immI = sx12(word >>> 20);
    var immS = sx12(((word >>> 25) << 5) | ((word >>> 7) & 0x1f));
    var immB = sx13(
      (((word >>> 31) & 1) << 12) |
      (((word >>> 7) & 1) << 11) |
      (((word >>> 25) & 0x3f) << 5) |
      (((word >>> 8) & 0xf) << 1)
    );
    var immU = (word & 0xfffff000) | 0;
    var immJ = sx21(
      (((word >>> 31) & 1) << 20) |
      (((word >>> 12) & 0xff) << 12) |
      (((word >>> 20) & 1) << 11) |
      (((word >>> 21) & 0x3ff) << 1)
    );

    var d = {
      word: word, opcode: opcode, rd: rd, rs1: rs1, rs2: rs2,
      funct3: f3, funct7: f7, shamt: rs2, imm: 0,
      kind: 'unknown', mnemonic: '.word', aluOp: null,
      writesRd: false, readsRs1: false, readsRs2: false,
      isLoad: false, isStore: false, isBranch: false, isJump: false,
      isSystem: false, halt: false, isShift: false,
      memWidth: 0, loadUnsigned: false, unsignedCmp: false,
      branchOp: null, link: false, linkPc: false
    };

    switch (opcode) {
      case 0x37: /* LUI */
        d.kind = 'lui'; d.mnemonic = 'lui'; d.imm = immU; d.writesRd = true; break;
      case 0x17: /* AUIPC */
        d.kind = 'auipc'; d.mnemonic = 'auipc'; d.imm = immU;
        d.writesRd = true; d.linkPc = true; break;
      case 0x6f: /* JAL */
        d.kind = 'jal'; d.mnemonic = 'jal'; d.imm = immJ; d.isJump = true;
        d.writesRd = true; d.link = true; break;
      case 0x67: /* JALR */
        d.kind = 'jalr'; d.mnemonic = 'jalr'; d.imm = immI; d.isJump = true;
        d.writesRd = true; d.link = true; d.readsRs1 = true;
        if (f3 !== 0) d.kind = 'unknown';
        break;
      case 0x63: { /* branches */
        var names = { 0: 'beq', 1: 'bne', 4: 'blt', 5: 'bge', 6: 'bltu', 7: 'bgeu' };
        if (!Object.prototype.hasOwnProperty.call(names, f3)) break;
        d.kind = 'branch'; d.mnemonic = names[f3]; d.branchOp = names[f3].toUpperCase();
        d.imm = immB; d.isBranch = true; d.readsRs1 = true; d.readsRs2 = true;
        d.unsignedCmp = (f3 === 6 || f3 === 7);
        break;
      }
      case 0x03: { /* loads */
        var ln = { 0: 'lb', 1: 'lh', 2: 'lw', 4: 'lbu', 5: 'lhu' };
        if (!ln[f3]) break;
        d.kind = 'load'; d.mnemonic = ln[f3]; d.imm = immI;
        d.isLoad = true; d.writesRd = true; d.readsRs1 = true;
        d.memWidth = (f3 === 0 || f3 === 4) ? 1 : (f3 === 1 || f3 === 5) ? 2 : 4;
        d.loadUnsigned = (f3 === 4 || f3 === 5);
        break;
      }
      case 0x23: { /* stores */
        var sn = { 0: 'sb', 1: 'sh', 2: 'sw' };
        if (!sn[f3]) break;
        d.kind = 'store'; d.mnemonic = sn[f3]; d.imm = immS;
        d.isStore = true; d.readsRs1 = true; d.readsRs2 = true;
        d.memWidth = f3 === 0 ? 1 : f3 === 1 ? 2 : 4;
        break;
      }
      case 0x13: { /* register-immediate ALU */
        var iAlu = { 0: 'ADDI', 2: 'SLTI', 3: 'SLTIU', 4: 'XORI', 6: 'ORI', 7: 'ANDI' };
        if (f3 === 1) {
          if (f7 !== 0) break;
          d.kind = 'alu'; d.mnemonic = 'slli'; d.aluOp = 'SLL'; d.isShift = true;
        } else if (f3 === 5) {
          if (f7 === 0) { d.kind = 'alu'; d.mnemonic = 'srli'; d.aluOp = 'SRL'; }
          else if (f7 === 0x20) { d.kind = 'alu'; d.mnemonic = 'srai'; d.aluOp = 'SRA'; }
          else break;
          d.isShift = true;
        } else if (iAlu[f3]) {
          d.kind = 'alu'; d.mnemonic = iAlu[f3].toLowerCase(); d.aluOp = iAlu[f3];
          d.unsignedCmp = (f3 === 3);
        } else break;
        d.imm = immI; d.writesRd = true; d.readsRs1 = true;
        break;
      }
      case 0x33: { /* register-register ALU */
        var rAlu = { 0: 'ADD', 1: 'SLL', 2: 'SLT', 3: 'SLTU', 4: 'XOR', 5: 'SRL', 6: 'OR', 7: 'AND' };
        var op = rAlu[f3];
        if (!op) break;
        if (f3 === 0 && f7 === 0x20) op = 'SUB';
        else if (f3 === 5 && f7 === 0x20) op = 'SRA';
        else if (f7 !== 0) break;
        d.kind = 'alu'; d.mnemonic = op.toLowerCase(); d.aluOp = op;
        d.writesRd = true; d.readsRs1 = true; d.readsRs2 = true;
        d.unsignedCmp = (f3 === 3);
        break;
      }
      case 0x73: /* system */
        /* ECALL and EBREAK are exact encodings: funct3 must be zero and the
           rd and rs1 fields must both name x0. Any other funct3 selects a
           CSR operation, which never halts. */
        if (f3 === 0 && rd === 0 && rs1 === 0) {
          if (immI === 0 || immI === 1) {
            d.kind = 'system'; d.isSystem = true;
            if (immI === 1) { d.mnemonic = 'ebreak'; d.halt = true; }
            else { d.mnemonic = 'ecall'; }
          }
        } else if (f3 >= 1 && f3 <= 3 || f3 >= 5) {
          var cn = { 1: 'csrrw', 2: 'csrrs', 3: 'csrrc',
            5: 'csrrwi', 6: 'csrrsi', 7: 'csrrci' };
          d.kind = 'system'; d.isSystem = true; d.mnemonic = cn[f3];
          d.csr = (word >>> 20) & 0xfff;
        }
        break;
      default:
        break;
    }
    if (d.kind === 'unknown') d.mnemonic = '.word';
    return d;
  }

  /* ------------------------------------------------------------------ *
   * Disassembler formatting.
   * ------------------------------------------------------------------ */
  function formatAsm(d, opts) {
    var rn = function (r) { return regName(r, opts); };
    switch (d.kind) {
      case 'lui': case 'auipc':
        return d.mnemonic + ' ' + rn(d.rd) + ', ' + (d.imm >>> 12 & 0xfffff);
      case 'jal':
        return 'jal ' + rn(d.rd) + ', ' + d.imm;
      case 'jalr':
        return 'jalr ' + rn(d.rd) + ', ' + d.imm + '(' + rn(d.rs1) + ')';
      case 'branch':
        return d.mnemonic + ' ' + rn(d.rs1) + ', ' + rn(d.rs2) + ', ' + d.imm;
      case 'load':
        return d.mnemonic + ' ' + rn(d.rd) + ', ' + d.imm + '(' + rn(d.rs1) + ')';
      case 'store':
        return d.mnemonic + ' ' + rn(d.rs2) + ', ' + d.imm + '(' + rn(d.rs1) + ')';
      case 'alu':
        if (d.isShift) {
          return d.mnemonic + ' ' + rn(d.rd) + ', ' + rn(d.rs1) + ', ' + d.shamt;
        }
        return d.mnemonic + ' ' + rn(d.rd) + ', ' + rn(d.rs1) + ', ' +
          (d.readsRs2 ? rn(d.rs2) : String(d.imm));
      case 'system':
        if (d.csr !== undefined) {
          var immForm = d.funct3 >= 5;
          return d.mnemonic + ' ' + rn(d.rd) + ', 0x' + d.csr.toString(16) + ', ' +
            (immForm ? String(d.rs1) : rn(d.rs1));
        }
        return d.mnemonic;
      default:
        return '.word ' + hex32(d.word);
    }
  }

  function disassemble(word, opts) {
    return formatAsm(decode(word), opts);
  }

  function disassembleProgram(program, opts) {
    var out = [];
    for (var i = 0; i < program.text.length; i++) {
      var t = program.text[i];
      out.push({
        addr: t.addr, word: t.word,
        asm: formatAsm(decode(t.word), opts),
        line: t.line, source: t.source, pseudo: t.pseudo || null
      });
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Encoding helpers (return an unsigned 32-bit machine word).
   * ------------------------------------------------------------------ */
  function encR(opcode, f7, rs2, rs1, f3, rd) {
    return u32((f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | opcode);
  }
  function encI(opcode, rd, f3, rs1, imm) {
    return u32(((imm & 0xfff) << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | opcode);
  }
  function encS(opcode, f3, rs1, rs2, imm) {
    var v = imm & 0xfff;
    return u32(((v >>> 5) << 25) | (rs2 << 20) | (rs1 << 15) |
      (f3 << 12) | ((v & 0x1f) << 7) | opcode);
  }
  function encB(opcode, f3, rs1, rs2, imm) {
    var v = imm & 0x1fff;
    return u32((((v >>> 12) & 1) << 31) | (((v >>> 5) & 0x3f) << 25) |
      (rs2 << 20) | (rs1 << 15) | (f3 << 12) |
      (((v >>> 1) & 0xf) << 8) | (((v >>> 11) & 1) << 7) | opcode);
  }
  function encU(opcode, rd, imm20) {
    return u32(((imm20 & 0xfffff) << 12) | (rd << 7) | opcode);
  }
  function encJ(opcode, rd, imm) {
    var v = imm & 0x1fffff;
    return u32((((v >>> 20) & 1) << 31) | (((v >>> 1) & 0x3ff) << 21) |
      (((v >>> 11) & 1) << 20) | (((v >>> 12) & 0xff) << 12) |
      (rd << 7) | opcode);
  }

  /* ------------------------------------------------------------------ *
   * Tokenising helpers.
   * ------------------------------------------------------------------ */
  function stripComment(line) {
    var out = '', inDq = false, inSq = false;
    for (var i = 0; i < line.length; i++) {
      var c = line[i], n = line[i + 1];
      if ((inDq || inSq) && c === '\\' && n !== undefined) { out += c + n; i++; continue; }
      if (c === '"' && !inSq) { inDq = !inDq; out += c; continue; }
      if (c === "'" && !inDq) { inSq = !inSq; out += c; continue; }
      if (!inDq && !inSq && (c === '#' || c === ';' || (c === '/' && n === '/'))) break;
      out += c;
    }
    return out;
  }

  function splitArgs(s) {
    s = (s || '').trim();
    if (!s) return [];
    var args = [], cur = '', depth = 0, inDq = false, inSq = false;
    for (var i = 0; i < s.length; i++) {
      var c = s[i], n = s[i + 1];
      if ((inDq || inSq) && c === '\\' && n !== undefined) { cur += c + n; i++; continue; }
      if (c === '"' && !inSq) { inDq = !inDq; cur += c; continue; }
      if (c === "'" && !inDq) { inSq = !inSq; cur += c; continue; }
      var inStr = inDq || inSq;
      if (!inStr && c === '(') depth++;
      if (!inStr && c === ')') depth = Math.max(0, depth - 1);
      if (c === ',' && !inStr && depth <= 0) { args.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim()) args.push(cur.trim());
    return args;
  }

  function parseNum(t) {
    if (typeof t !== 'string') return null;
    var s = t.trim(), sign = 1;
    if (s[0] === '+') s = s.slice(1);
    else if (s[0] === '-') { sign = -1; s = s.slice(1); }
    var v = null;
    if (/^0[xX][0-9a-fA-F]+$/.test(s)) v = parseInt(s.slice(2), 16);
    else if (/^0[bB][01]+$/.test(s)) v = parseInt(s.slice(2), 2);
    else if (/^[0-9]+$/.test(s)) v = parseInt(s, 10);
    else if (/^'(\\.|.)'$/.test(t)) {
      var ch = t.slice(1, -1);
      if (ch[0] === '\\') {
        var map = { n: 10, t: 9, r: 13, '0': 0, '\\': 92, '"': 34, "'": 39 };
        v = map[ch[1]] != null ? map[ch[1]] : ch.charCodeAt(1);
      } else v = ch.charCodeAt(0);
    } else return null;
    /* Untruncated: callers range-check so an oversized literal surfaces
       as an error instead of silently wrapping through |0. */
    return sign * v;
  }

  function parseMem(tok, symbols) {
    var m = /^\s*([+-]?[^()\s]+)?\s*\(\s*([A-Za-z0-9_]+)\s*\)\s*$/.exec(String(tok));
    if (!m) throw new Error('bad memory operand: ' + tok);
    var offTok = m[1] || '0';
    var off = parseNum(offTok);
    if (off === null) off = symval(offTok, symbols);
    var base = parseReg(m[2]);
    if (base < 0) throw new Error('bad base register: ' + m[2]);
    return { off: off, base: base };
  }

  function symval(tok, symbols) {
    var n = parseNum(tok);
    if (n !== null) return n;
    if (typeof tok === 'object' && tok !== null) {
      if ('hi' in tok) {
        var hv = symval(tok.hi, symbols), l = sx12(hv & 0xfff);
        return ((hv - l) >>> 12) & 0xfffff;
      }
      if ('lo' in tok) return sx12(symval(tok.lo, symbols) & 0xfff);
    }
    if (Object.prototype.hasOwnProperty.call(symbols, tok)) return symbols[tok];
    /* Simple additive expressions such as "label + 4" or "SIZE - 1". */
    var expr = /^\s*([A-Za-z_.$][\w.$]*|0[xX][0-9a-fA-F]+|\d+)\s*([+-])\s*([A-Za-z_.$][\w.$]*|0[xX][0-9a-fA-F]+|\d+)\s*$/.exec(String(tok));
    if (expr) {
      var left = symval(expr[1], symbols), right = symval(expr[3], symbols);
      return expr[2] === '+' ? left + right : left - right;
    }
    throw new Error('unknown symbol: ' + tok);
  }

  function targetOffset(tok, pc, symbols) {
    var n = parseNum(tok);
    if (n !== null) return n;
    return symval(tok, symbols) - pc;
  }

  function decodeString(tok) {
    var s = String(tok).trim();
    var q = s[0];
    if ((q === '"' || q === "'") && s[s.length - 1] === q && s.length >= 2) {
      s = s.slice(1, -1);
    } else {
      throw new Error('expected a quoted string: ' + tok);
    }
    var out = [];
    for (var i = 0; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) {
        i++;
        var map = { n: 10, t: 9, r: 13, '0': 0, '\\': 92, '"': 34 };
        out.push(map[s[i]] != null ? map[s[i]] : s.charCodeAt(i));
      } else out.push(s.charCodeAt(i) & 0xff);
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Base-instruction encoder. `a` holds the split source operands.
   * ------------------------------------------------------------------ */
  function needReg(tok) {
    var r = parseReg(tok);
    if (r < 0) throw new Error('bad register operand: ' + tok);
    return r;
  }

  function needArgs(m, a, n) {
    if (a.length !== n) {
      throw new Error(m.toLowerCase() + ' expects ' + n + ' operand' +
        (n === 1 ? '' : 's') + ', got ' + a.length);
    }
  }

  function needRange(v, lo, hi, what) {
    if (v < lo || v > hi) {
      throw new Error(what + ' out of range [' + lo + ', ' + hi + ']: ' + v);
    }
    return v;
  }

  function needEven(v, what) {
    if (v & 1) throw new Error(what + ' must be halfword aligned: ' + v);
    return v;
  }

  function encodeBase(m, a, pc, symbols) {
    m = String(m).toUpperCase();
    var rd, rs1, rs2, mem, off;
    switch (m) {
      /* U-type */
      case 'LUI':
        needArgs(m, a, 2);
        rd = needReg(a[0]);
        return encU(0x37, rd, needRange(symval(a[1], symbols), -524288, 1048575, 'lui immediate'));
      case 'AUIPC':
        needArgs(m, a, 2);
        rd = needReg(a[0]);
        return encU(0x17, rd, needRange(symval(a[1], symbols), -524288, 1048575, 'auipc immediate'));
      /* J-type */
      case 'JAL':
        needArgs(m, a, 2);
        rd = needReg(a[0]); off = targetOffset(a[1], pc, symbols);
        needEven(off, 'jal target offset');
        needRange(off, -1048576, 1048574, 'jal target offset');
        return encJ(0x6f, rd, off);
      /* I-type JALR: jalr rd, off(rs1) */
      case 'JALR':
        needArgs(m, a, 2);
        rd = needReg(a[0]); mem = parseMem(a[1], symbols);
        needRange(mem.off, -2048, 2047, 'jalr offset');
        return encI(0x67, rd, 0, mem.base, mem.off);
      /* B-type */
      case 'BEQ': case 'BNE': case 'BLT': case 'BGE': case 'BLTU': case 'BGEU': {
        needArgs(m, a, 3);
        var bf3 = { BEQ: 0, BNE: 1, BLT: 4, BGE: 5, BLTU: 6, BGEU: 7 }[m];
        rs1 = needReg(a[0]); rs2 = needReg(a[1]);
        off = targetOffset(a[2], pc, symbols);
        needEven(off, 'branch target offset');
        needRange(off, -4096, 4094, 'branch target offset');
        return encB(0x63, bf3, rs1, rs2, off);
      }
      /* Loads: op rd, off(rs1) */
      case 'LB': case 'LH': case 'LW': case 'LBU': case 'LHU': {
        needArgs(m, a, 2);
        var lf3 = { LB: 0, LH: 1, LW: 2, LBU: 4, LHU: 5 }[m];
        rd = needReg(a[0]); mem = parseMem(a[1], symbols);
        needRange(mem.off, -2048, 2047, 'load offset');
        return encI(0x03, rd, lf3, mem.base, mem.off);
      }
      /* Stores: op rs2, off(rs1) */
      case 'SB': case 'SH': case 'SW': {
        needArgs(m, a, 2);
        var sf3 = { SB: 0, SH: 1, SW: 2 }[m];
        rs2 = needReg(a[0]); mem = parseMem(a[1], symbols);
        needRange(mem.off, -2048, 2047, 'store offset');
        return encS(0x23, sf3, mem.base, rs2, mem.off);
      }
      /* I-type ALU */
      case 'ADDI': case 'SLTI': case 'SLTIU': case 'XORI': case 'ORI': case 'ANDI': {
        needArgs(m, a, 3);
        var if3 = { ADDI: 0, SLTI: 2, SLTIU: 3, XORI: 4, ORI: 6, ANDI: 7 }[m];
        rd = needReg(a[0]); rs1 = needReg(a[1]);
        return encI(0x13, rd, if3, rs1, needRange(symval(a[2], symbols), -2048, 2047, m.toLowerCase() + ' immediate'));
      }
      /* Shift-immediate */
      case 'SLLI': case 'SRLI': case 'SRAI': {
        needArgs(m, a, 3);
        var shf3 = { SLLI: 1, SRLI: 5, SRAI: 5 }[m];
        var shf7 = m === 'SRAI' ? 0x20 : 0;
        rd = needReg(a[0]); rs1 = needReg(a[1]);
        var shamt = needRange(symval(a[2], symbols), 0, 31, 'shift amount');
        return encI(0x13, rd, shf3, rs1, shamt | (shf7 << 5));
      }
      /* R-type ALU */
      case 'ADD': case 'SUB': case 'SLL': case 'SLT': case 'SLTU':
      case 'XOR': case 'SRL': case 'SRA': case 'OR': case 'AND': {
        needArgs(m, a, 3);
        var spec = {
          ADD: [0, 0], SUB: [0x20, 0], SLL: [0, 1], SLT: [0, 2], SLTU: [0, 3],
          XOR: [0, 4], SRL: [0, 5], SRA: [0x20, 5], OR: [0, 6], AND: [0, 7]
        }[m];
        rd = needReg(a[0]); rs1 = needReg(a[1]); rs2 = needReg(a[2]);
        return encR(0x33, spec[0], rs2, rs1, spec[1], rd);
      }
      /* System */
      case 'EBREAK': needArgs(m, a, 0); return encI(0x73, 0, 0, 0, 1);
      case 'ECALL': needArgs(m, a, 0); return encI(0x73, 0, 0, 0, 0);
      default:
        throw new Error('cannot encode: ' + m);
    }
  }

  /* ------------------------------------------------------------------ *
   * Pseudo-instruction expansion -> array of base descriptors.
   * Word count is fixed at expansion time so pass 1 and pass 2 agree.
   * ------------------------------------------------------------------ */
  function expand(op, args, line) {
    op = String(op).toUpperCase();
    /* Fixed-arity pseudos fail loudly on missing or extra operands
       instead of silently reading only the positions they expect. */
    var ARITY = {
      NOP: 0, RET: 0, J: 1, JR: 1, CALL: 1, TAIL: 1,
      MV: 2, LI: 2, LA: 2, NOT: 2, NEG: 2, SEQZ: 2, SNEZ: 2,
      BEQZ: 2, BNEZ: 2, BLTZ: 2, BGEZ: 2, BLEZ: 2, BGTZ: 2,
      SGTZ: 2, SLTZ: 2, BGT: 3, BLE: 3, BGTU: 3, BLEU: 3
    };
    if (ARITY[op] !== undefined && args.length !== ARITY[op]) {
      throw new Error(op.toLowerCase() + ' expects ' + ARITY[op] +
        ' operands, got ' + args.length);
    }
    if ((op === 'JAL' || op === 'JALR') && (args.length < 1 || args.length > 2)) {
      throw new Error(op.toLowerCase() + ' expects 1 or 2 operands, got ' + args.length);
    }
    switch (op) {
      case 'NOP':
        return { list: [{ m: 'ADDI', a: ['x0', 'x0', '0'] }], pseudo: 'nop' };
      case 'MV':
        return { list: [{ m: 'ADDI', a: [args[0], args[1], '0'] }], pseudo: 'mv' };
      case 'LI': {
        var t = args[1];
        var n = parseNum(t);
        if (n !== null && n >= -2048 && n <= 2047) {
          return { list: [{ m: 'ADDI', a: [args[0], 'x0', t] }], pseudo: 'li' };
        }
        /* Two-word form works for numeric and symbolic operands alike. */
        return {
          list: [
            { m: 'LUI', a: [args[0], { hi: t }] },
            { m: 'ADDI', a: [args[0], args[0], { lo: t }] }
          ], pseudo: 'li'
        };
      }
      case 'J':
        return { list: [{ m: 'JAL', a: ['x0', args[0]] }], pseudo: 'j' };
      case 'RET':
        return { list: [{ m: 'JALR', a: ['x0', '0(x1)'] }], pseudo: 'ret' };
      case 'NOT':
        return { list: [{ m: 'XORI', a: [args[0], args[1], '-1'] }], pseudo: 'not' };
      case 'NEG':
        return { list: [{ m: 'SUB', a: [args[0], 'x0', args[1]] }], pseudo: 'neg' };
      case 'SEQZ':
        return { list: [{ m: 'SLTIU', a: [args[0], args[1], '1'] }], pseudo: 'seqz' };
      case 'SNEZ':
        return { list: [{ m: 'SLTU', a: [args[0], 'x0', args[1]] }], pseudo: 'snez' };
      case 'BEQZ':
        return { list: [{ m: 'BEQ', a: [args[0], 'x0', args[1]] }], pseudo: 'beqz' };
      case 'BNEZ':
        return { list: [{ m: 'BNE', a: [args[0], 'x0', args[1]] }], pseudo: 'bnez' };
      case 'BLTZ':
        return { list: [{ m: 'BLT', a: [args[0], 'x0', args[1]] }], pseudo: 'bltz' };
      case 'BGEZ':
        return { list: [{ m: 'BGE', a: [args[0], 'x0', args[1]] }], pseudo: 'bgez' };
      case 'BLEZ':
        return { list: [{ m: 'BGE', a: ['x0', args[0], args[1]] }], pseudo: 'blez' };
      case 'BGTZ':
        return { list: [{ m: 'BLT', a: ['x0', args[0], args[1]] }], pseudo: 'bgtz' };
      /* Swapped operand forms compare rs2 against rs1. */
      case 'BGT':
        return { list: [{ m: 'BLT', a: [args[1], args[0], args[2]] }], pseudo: 'bgt' };
      case 'BLE':
        return { list: [{ m: 'BGE', a: [args[1], args[0], args[2]] }], pseudo: 'ble' };
      case 'BGTU':
        return { list: [{ m: 'BLTU', a: [args[1], args[0], args[2]] }], pseudo: 'bgtu' };
      case 'BLEU':
        return { list: [{ m: 'BGEU', a: [args[1], args[0], args[2]] }], pseudo: 'bleu' };
      case 'SGTZ':
        return { list: [{ m: 'SLT', a: [args[0], 'x0', args[1]] }], pseudo: 'sgtz' };
      case 'SLTZ':
        return { list: [{ m: 'SLT', a: [args[0], args[1], 'x0'] }], pseudo: 'sltz' };
      case 'JR':
        return { list: [{ m: 'JALR', a: ['x0', '0(' + args[0] + ')'] }], pseudo: 'jr' };
      case 'CALL':
        return { list: [{ m: 'JAL', a: ['x1', args[0]] }], pseudo: 'call' };
      case 'TAIL':
        return { list: [{ m: 'JAL', a: ['x0', args[0]] }], pseudo: 'tail' };
      case 'LA':
        return {
          list: [
            { m: 'LUI', a: [args[0], { hi: args[1] }] },
            { m: 'ADDI', a: [args[0], args[0], { lo: args[1] }] }
          ], pseudo: 'la'
        };
      case 'JAL':
        /* Bare `jal target` links through ra, matching the default rd form. */
        if (args.length === 1) {
          return { list: [{ m: 'JAL', a: ['x1', args[0]] }], pseudo: 'jal' };
        }
        return { list: [{ m: 'JAL', a: args }], pseudo: null };
      case 'JALR':
        /* `jalr rs` links ra; `jalr rd, rs` jumps through rs with rd link. */
        if (args.length === 1) {
          return { list: [{ m: 'JALR', a: ['x1', '0(' + args[0] + ')'] }], pseudo: 'jalr' };
        }
        if (args.length === 2 && parseReg(args[1]) >= 0) {
          return { list: [{ m: 'JALR', a: [args[0], '0(' + args[1] + ')'] }], pseudo: 'jalr' };
        }
        return { list: [{ m: 'JALR', a: args }], pseudo: null };
      default:
        return { list: [{ m: op, a: args }], pseudo: null };
    }
  }

  function isDirective(op) {
    return /^\.(text|data|align|space|word|half|short|byte|ascii|asciz|equ|globl|global|balign|p2align|zero)$/i.test(op);
  }

  /* Directives that reserve bytes; anything else is alignment or metadata
     and is allowed in either section without emitting. */
  function emitsBytes(op) {
    return /^\.(word|half|short|byte|ascii|asciz|space|zero)$/i.test(op);
  }

  function dataByteCount(stmt, symbols) {
    var n, a = stmt.args;
    switch (stmt.op.toLowerCase()) {
      case '.word': return 4 * a.length;
      case '.half': case '.short': return 2 * a.length;
      case '.byte': return a.length;
      case '.ascii': case '.asciz': {
        var total = 0;
        for (var s = 0; s < a.length; s++) total += decodeString(a[s]).length;
        if (stmt.op.toLowerCase() === '.asciz') total += a.length;
        return total;
      }
      case '.space': case '.zero': {
        /* Symbol operands resolve so `.space N` emits real bytes. */
        n = symval(a[0] || '0', symbols || {});
        if (n < 0 || n > 262144) {
          throw new Error('.space/.zero size out of range [0, 262144]: ' + n);
        }
        return n;
      }
      default: return 0;
    }
  }

  /* ------------------------------------------------------------------ *
   * Two-pass assembler.
   * ------------------------------------------------------------------ */
  function assemble(source) {
    var lines = String(source).split(/\r?\n/);
    var stmts = [];

    /* Preprocess: strip comments, peel off labels, split op/args. */
    for (var li = 0; li < lines.length; li++) {
      var raw = lines[li];
      var clean = stripComment(raw);
      var labelList = [], rest = clean;
      for (;;) {
        var lm = /^\s*([A-Za-z_.$][A-Za-z0-9_.$]*)\s*:\s*(.*)$/.exec(rest);
        if (!lm) break;
        /* Every label on the line binds at the same address, not just
           the first one (`foo: bar: nop` defines both). */
        labelList.push(lm[1]);
        rest = lm[2];
      }
      rest = rest.trim();
      if (!rest) {
        if (labelList.length) stmts.push({ line: li + 1, labels: labelList, op: '', args: [], raw: raw });
        continue;
      }
      var sm = /^(\S+)\s*(.*)$/.exec(rest);
      var op = sm[1];
      var args = splitArgs(sm[2]);
      stmts.push({ line: li + 1, labels: labelList, op: op, args: args, raw: raw });
    }

    /* Pass 1: label addresses, expansion, and word / byte counts. */
    var section = 'text', addr = TEXT_BASE, dataPos = 0;
    var labels = Object.create(null), equs = [];
    /* Equ-defined constants resolvable at pass-1 time (pure numbers or
       earlier symbols) feed size directives such as `.space SZ`. Equ
       expressions that reference later labels still defer to pass 2. */
    var earlyEqus = Object.create(null);
    function pass1View() {
      var m = Object.create(null), k;
      for (k in labels) m[k] = labels[k];
      for (k in earlyEqus) m[k] = earlyEqus[k];
      return m;
    }
    function defineLabel(s, where) {
      if (!s.labels || !s.labels.length) return;
      for (var q = 0; q < s.labels.length; q++) {
        var nm = s.labels[q];
        if (Object.prototype.hasOwnProperty.call(labels, nm)) {
          throw asmError(s.line, 'duplicate label: ' + nm, s.raw);
        }
        labels[nm] = where;
      }
    }

    /* An alignment directive takes a sane power of two: .align/.p2align
       give the exponent, .balign the unit itself. */
    function alignUnit(opLc, argTok, s) {
      var al = parseNum(argTok);
      if (al === null) throw asmError(s.line, 'bad ' + opLc + ' operand: ' + argTok, s.raw);
      if (opLc === '.balign') {
        if (al < 1 || al > 16777216 || (al & (al - 1)) !== 0) {
          throw asmError(s.line, '.balign needs a power of two, got ' + al, s.raw);
        }
        return al;
      }
      if (al < 0 || al > 24) {
        throw asmError(s.line, opLc + ' exponent out of range [0, 24]: ' + al, s.raw);
      }
      return 1 << al;
    }

    for (var i = 0; i < stmts.length; i++) {
      var s = stmts[i];
      var opLc = s.op.toLowerCase();
      if (!opLc) {
        defineLabel(s, section === 'text' ? addr : (DATA_BASE + dataPos));
        continue;
      }
      /* Labels bind at the position the directive finds, so `foo: .data`
         still records foo in the current section at the current offset. */
      if (opLc === '.text' || opLc === '.data') {
        defineLabel(s, section === 'text' ? addr : (DATA_BASE + dataPos));
        section = opLc.slice(1); continue;
      }
      if (opLc === '.equ') {
        defineLabel(s, section === 'text' ? addr : (DATA_BASE + dataPos));
        if (!s.args[0] || s.args.length < 2) {
          throw asmError(s.line, 'malformed .equ directive', s.raw);
        }
        equs.push({ name: s.args[0], expr: s.args.slice(1).join(' '), line: s.line });
        try { earlyEqus[s.args[0]] = symval(s.args.slice(1).join(' '), pass1View()); }
        catch (ignored) { /* forward-referencing equ: resolves in pass 2 */ }
        continue;
      }
      if (opLc === '.globl' || opLc === '.global') {
        defineLabel(s, section === 'text' ? addr : (DATA_BASE + dataPos));
        continue;
      }

      if (section === 'data' && (opLc === '.align' || opLc === '.balign' || opLc === '.p2align')) {
        var unit0 = alignUnit(opLc, s.args[0] || '', s);
        dataPos = Math.ceil(dataPos / unit0) * unit0;
        if (DATA_BASE + dataPos > MEM_SIZE) {
          throw asmError(s.line, 'data segment exceeds the 64 KiB memory model', s.raw);
        }
      }
      defineLabel(s, section === 'text' ? addr : (DATA_BASE + dataPos));

      if (isDirective(s.op)) {
        if (section !== 'data' && emitsBytes(s.op)) {
          throw asmError(s.line, 'data directive outside .data section: ' + s.op, s.raw);
        }
        if (section === 'data') {
          try { dataPos += dataByteCount(s, pass1View()); }
          catch (e) { throw asmError(s.line, e.message, s.raw); }
          if (DATA_BASE + dataPos > MEM_SIZE) {
            throw asmError(s.line, 'data segment exceeds the 64 KiB memory model', s.raw);
          }
        }
        continue;
      }
      if (section !== 'text') throw asmError(s.line, 'instruction in .data section', s.raw);
      var ex;
      try { ex = expand(s.op, s.args, s.line); }
      catch (e) { throw asmError(s.line, e.message, s.raw); }
      s.expansion = ex.list;
      s.pseudo = ex.pseudo;
      addr += 4 * s.expansion.length;
      if (addr > DATA_BASE) {
        throw asmError(s.line, 'text segment exceeds the memory model before the data base', s.raw);
      }
    }

    /* Resolve .equ symbols now that every label address is known. */
    var symbols = Object.create(null);
    for (var k in labels) symbols[k] = labels[k];
    for (var q = 0; q < equs.length; q++) {
      var e = equs[q];
      var nv = null;
      try { nv = symval(e.expr, symbols); } catch (ignored) { nv = null; }
      if (nv === null) throw asmError(e.line, 'unknown .equ value: ' + e.expr, '');
      if (Object.prototype.hasOwnProperty.call(symbols, e.name)) {
        throw asmError(e.line, '.equ redefines existing symbol: ' + e.name, '');
      }
      symbols[e.name] = nv;
    }

    /* Pass 2: emit text words and data bytes. */
    var text = [], dataBytes = [], pc = TEXT_BASE, dpos = 0;
    section = 'text';
    for (var j = 0; j < stmts.length; j++) {
      var st = stmts[j];
      var o = st.op.toLowerCase();
      if (!o) continue;
      if (o === '.text' || o === '.data') { section = o.slice(1); continue; }
      if (o === '.equ' || o === '.globl' || o === '.global') continue;

      if (section === 'data' && (o === '.align' || o === '.balign' || o === '.p2align')) {
        var unit2 = alignUnit(o, st.args[0] || '', st);
        var target = Math.ceil(dpos / unit2) * unit2;
        while (dpos < target) { dataBytes.push(0); dpos++; }
      }
      if (isDirective(st.op)) {
        if (section !== 'data' && emitsBytes(st.op)) {
          throw asmError(st.line, 'data directive outside .data section: ' + st.op, st.raw);
        }
        if (section === 'data') {
          try { writeData(st, dataBytes, symbols, function (b) { dpos += b; }); }
          catch (e) { throw asmError(st.line, e.message, st.raw); }
        }
        continue;
      }
      for (var w = 0; w < st.expansion.length; w++) {
        var d = st.expansion[w], word;
        try { word = encodeBase(d.m, d.a, pc, symbols); }
        catch (err) { throw asmError(st.line, err.message, st.raw); }
        text.push({
          addr: pc, word: word, line: st.line,
          source: st.raw.trim(),
          pseudo: w === 0 ? st.pseudo : null,
          index: text.length
        });
        pc += 4;
      }
    }

    var data = new Uint8Array(dataBytes.length);
    data.set(dataBytes);

    return {
      text: text, data: data, dataBase: DATA_BASE, textBase: TEXT_BASE,
      labels: labels, symbols: symbols, entry: TEXT_BASE,
      source: source,
      length: text.length
    };
  }

  function writeData(st, out, symbols, bump) {
    var a = st.args, o = st.op.toLowerCase(), v, k, bytes;
    function pushWord(x) {
      var u = u32(x);
      out.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
      bump(4);
    }
    function pushHalf(x) { var u = u32(x); out.push(u & 0xff, (u >>> 8) & 0xff); bump(2); }
    function rangeVal(tok, lo, hi, what) {
      return needRange(symval(tok, symbols), lo, hi, what + ' ' + tok);
    }
    switch (o) {
      case '.word': for (k = 0; k < a.length; k++) pushWord(rangeVal(a[k], -2147483648, 4294967295, '.word value')); break;
      case '.half': case '.short': for (k = 0; k < a.length; k++) pushHalf(rangeVal(a[k], -32768, 65535, '.half value')); break;
      case '.byte': for (k = 0; k < a.length; k++) { out.push(rangeVal(a[k], -128, 255, '.byte value') & 0xff); bump(1); } break;
      case '.ascii': case '.asciz':
        for (var s = 0; s < a.length; s++) {
          bytes = decodeString(a[s]);
          for (k = 0; k < bytes.length; k++) { out.push(bytes[k]); bump(1); }
          if (o === '.asciz') { out.push(0); bump(1); }
        }
        break;
      case '.space': case '.zero':
        v = needRange(symval(a[0] || '0', symbols), 0, 262144, '.space/.zero size ' + a[0]);
        for (k = 0; k < v; k++) { out.push(0); bump(1); }
        break;
      default: break;
    }
  }

  function asmError(line, msg, raw) {
    return new Error('line ' + line + ': ' + msg + (raw ? ' | ' + raw.trim() : ''));
  }

  /* ------------------------------------------------------------------ *
   * Execution helpers shared by the functional model and the pipeline.
   * ------------------------------------------------------------------ */
  function executeAlu(op, a, b, shamt) {
    var x = a | 0, y = b | 0, s = shamt & 31;
    switch (op) {
      case 'ADD': return i32(x + y);
      case 'SUB': return i32(x - y);
      case 'SLL': return i32(x << s);
      case 'SLT': return x < y ? 1 : 0;
      case 'SLTU': return u32(x) < u32(y) ? 1 : 0;
      case 'XOR': return i32(x ^ y);
      case 'SRL': return i32(u32(x) >>> s);
      case 'SRA': return i32(x >> s);
      case 'OR': return i32(x | y);
      case 'AND': return i32(x & y);
      case 'ADDI': return i32(x + y);
      case 'SLTI': return x < y ? 1 : 0;
      case 'SLTIU': return u32(x) < u32(y) ? 1 : 0;
      case 'XORI': return i32(x ^ y);
      case 'ORI': return i32(x | y);
      case 'ANDI': return i32(x & y);
      default: return 0;
    }
  }

  function branchTaken(d, a, b) {
    switch (d.branchOp) {
      case 'BEQ': return (a | 0) === (b | 0);
      case 'BNE': return (a | 0) !== (b | 0);
      case 'BLT': return (a | 0) < (b | 0);
      case 'BGE': return (a | 0) >= (b | 0);
      case 'BLTU': return u32(a) < u32(b);
      case 'BGEU': return u32(a) >= u32(b);
      default: return false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Memory: byte addressed little endian, with text treated as read only.
   * ------------------------------------------------------------------ */
  function createMemory(program) {
    var bytes = new Uint8Array(MEM_SIZE);
    var text = program.text, data = program.data;
    for (var i = 0; i < text.length; i++) {
      var w = text[i].word, p = u32(text[i].addr);
      if (p + 4 <= MEM_SIZE) {
        bytes[p] = w & 0xff; bytes[p + 1] = (w >>> 8) & 0xff;
        bytes[p + 2] = (w >>> 16) & 0xff; bytes[p + 3] = (w >>> 24) & 0xff;
      }
    }
    var base = program.dataBase | 0;
    for (var j = 0; j < data.length; j++) {
      if (base + j >= 0 && base + j < MEM_SIZE) bytes[base + j] = data[j];
    }
    return {
      bytes: bytes,
      read: function (addr, width, unsigned) {
        var a = u32(addr), v = 0;
        for (var k = 0; k < width; k++) {
          var p = a + k;
          v |= (p >= 0 && p < MEM_SIZE ? bytes[p] : 0) << (8 * k);
        }
        v = u32(v);
        if (!unsigned) {
          if (width === 1) v = sx(v & 0xff, 8);
          else if (width === 2) v = sx(v & 0xffff, 16);
          else v = i32(v);
        }
        return v;
      },
      write: function (addr, value, width) {
        var a = u32(addr), u = u32(value);
        for (var k = 0; k < width; k++) {
          var p = a + k;
          if (p < 0 || p >= MEM_SIZE || isTextAddr(program, p)) return false;
        }
        for (var q = 0; q < width; q++) {
          bytes[a + q] = (u >>> (8 * q)) & 0xff;
        }
        return true;
      }
    };
  }

  function isTextAddr(program, addr) {
    var n = program.text.length;
    if (!n) return false;
    var lo = u32(program.text[0].addr);
    var hi = lo + 4 * n;
    return addr >= lo && addr < hi;
  }

  /* ------------------------------------------------------------------ *
   * Functional reference model: one instruction retires per call.
   * ------------------------------------------------------------------ */
  function createCPU(program, options) {
    var opts = options || {};
    var maxSteps = Number(opts.maxSteps) > 0 ? Math.floor(opts.maxSteps) : 100000;
    var mem = createMemory(program);
    var regs = new Int32Array(32);
    var cpu = {
      program: program, mem: mem, regs: regs,
      pc: u32(program.entry || 0),
      cycle: 0, retired: 0, halted: false,
      history: [], events: [],
      dataCache: opts.dataCache || null,
      maxSteps: maxSteps
    };
    cpu.step = function () { return stepFunctional(cpu); };
    cpu.run = function (limit) {
      var n = Number(limit) > 0 ? Math.floor(limit) : maxSteps;
      var guard = 0;
      while (!cpu.halted && guard < n) { cpu.step(); guard++; }
      return cpu;
    };
    cpu.snapshot = function () { return cpuSnapshot(cpu); };
    return cpu;
  }

  function fetchWord(program, pc) {
    var text = program.text;
    for (var i = 0; i < text.length; i++) {
      if (u32(text[i].addr) === u32(pc)) return text[i].word >>> 0;
    }
    return 0xffffffff;
  }

  function findTextIndex(program, pc) {
    var text = program.text;
    for (var i = 0; i < text.length; i++) if (u32(text[i].addr) === u32(pc)) return i;
    return -1;
  }

  function stepFunctional(cpu) {
    if (cpu.halted) return null;
    var pc = u32(cpu.pc), word = fetchWord(cpu.program, pc);
    var d = decode(word), idx = findTextIndex(cpu.program, pc);
    var ev = {
      cycle: cpu.cycle, pc: pc, word: word, asm: formatAsm(d),
      index: idx, kind: d.kind, halted: false, invalid: false,
      regsBefore: Array.from(cpu.regs)
    };
    var nextPc = u32(pc + 4), rdVal = null, memAccess = null;

    if (idx < 0 || d.kind === 'unknown') {
      ev.invalid = true; ev.halted = true; cpu.halted = true;
    } else {
      var a = d.readsRs1 ? i32(cpu.regs[d.rs1]) : 0;
      var b = d.readsRs2 ? i32(cpu.regs[d.rs2])
        : (d.kind === 'alu' && !d.isShift ? i32(d.imm) : 0);
      switch (d.kind) {
        case 'lui': rdVal = d.imm; break;
        case 'auipc': rdVal = i32(pc + d.imm); break;
        case 'alu': rdVal = executeAlu(d.aluOp, a, b, d.isShift ? d.shamt : b); break;
        case 'load': {
          var addr = u32(a + d.imm);
          rdVal = cpu.mem.read(addr, d.memWidth, d.loadUnsigned);
          memAccess = { kind: 'load', addr: addr, width: d.memWidth, value: rdVal };
          if (cpu.dataCache) {
            memAccess.cache = cpu.dataCache.access(addr, 'load', d.memWidth);
          }
          break;
        }
        case 'store': {
          var saddr = u32(a + d.imm);
          memAccess = {
            kind: 'store', addr: saddr, width: d.memWidth,
            value: i32(cpu.regs[d.rs2]),
            ok: cpu.mem.write(saddr, cpu.regs[d.rs2], d.memWidth)
          };
          if (cpu.dataCache) {
            memAccess.cache = cpu.dataCache.access(saddr, 'store', d.memWidth);
          }
          break;
        }
        case 'branch':
          if (branchTaken(d, a, b)) nextPc = u32(pc + d.imm);
          break;
        case 'jal': rdVal = i32(pc + 4); nextPc = u32(pc + d.imm); break;
        case 'jalr':
          rdVal = i32(pc + 4); nextPc = u32((a + d.imm) & ~1);
          break;
        case 'system':
          if (d.halt) { ev.halted = true; cpu.halted = true; }
          break;
        default: break;
      }
      if (rdVal !== null && d.writesRd && d.rd !== 0) cpu.regs[d.rd] = i32(rdVal);
      if (d.rd !== 0) cpu.regs[0] = 0;
    }
    cpu.regs[0] = 0;
    ev.nextPc = nextPc;
    ev.rdVal = rdVal;
    ev.memAccess = memAccess;
    ev.regsAfter = Array.from(cpu.regs);
    cpu.pc = nextPc;
    cpu.cycle += 1;
    /* A failed fetch is not a retired instruction; the pipeline agrees,
       so cross-engine retirement counts match on run-off programs. */
    if (!(idx < 0 || d.kind === 'unknown')) cpu.retired += 1;
    cpu.events.push(ev);
    if (cpu.history.length < 4096) cpu.history.push(ev);
    return ev;
  }

  function cpuSnapshot(cpu) {
    return {
      pc: u32(cpu.pc), cycle: cpu.cycle, retired: cpu.retired,
      halted: cpu.halted, regs: Array.from(cpu.regs),
      data: dataWords(cpu)
    };
  }

  function dataWords(cpu) {
    var out = [], base = cpu.program.dataBase | 0;
    var count = Math.min(64, Math.ceil(cpu.program.data.length / 4) + 2);
    for (var i = 0; i < count; i++) {
      var addr = base + 4 * i;
      out.push({ addr: addr, value: cpu.mem.read(addr, 4, true) >>> 0 });
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Five stage in-order pipeline: IF, ID, EX, MEM, WB.
   *
   * A single scoreboard models register hazards. An instruction stalls in
   * ID until every source register is available. Loads make their result
   * available after MEM, so a dependent instruction sees exactly one load
   * use bubble. Control transfers resolve in EX and flush younger
   * instructions. Full forwarding makes ALU results available in EX.
   * `forwarding` and `branchPrediction` are switchable for experiments.
   * ------------------------------------------------------------------ */
  function createPipeline(program, options) {
    var opts = options || {};
    var forwarding = opts.forwarding !== false;
    var predictTaken = opts.branchPrediction === 'taken';
    /* A dynamic branch predictor object (predict at fetch, update at EX
       resolve) replaces the static mode when supplied. An L1 data cache
       can observe every load and store address without changing
       architectural state. */
    var predictor = opts.branchPredictor || null;
    var dataCache = opts.dataCache || null;
    var maxCycles = Number(opts.maxCycles) > 0 ? Math.floor(opts.maxCycles) : 100000;
    var mem = createMemory(program);
    var regs = new Int32Array(32);
    var p = {
      program: program, mem: mem, regs: regs,
      pc: u32(program.entry || 0), cycle: 0, retired: 0,
      halted: false, done: false, forwarding: forwarding,
      branchPrediction: predictTaken ? 'taken' : 'not-taken',
      predictorId: predictor ? predictor.id : null,
      predictor: predictor, dataCache: dataCache,
      branchResolutions: 0, mispredicts: 0, redirects: 0,
      stages: { IF: null, ID: null, EX: null, MEM: null, WB: null },
      stalls: 0, flushes: 0, bubbles: 0,
      timeline: [], events: [], maxCycles: maxCycles,
      redirectHolds: 0
    };
    p.step = function () { return stepPipeline(p); };
    p.run = function (limit) {
      var n = Number(limit) > 0 ? Math.floor(limit) : maxCycles;
      var guard = 0;
      while (!p.done && guard < n) { p.step(); guard++; }
      return p;
    };
    p.snapshot = function () { return pipelineSnapshot(p); };
    return p;
  }

  function makeInst(pc, word, d, index) {
    return {
      pc: u32(pc), word: word >>> 0, d: d, index: index,
      asm: formatAsm(d), a: null, b: null, result: null,
      storeVal: null, memAccess: null, nextPc: u32(pc + 4),
      aluResult: 0, taken: false, redirect: false,
      fetchedCycle: null, valid: true
    };
  }

  function fetchStage(pc, program) {
    var word = fetchWord(program, pc);
    var idx = findTextIndex(program, pc);
    if (idx < 0) return null;
    var d = decode(word);
    if (d.kind === 'unknown') return null;
    return makeInst(pc, word, d, idx);
  }

  /* Data hazards are evaluated across the older in flight stages. With
     full forwarding only a load still in EX forces a one cycle bubble,
     because its data does not exist until MEM completes. Without
     forwarding the register file is only written in WB, so a producer in
     EX or MEM stalls the younger consumer. WB is excluded because it
     commits before the consumer reaches EX. */
  function hazardFor(p, idStage) {
    if (!idStage || !idStage.d) return false;
    var d = idStage.d;
    var sources = [];
    if (d.readsRs1) sources.push(d.rs1);
    if (d.readsRs2) sources.push(d.rs2);
    if (!sources.length) return false;
    var older = ['EX', 'MEM'];
    for (var k = 0; k < older.length; k++) {
      var s = p.stages[older[k]];
      if (!s || !s.d || !s.d.writesRd || s.d.rd === 0) continue;
      if (sources.indexOf(s.d.rd) < 0) continue;
      if (!p.forwarding) return true;
      if (k === 0 && s.d.isLoad) return true;
    }
    return false;
  }

  /* MEM is younger than WB, so it wins when two producers target one
     register. The instruction currently in EX is excluded: its result has
     not been computed yet. */
  function readForwarded(p, r) {
    if (r === 0) return 0;
    var order = ['MEM', 'WB'];
    for (var k = 0; k < order.length; k++) {
      var s = p.stages[order[k]];
      if (!s || !s.d || !s.d.writesRd || s.d.rd !== r) continue;
      if (s.result !== null && s.result !== undefined) return i32(s.result);
    }
    return i32(p.regs[r]);
  }

  function executeStage(p, ex) {
    var d = ex.d;
    var a = d.readsRs1
      ? (p.forwarding ? readForwarded(p, d.rs1) : i32(p.regs[d.rs1])) : 0;
    var b = d.readsRs2
      ? (p.forwarding ? readForwarded(p, d.rs2) : i32(p.regs[d.rs2]))
      : (d.kind === 'alu' && !d.isShift ? i32(d.imm) : 0);
    ex.a = a; ex.b = b; ex.redirect = false;
    switch (d.kind) {
      case 'lui': ex.result = d.imm; break;
      case 'auipc': ex.result = i32(ex.pc + d.imm); break;
      case 'alu': ex.result = executeAlu(d.aluOp, a, b, d.isShift ? d.shamt : b); break;
      case 'load': ex.aluResult = u32(a + d.imm); break;
      case 'store':
        ex.aluResult = u32(a + d.imm); ex.storeVal = b;
        break;
      case 'branch':
        ex.taken = branchTaken(d, a, b);
        ex.target = u32(ex.pc + d.imm);
        break;
      case 'jal':
        ex.result = i32(ex.pc + 4); ex.taken = true;
        ex.target = u32(ex.pc + d.imm);
        break;
      case 'jalr':
        ex.result = i32(ex.pc + 4); ex.taken = true;
        ex.target = u32((a + d.imm) & ~1);
        break;
      case 'system': break;
      default: break;
    }
  }

  function memoryStage(p, mem) {
    var d = mem.d;
    if (d.isLoad) {
      mem.result = p.mem.read(mem.aluResult, d.memWidth, d.loadUnsigned);
      mem.memAccess = {
        kind: 'load', addr: u32(mem.aluResult), width: d.memWidth,
        value: mem.result
      };
      if (p.dataCache) {
        mem.memAccess.cache = p.dataCache.access(u32(mem.aluResult), 'load', d.memWidth);
      }
    } else if (d.isStore) {
      mem.memAccess = {
        kind: 'store', addr: u32(mem.aluResult), width: d.memWidth,
        value: i32(mem.storeVal),
        ok: p.mem.write(mem.aluResult, mem.storeVal, d.memWidth)
      };
      if (p.dataCache) {
        mem.memAccess.cache = p.dataCache.access(u32(mem.aluResult), 'store', d.memWidth);
      }
    }
  }

  function stepPipeline(p) {
    if (p.done) return null;
    p.cycle += 1;
    var st = p.stages;
    var id = st.ID, ex = st.EX, mem = st.MEM, wb = st.WB;
    var row = { cycle: p.cycle, IF: st.IF, ID: id, EX: ex, MEM: mem, WB: wb,
      stalls: 0, flushes: 0, bubble: null, note: '' };

    /* EX computes results and resolves control before the register shift. */
    if (ex) executeStage(p, ex);
    if (mem) memoryStage(p, mem);
    if (wb) {
      if (wb.d.writesRd && wb.d.rd !== 0) p.regs[wb.d.rd] = i32(wb.result);
      p.retired += 1;
      if (wb.d.halt) { p.halted = true; p.done = true; }
      p.events.push({ cycle: p.cycle, stage: 'WB', pc: wb.pc,
        asm: wb.asm, halted: !!wb.d.halt });
    }

    /* A mispredicted control transfer squashes the two younger stages. */
    var redirect = null;
    if (ex && (ex.d.isBranch || ex.d.isJump)) {
      var expectedTaken = !!ex.predicted;
      var miss = ex.taken !== expectedTaken;
      if (ex.d.isBranch) {
        p.branchResolutions += 1;
        if (p.predictor) {
          p.predictor.update(ex.pc, ex.taken, ex.predCtx, expectedTaken);
        }
        if (miss) p.mispredicts += 1;
      }
      if (miss) {
        p.redirects += 1;
        ex.redirect = true;
        redirect = ex.taken ? u32(ex.target) : u32(ex.pc + 4);
        if (id) { p.flushes += 1; row.flushes += 1; }
        if (st.IF) { p.flushes += 1; row.flushes += 1; }
        id = null;
        st.ID = null; st.IF = null;
        p.pc = u32(redirect);
        row.note = 'control redirect to ' + hex32(redirect);
      }
    }

    var stall = hazardFor(p, st.ID);
    if (stall) {
      p.stalls += 1; p.bubbles += 1;
      row.stalls = 1; row.bubble = 'EX';
      row.note = row.note || 'data hazard stall';
      st.WB = mem; st.MEM = ex; st.EX = null;
      st.ID = id;
      row.IF = st.IF; row.ID = id; row.EX = null;
      row.MEM = ex; row.WB = wb;
      if (p.timeline.length < 8192) p.timeline.push(row);
      return row;
    }

    var advancedIF = st.IF;
    st.WB = mem;
    st.MEM = ex;
    st.EX = id;
    st.ID = advancedIF;
    st.IF = null;
    row.IF = null;

    /* Stop fetching once ebreak is in flight; no younger instruction may
       enter the machine after the halt. */
    var haltInFlight = [st.ID, st.EX, st.MEM, st.WB].some(function (x) {
      return x && x.d && x.d.halt;
    });
    if (!p.done && !p.halted && !haltInFlight) {
      var fetched = fetchStage(p.pc, p.program);
      if (fetched) {
        fetched.fetchedCycle = p.cycle;
        if (p.predictor) {
          var dyn = fetched.d.isBranch || fetched.d.isJump;
          fetched.predicted = dyn
            ? !!p.predictor.predict(fetched.pc, fetched.d) : false;
          fetched.predCtx = dyn ? p.predictor._lastCtx : undefined;
        } else {
          fetched.predicted = p.branchPrediction === 'taken' &&
            (fetched.d.isBranch || fetched.d.kind === 'jal');
        }
        st.IF = fetched;
        row.IF = fetched;
        /* A predicted taken control transfer redirects fetch as soon as
           it is decoded in IF. JALR is always resolved in EX because its
           target depends on a register value. */
        p.pc = fetched.predicted
          ? u32(fetched.pc + fetched.d.imm) : u32(p.pc + 4);
      } else {
        row.note = row.note || 'fetch idle, pipeline draining';
      }
    }

    if (!st.IF && !st.ID && !st.EX && !st.MEM && !st.WB) {
      /* Draining with nothing left to fetch is terminal whether a halt
         instruction caused it or the program simply ran off the end. */
      p.done = true; p.halted = true;
    }
    if (p.timeline.length < 8192) p.timeline.push(row);
    return row;
  }

  function pipelineSnapshot(p) {
    return {
      cycle: p.cycle, retired: p.retired, pc: u32(p.pc),
      halted: p.halted, done: p.done, stalls: p.stalls,
      flushes: p.flushes, bubbles: p.bubbles,
      forwarding: p.forwarding, branchPrediction: p.branchPrediction,
      predictor: p.predictorId,
      branches: p.branchResolutions, mispredicts: p.mispredicts,
      redirects: p.redirects,
      regs: Array.from(p.regs),
      stages: {
        IF: stageLabel(p.stages.IF), ID: stageLabel(p.stages.ID),
        EX: stageLabel(p.stages.EX), MEM: stageLabel(p.stages.MEM),
        WB: stageLabel(p.stages.WB)
      },
      cpi: p.retired ? p.cycle / p.retired : 0,
      data: pipelineData(p)
    };
  }

  function stageLabel(s) {
    if (!s) return 'idle';
    return s.asm;
  }

  function pipelineData(p) {
    var out = [], base = p.program.dataBase | 0;
    var count = Math.min(64, Math.ceil(p.program.data.length / 4) + 2);
    for (var i = 0; i < count; i++) {
      var addr = base + 4 * i;
      out.push({ addr: addr, value: p.mem.read(addr, 4, true) >>> 0 });
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Structural datapath description, used by the studio and by tests.
   * ------------------------------------------------------------------ */
  var DATAPATH = [
    { id: 'pc', name: 'PC', stage: 'IF', detail: 'Program counter, 32 bits' },
    { id: 'imem', name: 'Instruction memory', stage: 'IF', detail: 'Text segment, word indexed' },
    { id: 'ifid', name: 'IF/ID', stage: 'IF', detail: 'Instruction + PC + 4 latch' },
    { id: 'regs', name: 'Register file', stage: 'ID', detail: '32 x 32 bit, x0 hardwired to zero' },
    { id: 'immgen', name: 'Immediate generator', stage: 'ID', detail: 'I, S, B, U, J sign extension' },
    { id: 'idex', name: 'ID/EX', stage: 'ID', detail: 'Operands, control, destination latch' },
    { id: 'alu', name: 'ALU', stage: 'EX', detail: 'Add, sub, logic, shifts, compares' },
    { id: 'branch', name: 'Branch resolve', stage: 'EX', detail: 'Signed and unsigned comparisons' },
    { id: 'exmem', name: 'EX/MEM', stage: 'EX', detail: 'Result, address, store data latch' },
    { id: 'dmem', name: 'Data memory', stage: 'MEM', detail: 'Little endian byte, half, word access' },
    { id: 'memwb', name: 'MEM/WB', stage: 'MEM', detail: 'Load data and ALU result latch' },
    { id: 'wb', name: 'Writeback mux', stage: 'WB', detail: 'ALU, memory, PC + 4, immediate select' }
  ];

  function controlSignals(d) {
    return {
      regWrite: d.writesRd && d.rd !== 0,
      memRead: d.isLoad,
      memWrite: d.isStore,
      memToReg: d.isLoad,
      branch: d.isBranch,
      jump: d.isJump,
      aluSrc: !d.readsRs2 || d.isStore,
      aluOp: d.aluOp || (d.isBranch ? 'SUB' : 'ADD'),
      halt: d.halt,
      memWidth: d.memWidth
    };
  }

  function formatWord(word) { return hex32(word); }
  function wordBits(word) {
    var s = (word >>> 0).toString(2).padStart(32, '0');
    return [
      { name: 'funct7', hi: 31, lo: 25, value: (word >>> 25) & 0x7f },
      { name: 'rs2', hi: 24, lo: 20, value: (word >>> 20) & 31 },
      { name: 'rs1', hi: 19, lo: 15, value: (word >>> 15) & 31 },
      { name: 'funct3', hi: 14, lo: 12, value: (word >>> 12) & 7 },
      { name: 'rd', hi: 11, lo: 7, value: (word >>> 7) & 31 },
      { name: 'opcode', hi: 6, lo: 0, value: word & 0x7f }
    ].map(function (f) {
      return { name: f.name, hi: f.hi, lo: f.lo, value: f.value,
        bits: s.slice(31 - f.hi, 32 - f.lo) };
    });
  }

  function programToJSON(program, opts) {
    var lines = disassembleProgram(program, opts);
    return JSON.stringify({
      format: 'rv32-datapath-studio-program',
      version: '1.0.0',
      entry: hex32(program.entry),
      textBase: hex32(program.textBase),
      dataBase: hex32(program.dataBase),
      labels: program.labels,
      text: lines.map(function (l) {
        return { addr: hex32(l.addr), word: hex32(l.word), asm: l.asm,
          source: l.source, line: l.line, pseudo: l.pseudo };
      }),
      data: Array.from(program.data)
    }, null, 2);
  }

  function traceToCSV(cpu) {
    var lines = ['cycle,pc,word,asm,next_pc,rd_value'];
    cpu.events.forEach(function (e) {
      lines.push([
        e.cycle, hex32(e.pc), hex32(e.word), JSON.stringify(e.asm),
        hex32(e.nextPc), e.rdVal === null ? '' : String(e.rdVal)
      ].join(','));
    });
    return lines.join('\n') + '\n';
  }

  function pipelineToCSV(pipe) {
    var lines = ['cycle,IF,ID,EX,MEM,WB,stalls,flushes,note'];
    pipe.timeline.forEach(function (r) {
      lines.push([
        r.cycle,
        JSON.stringify(r.IF ? r.IF.asm : ''),
        JSON.stringify(r.ID ? r.ID.asm : ''),
        JSON.stringify(r.EX ? r.EX.asm : ''),
        JSON.stringify(r.MEM ? r.MEM.asm : ''),
        JSON.stringify(r.WB ? r.WB.asm : ''),
        r.stalls || 0, r.flushes || 0,
        JSON.stringify(r.note || '')
      ].join(','));
    });
    return lines.join('\n') + '\n';
  }

  /* ------------------------------------------------------------------ *
   * Preset programs, all written in the assembler dialect above.
   * ------------------------------------------------------------------ */
  var PRESETS = [
    {
      id: 'arithmetic', name: 'ALU and immediates',
      description: 'Register arithmetic, shifts and sign extension.',
      source: [
        '  .globl _start',
        '_start:',
        '  li   t0, 7',
        '  li   t1, 3',
        '  add  t2, t0, t1',
        '  sub  t3, t0, t1',
        '  slli t4, t0, 2',
        '  and  t5, t0, t1',
        '  or   t6, t0, t1',
        '  addi a0, t2, -2',
        '  ebreak'
      ].join('\n')
    },
    {
      id: 'loadstore', name: 'Load and store',
      description: 'Data segment words, byte stores and unsigned loads.',
      source: [
        '  .data',
        'values:',
        '  .word 11, 22, 33, 44',
        '  .byte 0x41, 0x42',
        '  .text',
        '  li   t0, values',
        '  lw   t1, 0(t0)',
        '  lw   t2, 4(t0)',
        '  add  t3, t1, t2',
        '  sw   t3, 8(t0)',
        '  lbu  t4, 16(t0)',
        '  ebreak'
      ].join('\n')
    },
    {
      id: 'loop', name: 'Branch loop',
      description: 'Countdown loop exercising taken and not taken branches.',
      source: [
        '  li   t0, 5',
        '  li   t1, 0',
        'loop:',
        '  addi t1, t1, 1',
        '  addi t0, t0, -1',
        '  bne  t0, zero, loop',
        '  mv   a0, t1',
        '  ebreak'
      ].join('\n')
    },
    {
      id: 'hazard', name: 'Load use hazard',
      description: 'A dependent ALU instruction right after a load.',
      source: [
        '  .data',
        'buf:',
        '  .word 41',
        '  .text',
        '  li   t0, buf',
        '  lw   t1, 0(t0)',
        '  addi t2, t1, 1',
        '  add  t3, t2, t2',
        '  sw   t3, 4(t0)',
        '  ebreak'
      ].join('\n')
    },
    {
      id: 'call', name: 'JAL and RET',
      description: 'Link register, procedure call and return.',
      source: [
        '  jal  ra, twice',
        '  mv   t5, a0',
        '  ebreak',
        'twice:',
        '  li   a0, 21',
        '  add  a0, a0, a0',
        '  ret'
      ].join('\n')
    },
    {
      id: 'fibonacci', name: 'Fibonacci',
      description: 'Ten iterations of an in-register Fibonacci recurrence.',
      source: [
        '  li   t0, 0',
        '  li   t1, 1',
        '  li   t2, 10',
        'fib:',
        '  add  t3, t0, t1',
        '  mv   t0, t1',
        '  mv   t1, t3',
        '  addi t2, t2, -1',
        '  bnez t2, fib',
        '  mv   a0, t0',
        '  ebreak'
      ].join('\n')
    },
    {
      id: 'misaligned', name: 'Misaligned memory',
      description: 'Unaligned halfword and word accesses stay little endian.',
      source: [
        '  .data',
        'raw:',
        '  .byte 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88',
        '  .text',
        '  la   t0, raw',
        '  lbu  t1, 1(t0)',
        '  lhu  t2, 1(t0)',
        '  lw   t3, 1(t0)',
        '  lw   t4, 3(t0)',
        '  sh   t1, 5(t0)',
        '  sw   t4, 8(t0)',
        '  ebreak'
      ].join('\n')
    },
    {
      id: 'predictor', name: 'Predictor playground',
      description: 'Anti-correlated alternating branches plus a loop, built for the predictor tournament.',
      source: [
        '  li   t0, 8',
        '  li   t1, 0',
        '  li   a0, 0',
        'outer:',
        '  xori t1, t1, 1',
        '  beqz t1, odd',
        '  addi a0, a0, 1',
        'odd:',
        '  bnez t1, even',
        '  addi a0, a0, 1',
        'even:',
        '  addi t0, t0, -1',
        '  bnez t0, outer',
        '  ebreak'
      ].join('\n')
    }
  ];

  var API = {
    VERSION: '1.0.0',
    TEXT_BASE: TEXT_BASE, DATA_BASE: DATA_BASE, MEM_SIZE: MEM_SIZE,
    ABI: ABI.slice(), DATAPATH: DATAPATH, PRESETS: PRESETS,
    decode: decode, disassemble: disassemble,
    disassembleProgram: disassembleProgram,
    formatAsm: formatAsm, assemble: assemble,
    executeAlu: executeAlu, branchTaken: branchTaken,
    createMemory: createMemory, createCPU: createCPU,
    createPipeline: createPipeline,
    controlSignals: controlSignals, wordBits: wordBits,
    formatWord: formatWord, parseReg: parseReg, regName: regName,
    programToJSON: programToJSON, traceToCSV: traceToCSV,
    pipelineToCSV: pipelineToCSV
  };
  return API;
});
