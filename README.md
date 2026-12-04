# RV32 Datapath Studio

An interactive RV32I workstation: a two pass assembler, a machine code decoder, a five stage pipeline simulator, a branch predictor tournament bench, an L1 data cache model and a single cycle functional reference model, all running locally in the browser with zero dependencies.

**Live demo:** [https://aariv.xyz/rv32-datapath-studio/](https://aariv.xyz/rv32-datapath-studio/)

**Devpost submission:** [DEVPOST_SUBMISSION.md](DEVPOST_SUBMISSION.md)

## Quick start

Open `index.html` in a browser, or serve the directory:

```sh
npm start
# then open http://127.0.0.1:8000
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

IF, ID, EX, MEM and WB with explicit stage latches. The scoreboard detects read after write hazards. With full forwarding, only a load still in EX forces a one cycle bubble. Without forwarding, a producer in EX or MEM stalls the younger consumer. Control transfers resolve in EX; two static prediction modes (`not-taken` and `taken`) plus any dynamic predictor object change the fetch stream, squash younger instructions on a misprediction and count flushes, redirects and branch resolutions.

Every configuration is checked against an independent single cycle interpreter that executes the same program. Registers, the data segment and the retirement count must agree.

### Branch predictors (`src/microarch.js`)

- Static not-taken and static taken, a 2-bit saturating bimodal table and GShare (global history register XOR program counter index, with speculative history shifts at fetch and repair on a mispredict).
- Per-branch-site statistics, saturating counter histograms and a live global history display.
- The predictor tournament runs the active program through the real pipeline once per predictor and reports mispredicts, accuracy, redirect count, flush cost, cycles, CPI and speedup over the static not-taken baseline.
- On the shipped Predictor playground preset: not-taken 15 mispredicts (87 cycles), bimodal 13 (83), GShare 6 (69). On the Fibonacci preset the learned predictors drop 9 mispredicts to 1.

### L1 data cache (`src/microarch.js`)

- Direct mapped, 2 way and 4 way set associative organizations over configurable size and line geometry, write allocate, write back and LRU replacement inside each set.
- Live hit rate, miss count, AMAT and penalty cycles, plus a shadow fully associative cache that classifies every miss as compulsory, conflict or capacity (the textbook 3C model).
- Recent access log, per set line state (valid, dirty, tag, base) and a side by side direct mapped versus 2 way comparison on the running program.
- The cache instruments both the functional CPU and the pipeline MEM stage: squashed loads never touch it, architectural results are unchanged.

### Deterministic audit exports

- `programToHex`: Verilog style hex memory image with `@` address runs.
- `pipelineTraceJSON`: a cycle by cycle trace document with a checksum block (pure JS SHA-256) for the hex image and the cycle rows.
- `auditBundle`: trace JSON, timeline CSV, hex image and a `sha256sum` manifest, all byte deterministic across runs.
- URL hash bookmarks encode the program source, predictor mode, forwarding flag and cache geometry in the fragment for a shareable configuration link.

### Memory

Byte addressed, little endian, 64 KiB. Signed and unsigned byte and halfword loads. Stores to the text segment are rejected. The fixed layout holds at most 1024 text words before the `0x1000` data base and 61,440 data bytes; larger assemblies fail instead of silently truncating.

### Studio (`index.html`, `style.css`, `app.js`)

- Eight presets: ALU and immediates, load and store, branch loop, load use hazard, JAL and RET, Fibonacci, misaligned memory and a predictor playground built to separate the three predictors.
- Editable assembly with inline error reporting. Assemble, reset, run all, single cycle step, play, pause and a speed selector.
- Live stage diagram, stage lanes, cycle timeline with stall and flush markers, CPI, retired count, stalls, flushes and PC.
- Register file with change highlighting, data segment word grid, machine code table with clickable words, bit field inspector and control signals.
- Functional reference panel with its own step, run and state comparison.
- Predictor tournament panel, L1 cache workbench, audit bundle export, bookmark link and an in-page `Run Self-Tests` button that executes a 60 check battery covering architectural equivalence, predictor behavior, cache classification and export determinism.
- Exports: program JSON, functional trace CSV, pipeline timeline CSV, a verification report, the four file audit bundle and a shareable bookmark link.
- Light and dark theme, help dialog and keyboard shortcuts: `S` step, `P` play or pause, `R` reset, `A` assemble, `Escape` close help. Single key shortcuts can be switched off with the Shortcuts checkbox, and every control shows a visible focus indicator.

## Verification

`npm test` passes on macOS with Node v26.8.1, using the system default temporary folder. The same suite runs on a Linux runner with Node 22 on every push to `main`.

[![CI](https://github.com/draarivpatel-ui/rv32-datapath-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/draarivpatel-ui/rv32-datapath-studio/actions/workflows/ci.yml)

- 363 tests, 363 passed, 0 failed.
- 29 assembler, decoder, ALU and memory tests.
- 47 functional and pipeline differential tests. Every one of the eight presets, all ten ALU operations, all six immediate operations, twelve shift cases, nested loops, load store chains and all six branch conditions are compared across pipeline configurations.
- 41 predictor tests: saturating counter transitions, bimodal indexing and aliasing, GShare history shifts and mispredict repair, static mode parity, architectural equivalence under dynamic predictors and tournament metrics.
- 33 cache tests: geometry validation, hit and miss accounting, 3C classification, LRU eviction, line spanning accesses, program tracing and engine instrumentation.
- 36 audit tests: SHA-256 vectors checked against Node crypto, hex image format, trace JSON schema and checksums, bundle determinism and bookmark round trips.
- 27 workbench tests: battery coverage, panel rendering, control wiring, downloads, bookmarking and hash restore through the local DOM adapter.
- 21 adversarial tests, 20 correctness invariants and export tests, 47 hardening tests, 35 DOM interaction tests and 15 accessibility and security tests.
- 9 development-server regressions covering loopback binding, browser assets, traversal, disallowed files and symlinks, plus 1 static-integrity regression and 2 social preview card tests.

A headless Chromium audit (`scripts/browser-audit.mjs`) additionally exercises the real page at 1440x900 and 390x844: predictor selection, cache configuration, stepping, running, all exports, bookmark restore and the self tests. 38 checks, all passing: zero console errors, zero uncaught page errors, zero external network requests and zero horizontal overflow.

The differential check also runs in the browser on every assembly and is displayed in the pipeline panel. The 60 check self test battery is exposed as `RV32Micro.selfTests()` and behind the Run Self-Tests button.

## Files

| Path | Purpose |
| --- | --- |
| `src/rv32.js` | Zero dependency engine: assembler, decoder, memory, functional CPU, pipeline, presets, exports |
| `src/microarch.js` | Predictors, L1 cache, SHA-256, trace and audit exports, bookmark codec, self tests |
| `index.html` | Studio layout and controls |
| `style.css` | Responsive light and dark theme |
| `app.js` | Browser controller and visualization |
| `scripts/dom-harness.cjs` | Deterministic local DOM adapter for Node tests |
| `test/engine.test.js` | Decoder, assembler, ALU and memory tests |
| `test/pipeline.test.js` | Functional and differential pipeline tests |
| `test/predictors.test.js` | Predictor state machines and pipeline integration |
| `test/cache.test.js` | L1 cache model, classification and instrumentation |
| `test/audit.test.js` | SHA-256, hex, trace JSON, bundle and bookmark tests |
| `test/workbench.test.js` | Self test battery and workbench UI tests |
| `test/invariants.test.js` | Structural invariants, CPI, exports and source hygiene |
| `test/ui.test.js` | DOM interaction tests |
| `scripts/browser-audit.mjs` | Headless Chromium audit for both viewports |
| `DEVPOST_UPGRADE.md` | Build and verification narrative |
| `DEVPOST_SUBMISSION.md` | Devpost submission copy with reproducible numbers |

## License

MIT
