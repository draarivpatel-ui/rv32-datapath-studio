# RV32 Datapath Studio

Submission copy for the Devpost form. Every count on this page was recomputed from the repository source at the commit that added this file, and the last section shows how to reproduce each one.

## Elevator pitch

Step an RV32I program through a five stage pipeline, make hazards and branch prediction visible, and check every run against an independent reference.

## Links

- [Live demo](https://aariv.xyz/rv32-datapath-studio/)
- [Source code](https://github.com/draarivpatel-ui/rv32-datapath-studio)

## Built with

- JavaScript, HTML and CSS, with no frameworks and no runtime dependencies
- Node.js, for the test suite (`node --test`), the local static server and the demo recorder
- GitHub Actions, which runs the full suite on every push

## 60 second judge demo script

1. Open the live demo. Click **Run 30s Judge Demo** in the proof strip above the fold. It loads **Predictor playground**, runs the real GShare versus static branch tournament, verifies the live pipeline exactly against the reference ISA, replays a cache trace, and fills the live verdict card with CPI and exact-match evidence while the machine finishes at its final CPI.
2. The **ALU and immediates** preset loads and assembles automatically on first paint. Point to the **Assemble**, **Reset**, **Run all**, **Step cycle**, **Play** and **Pause** controls, then press **Step cycle** twice so the IF, ID, EX, MEM and WB lanes and the cycle timeline start moving. Click **Run all**. The stat cards show cycle count, retired instructions, CPI, stalls, flushes and PC. The verification badge reports whether the pipeline agrees with the independent functional reference. Click **Compare states** in the Functional reference panel for the explicit MATCH result.
3. In Machine code, click a row in the program table, then open **Bit fields**. The selected word breaks into funct7, rs2, rs1, funct3, rd and opcode with control signals beside it. Toggle **ABI names** in the register file to switch between ABI and x register names.
4. Choose the **Load use hazard** preset. Run it once with **Forwarding** checked, then uncheck forwarding and run it again. The stall count, cycle count and timeline bubbles show the cost of the dependent load. Choose **Branch loop** or **Fibonacci** and switch **Branch prediction** between not taken, taken, bimodal 2-bit and gshare.
5. Choose **Predictor playground**. The predictor tournament table already compares static not-taken, bimodal and GShare with branches, mispredicts, accuracy, redirects, flush cost, cycles, CPI and speedup. Scroll to branch sites and predictor state for per-branch evidence and the live global history bits.
6. In **L1 data cache**, choose direct mapped, 2 way LRU or 4 way LRU, then adjust size and line geometry. Choose the **Load and store** preset and click **Run all** to show hit rate, AMAT, extra cycles, compulsory, conflict and capacity misses, the direct versus 2 way comparison, recent accesses and line state.
7. Finish in **Exports and self tests**. Click **Audit bundle** for the four deterministic files, **Bookmark URL** for the state restoring link, and **Run self-tests** for the in page 60 check battery. Open **Help** to show the keyboard shortcuts and judge oriented guide.

## Inspiration

A pipeline diagram in a textbook is a still picture of a machine that never holds still. It cannot show why a load costs one bubble, why switching forwarding off changes the cycle count, or why a backward loop behaves differently under a taken predictor. These effects are easy to state as rules and hard to see in action.

RV32 Datapath Studio was built to make them visible. Every rule can be stepped through one clock at a time, measured, and checked against a second machine that runs the same program with no pipeline at all.

## What it does

The studio is an RV32I workstation that runs entirely in the browser. Write assembly or load a preset, assemble it, then run the machine words through two independent implementations. The first is a five stage pipeline (IF, ID, EX, MEM and WB) with optional forwarding and a choice of branch predictors. The second is a single cycle reference interpreter. After every assembly the studio compares the registers, the data segment and the number of retired instructions of the two machines, and it shows the result in the pipeline panel.

The eight presets are ALU and immediates, load and store, branch loop, load use hazard, JAL and RET, Fibonacci, misaligned memory and a predictor playground.

The workbench shows the stage diagram, a cycle timeline with stall and flush markers, the cycle count, retired instructions, CPI, stalls, flushes and the program counter. It also shows the register file with change highlighting, the data segment as little endian words, and a machine code table. Selecting a word breaks it into its bit fields and lists its control signals.

Two workbenches sit beside the pipeline. The branch predictor tournament runs the active program through the real pipeline once each with static not-taken, a 2 bit saturating bimodal table and GShare, then reports mispredicts, accuracy, redirects, cycles, CPI and speedup. The L1 data cache workbench traces every load and store through a direct mapped, 2 way or 4 way cache and classifies each miss as compulsory, conflict or capacity.

Exports cover a hex memory image, a pipeline trace with SHA-256 checksums, CSV timelines, a verification report, a four file audit bundle that is byte for byte identical across runs, and a bookmark link that carries the whole configuration.

A battery of 60 checks runs inside the page on demand, and the repository test suite holds 361 tests.

## How we built it

The engine is one file, `src/rv32.js`, written as a plain script that loads unchanged in Node and in the browser. Its assembler collects labels in a first pass and emits words in a second, so pseudo instruction expansion has a fixed word count in both passes and label addresses stay stable. All 40 RV32I base instructions assemble, and each one disassembles back to the identical 32 bit word.

The pipeline uses explicit stage latches. Hazards are checked against the instructions in EX and MEM, so with forwarding only a load still in EX stalls the younger consumer, and without forwarding any producer in EX or MEM does. Control transfers resolve in EX, and a misprediction squashes the two younger stages.

The reference interpreter has no timing of its own. It shares the decode, ALU, branch and memory helpers of the pipeline, so the comparison between the two machines tests pipeline timing rather than a second copy of the instruction semantics.

A second file, `src/microarch.js`, holds the predictors, the cache model, SHA-256, the export formats and the bookmark codec. The interface is plain HTML, CSS and JavaScript with one state object. It loads no external scripts, styles or fonts, and its Content Security Policy blocks every script connection to the network.

The tests load the shipped page into a local DOM adapter (`scripts/dom-harness.cjs`), so the interface tests exercise the real page rather than a mock.

## Challenges we ran into

1. Trusting the pipeline. A simulator that agrees only with itself proves nothing, so the project was built around a differential check. Every preset runs through four pipeline configurations (forwarding on or off, prediction not-taken or taken) and through the reference interpreter, and all 32 pairs must agree on every register, the data segment and the retirement count. A change to the pipeline that changes a result fails a test.
2. Getting stall timing right. A stall has to insert a bubble in the correct cycle, and the timeline has to show it. With forwarding, an adjacent load and use costs exactly one bubble, and the stalled cycle shows an empty EX column. A load followed by an independent instruction costs nothing.
3. Keeping predictor state honest under speculation. GShare shifts its history register at fetch time, before the branch outcome is known. A test checks that a mispredict restores the history to its state before the branch, followed by the real outcome.
4. Instrumenting memory without changing it. The cache model observes loads and stores from both machines, while instructions squashed after a misprediction never reach it and the architectural results stay the same.
5. Passing on more than one system. The local server starts only when it is run as the main script, and its check used to compare two raw paths. On macOS the temporary folder sits behind a symbolic link, so the two paths differed and the server exited without a message. Comparing real paths fixed it, so the suite no longer depends on where the temporary folder lives.

## Accomplishments that we're proud of

- All 40 RV32I base instructions assemble and disassemble back to the identical 32 bit word.
- The suite holds 361 tests and all of them pass. They cover the assembler, decoder, ALU and memory (29), the pipeline and the differential check (47), predictors (41), the cache model (33), exports (36), the workbench (27), adversarial input (21), structural invariants (20), hardening (47), interface behavior (35), accessibility and security (15), the local server (9) and static integrity (1).
- On the shipped predictor playground, GShare mispredicts 6 of 24 branches against 15 for static not-taken, and the run shrinks from 87 cycles to 69. On the Fibonacci preset the learned predictors cut mispredicts from 9 to 1.
- Taken prediction reduces flushes on the Fibonacci loop from 18 to 2 while the same 55 instructions retire.
- Switching forwarding off never lowers the stall count or the cycle count on any of the eight presets.
- The page has no runtime dependencies, loads nothing from other sites and blocks script connections to the network.
- The 1-click **Run 30s Judge Demo** is a real end-to-end proof rather than a scripted overlay: it exercises the shipped assembler, five stage pipeline, predictor tournament, differential reference check, cache model and live CPI renderer in one action.

## What we learned

- A second, simpler machine is the cheapest way to test a complicated one. The reference interpreter has no timing at all, which is exactly why a mismatch points at the pipeline.
- A test can pass on one system and fail on another for a reason that has nothing to do with the algorithm. The macOS path failure was found by running the whole suite, not only the interesting tests, on a second system.
- A number that is copied by hand will eventually disagree with its source. The test count in this project once differed between the README, the submission copy and the demo video, so every count in this copy was recomputed from the source and can be checked with one command.

## What's next for RV32 Datapath Studio

- Open on a finished run, so the first screen shows cycles, stalls, flushes and the predictor table before any click.
- Record the walkthrough again at the current build, so the video, the README and this page state the same test count.
- Grow the preset set with programs that each isolate one more effect, such as a cache conflict or a branch that no predictor learns.

## Reproduce the numbers

Clone the repository and run the command below. The suite needs Node.js 22 or later and installs nothing.

```sh
npm test
```

It reports 361 tests with 361 passing and 0 failing.

## AI assistance

AI coding assistants helped write and review parts of the code, the tests and this document. The Git history records this in the co-author trailers on several commits.
