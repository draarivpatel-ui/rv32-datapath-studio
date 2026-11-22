# RV32 Datapath Studio

An interactive RV32I workstation: a two pass assembler, a machine code decoder, a five stage pipeline simulator and a single cycle functional reference model, all running locally in the browser with zero dependencies.

**Live demo:** [https://aariv.me/rv32-datapath-studio/](https://aariv.me/rv32-datapath-studio/)

## Quick start

Open `index.html` in a browser, or serve the directory:

```sh
npm start
# then open http://localhost:8000
```

Run the full test suite:

```sh
npm test
```

The suite uses only `node --test` and a local DOM adapter. No packages are installed.

## What is implemented

### Assembler (`src/rv32.js`)

- All 40 RV32I base instructions: LUI, AUIPC, JAL, JALR, the six branches, five loads, three stores, the immediate ALU group, three shift immediates, the register ALU group, ECALL and EBREAK.
- Pseudo instruction expansion: `nop`, `mv`, `li` (one or two words), `la`, `j`, `jr`, `ret`, `call`, `tail`, `not`, `neg`, `seqz`, `snez`, `sgtz`, `sltz`, `beqz`, `bnez`, `bltz`, `bgez`, `blez`, `bgtz`, `bgt`, `ble`, `bgtu`, `bleu`, and the default link forms `jal target` and `jalr rs`.
- Two pass label resolution across text and data segments, `.equ` constants, additive symbol expressions such as `label + 4`, and `.globl`.
- Data directives: `.word`, `.half`, `.short`, `.byte`, `.ascii`, `.asciz`, `.space`, `.zero`, `.align`, `.balign`, `.p2align`.
- Numeric literals in decimal, hexadecimal, binary and character form, plus string escapes.
- Comments with `#`, `;` or `//`.

### Decoder and inspector

- Rich semantic decode of the 32 bit word into opcode, registers, funct fields, sign extended immediates, instruction class, memory width and control flags.
- Disassembly with ABI or numeric register names, source line and pseudo tag annotations.
- Bit field breakdown (`funct7`, `rs2`, `rs1`, `funct3`, `rd`, `opcode`) and a control signal table.

### Five stage pipeline

IF, ID, EX, MEM and WB with explicit stage latches. The scoreboard detects read after write hazards. With full forwarding, only a load still in EX forces a one cycle bubble. Without forwarding, a producer in EX or MEM stalls the younger consumer. Control transfers resolve in EX; two static prediction modes (`not-taken` and `taken`) change the fetch stream, squash younger instructions on a misprediction and count flushes.

Every configuration is checked against an independent single cycle interpreter that executes the same program. Registers, the data segment and the retirement count must agree.

### Memory

Byte addressed, little endian, 64 KiB. Signed and unsigned byte and halfword loads. Stores to the text segment are rejected.

### Studio (`index.html`, `style.css`, `app.js`)

- Seven presets: ALU and immediates, load and store, branch loop, load use hazard, JAL and RET, Fibonacci and misaligned memory.
- Editable assembly with inline error reporting. Assemble, reset, run all, single cycle step, play, pause and a speed selector.
- Live stage diagram, stage lanes, cycle timeline with stall and flush markers, CPI, retired count, stalls, flushes and PC.
- Register file with change highlighting, data segment word grid, machine code table with clickable words, bit field inspector and control signals.
- Functional reference panel with its own step, run and state comparison.
- Four exports: program JSON, functional trace CSV, pipeline timeline CSV and a verification report.
- Light and dark theme, help dialog and keyboard shortcuts: `S` step, `P` play or pause, `R` reset, `A` assemble, `Escape` close help. Single key shortcuts can be switched off with the Shortcuts checkbox, and every control shows a visible focus indicator.

## Verification

Verified on Node v26.8.1 with `npm test`:

- 183 tests, 183 passed, 0 failed.
- 26 assembler, decoder, ALU and memory tests.
- 39 functional and pipeline differential tests. Every one of the seven presets, all ten ALU operations, all six immediate operations, twelve shift cases, nested loops, load store chains and all six branch conditions are compared across four pipeline configurations (forwarding on or off, prediction not-taken or taken).
- 18 correctness invariants and export tests, including a full 40 instruction assembler and disassembler round trip.
- 47 hardening tests: operand validation, duplicate labels, directive placement, CSR decode, twenty five pseudo instructions, misaligned little endian accesses, x0 writes, sign extension, hazard and flush structure.
- 35 DOM interaction tests covering boot, presets, stepping, playback, tabs, bit fields, registers, exports, theme, help and keyboard.
- 18 accessibility and security tests: content security policy, offline operation, inert error rendering, WCAG 2.1.4 shortcut toggle, WCAG 2.4.7 focus indicators and tab semantics.

The differential check also runs in the browser on every assembly and is displayed in the pipeline panel.

## Files

| Path | Purpose |
| --- | --- |
| `src/rv32.js` | Zero dependency engine: assembler, decoder, memory, functional CPU, pipeline, presets, exports |
| `index.html` | Studio layout and controls |
| `style.css` | Responsive light and dark theme |
| `app.js` | Browser controller and visualization |
| `test/dom-harness.cjs` | Deterministic local DOM adapter for Node tests |
| `test/engine.test.js` | Decoder, assembler, ALU and memory tests |
| `test/pipeline.test.js` | Functional and differential pipeline tests |
| `test/invariants.test.js` | Structural invariants, CPI, exports and source hygiene |
| `test/ui.test.js` | DOM interaction tests |
| `DEVPOST_UPGRADE.md` | Build and verification narrative |

## License

MIT
