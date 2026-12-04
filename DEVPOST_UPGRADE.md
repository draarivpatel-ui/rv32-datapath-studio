# RV32 Datapath Studio: see every cycle, prove every instruction

The current copy for the Devpost form is `DEVPOST_SUBMISSION.md`. This file keeps the build and verification narrative.

## Inspiration

A pipeline diagram in a textbook is static. It cannot show why a load costs one bubble, why disabling forwarding changes the cycle count, or why a backward branch behaves differently under a taken predictor. This studio turns those effects into something you can step through, measure and export. The goal was not a pretty simulator but a machine whose results can be checked against an independent interpreter at every checkpoint.

## What it does

The browser app is an RV32I engineering workbench. You write assembly, assemble it into machine words, then run those words through two independent machines: a five stage IF/ID/EX/MEM/WB pipeline with configurable forwarding and static branch prediction, and a single cycle functional interpreter. The register file, data segment and retirement count of both machines are compared and the result is shown directly in the interface.

Eight presets expose the interesting cases immediately: register arithmetic, a data segment with byte and word accesses, a countdown loop, an adjacent load use hazard, a JAL and RET call, a Fibonacci recurrence with a backward branch, a misaligned memory program that keeps every byte lane little endian, and a predictor playground built to separate the three predictors. Every one is a real program assembled by the same two pass assembler that handles custom source.

The studio shows stage occupancy per cycle, a fourteen row cycle timeline, CPI, stalls, flushes, a 32 entry register grid with change highlighting, the data segment as little endian words, and a machine code table. Clicking a word breaks it into its six bit fields and prints the decoded control signals. Exports include program JSON, trace CSV, timeline CSV and a verification report listing all final registers and the differential result.

## How we built it

`src/rv32.js` is a single UMD style engine with no runtime dependencies. It loads unchanged in Node and the browser. The assembler performs label collection in pass one and word emission in pass two, so pseudo instruction expansion has a fixed word count in both passes and label addresses stay stable. Immediate encoding is shared with the decoder, which lets a full assembler and disassembler round trip act as an oracle for all 40 base instructions.

The pipeline uses explicit stage latches. Data hazards are evaluated against the older EX and MEM stages: with forwarding, only a load still in EX stalls the younger consumer; without it, any producer in EX or MEM stalls. Control transfers resolve in EX and squash the two younger stages on a misprediction. Static taken prediction redirects fetch as soon as a branch or JAL is fetched, while JALR always waits for EX because its target depends on a register. The functional interpreter shares the same ALU, branch, memory and decode helpers, which keeps the comparison about pipeline timing rather than duplicated instruction semantics.

The UI is plain HTML, CSS and JavaScript. `app.js` owns one state object and re-renders stats, stages, timeline, registers, memory and trace from the current machine. Playback uses `requestAnimationFrame` with a configurable divider. A local DOM adapter in `scripts/dom-harness.cjs` parses the actual `index.html`, executes the actual scripts in a VM sandbox and drives clicks, key events, frames and downloads, so UI tests exercise the shipped page rather than a mock.

## Challenges

The engine had to do two jobs at once. It had to execute RV32I correctly, and it had to model the timing of a five stage pipeline without letting that timing change the result. The memory model, the functional CPU and the pipeline were built on one shared set of decode, ALU, branch and memory helpers, and the two machines then had to be proven to agree.

Several real defects surfaced during that work. Label only statements were being expanded as empty instructions and aborting assembly. Labels defined inside `.data` were lost because pass one skipped statements with no opcode. `splitArgs` incremented its parenthesis depth on `)` instead of decrementing it, so comma splitting after a memory operand was wrong. The BEQ funct3 lookup used a truthiness test that silently rejected the zero encoding. Immediate ALU instructions read register `rs2` instead of their own sign extended immediate in both machines. Additive symbol expressions such as `SIZE + 0` were rejected.

The pipeline needed three rewrites before it was trustworthy. An early version counted a halt as a retirement, let instructions fetched after `ebreak` enter the machine, and evaluated stalls against a stale EX stage. Another version speculatively fetched the wrong path under taken prediction, causing loops to retire the wrong number of instructions. The final version resolves control in EX before the stage shift, redirects fetch immediately, excludes WB from the hazard scoreboard because it commits before a consumer reaches EX, and stops fetching as soon as `ebreak` is in flight.

Stall rows also needed a correct timeline snapshot. The first implementation recorded the pre shift EX instruction in the ID column of a stalled cycle. The row now describes the actual post shift occupancy, with a null EX column marking the inserted bubble.

## Accomplishments

- All 40 RV32I base instructions assemble and disassemble back to the identical 32 bit word.
- Twenty five pseudo instructions expand with stable word counts across both assembler passes.
- Four pipeline configurations (forwarding on or off, prediction not-taken or taken) produce the same registers, data segment and retirement count as the functional interpreter for every preset and every generated program in the suite.
- Full forwarding removes the load use stall on programs with no dependent instruction and costs exactly one bubble on an adjacent dependent load.
- Disabling forwarding increases or preserves the stall count and cycle count on all eight presets.
- Taken prediction reduces control flushes on the Fibonacci loop from 18 to 2 while retiring the same 55 instructions.
- The browser runs the differential check on every assembly and reports the result in the pipeline panel.
- Exports are validated as parseable JSON, well formed CSV with quoted fields, and a verification report containing the differential PASS line.

## Verification numbers

Verified on macOS with Node v26.8.1, using the system default temporary folder, with:

```sh
npm test
```

which expands to `node --test --test-reporter=spec test/*.test.js static-integrity.test.mjs`.

**363 tests, 363 passed, 0 failed, 0 skipped.**

| Check | Coverage |
| --- | --- |
| Assembler, decoder, ALU, memory | 29 tests |
| Functional and differential pipeline | 47 tests |
| Predictor state and integration | 41 tests |
| Cache geometry, classification and instrumentation | 33 tests |
| Audit, checksum, bundle and bookmark checks | 36 tests |
| Workbench battery and rendering | 27 tests |
| Adversarial input regressions | 21 tests |
| Correctness invariants and exports | 20 tests |
| Hardening regressions | 47 tests |
| DOM interaction | 35 tests |
| Accessibility and security | 15 tests |
| Development server regressions | 9 tests |
| Static integrity regression | 1 test |
| Social preview card | 2 tests |
| RV32I base instruction round trips | 40 |
| Presets checked across four configurations | 32 preset and configuration pairs |
| Generated ALU, immediate, shift and branch programs | 10 ops, 6 ops, 12 shift cases, 24 branch cases, each across 4 configurations |
| Nested loop and load store chain regressions | 8 differential runs |
| Pipeline stages inspected per timeline cycle | 5 |
| Captured DOM console and reference errors | 0 |
