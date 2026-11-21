/* RV32 Datapath Studio browser controller. Depends on window.RV32 only. */
(function () {
  'use strict';
  var RV = globalThis.RV32;
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  var hx = function (v) { return RV.formatWord(v >>> 0); };

  var state = {
    program: null, pipe: null, cpu: null,
    presetId: null, selectedWord: -1, playing: false,
    tick: 0, speed: 1, theme: 'dark', shortcuts: true,
    lastReport: null, verifyResult: null
  };

  /* ---------------------------------------------------------------- *
   * Presets and assembly
   * ---------------------------------------------------------------- */
  function buildPresets() {
    var row = $('presetRow');
    row.replaceChildren();
    RV.PRESETS.forEach(function (p) {
      var b = el('button', 'preset-btn', p.name);
      b.type = 'button';
      b.dataset.preset = p.id;
      b.title = p.description;
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', function () { loadPreset(p.id); });
      row.appendChild(b);
    });
  }

  function loadPreset(id) {
    var p = RV.PRESETS.find(function (x) { return x.id === id; });
    if (!p) return;
    $('asmSource').value = p.source;
    state.presetId = id;
    markActivePreset();
    assemble();
  }

  function markActivePreset() {
    Array.prototype.forEach.call($('presetRow').querySelectorAll('.preset-btn'), function (b) {
      var on = b.dataset.preset === state.presetId;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function assemble() {
    var src = $('asmSource').value;
    stopPlay();
    try {
      var program = RV.assemble(src);
      state.program = program;
      state.selectedWord = program.text.length ? 0 : -1;
      state.pipe = RV.createPipeline(program, pipelineOptions());
      state.cpu = RV.createCPU(program);
      state.lastReport = null;
      state.verifyResult = verifyProgram(program);
      $('asmErrors').hidden = true;
      $('asmErrors').textContent = '';
      setBadge($('asmStatus'), 'Assembled', false);
      $('wordCount').textContent = program.text.length + ' words';
      $('refBadge').textContent = '0 instructions';
      $('compareResult').textContent = 'Not compared yet.';
      $('compareResult').className = 'compare-result';
      buildProgramTable();
      buildDatapath();
      renderFields();
      renderAll();
    } catch (err) {
      $('asmErrors').hidden = false;
      $('asmErrors').textContent = String(err.message || err);
      setBadge($('asmStatus'), 'Assembly error', true);
    }
  }

  function pipelineOptions() {
    return {
      forwarding: $('forwardingChk').checked,
      branchPrediction: $('predictSel').value
    };
  }

  function setBadge(node, text, bad) {
    node.textContent = text;
    node.classList.toggle('error', !!bad);
  }

  function reset() {
    if (!state.program) return;
    stopPlay();
    state.pipe = RV.createPipeline(state.program, pipelineOptions());
    state.cpu = RV.createCPU(state.program);
    state.lastReport = null;
    $('compareResult').textContent = 'Not compared yet.';
    $('compareResult').className = 'compare-result';
    renderAll();
  }

  /* ---------------------------------------------------------------- *
   * Machine code table and bit inspector
   * ---------------------------------------------------------------- */
  function buildProgramTable() {
    var body = $('programBody');
    body.replaceChildren();
    var lines = RV.disassembleProgram(state.program);
    lines.forEach(function (l, i) {
      var tr = el('tr', 'word-row');
      tr.dataset.index = String(i);
      tr.appendChild(el('td', '', hx(l.addr)));
      tr.appendChild(el('td', '', hx(l.word)));
      var asmTd = el('td', 'hi', l.asm);
      if (l.pseudo) {
        var tag = el('span', 'pseudo-tag', ' [' + l.pseudo + ']');
        asmTd.appendChild(tag);
      }
      tr.appendChild(asmTd);
      tr.appendChild(el('td', 'source-col', (l.source || '').trim()));
      tr.addEventListener('click', function () { selectWord(i); });
      body.appendChild(tr);
    });
  }

  function selectWord(i) {
    state.selectedWord = i;
    Array.prototype.forEach.call($('programBody').querySelectorAll('.word-row'), function (r) {
      r.classList.toggle('selected', Number(r.dataset.index) === i);
    });
    renderFields();
  }

  function currentWord() {
    if (!state.program || state.selectedWord < 0) return null;
    return state.program.text[state.selectedWord] || null;
  }

  function renderFields() {
    var container = $('wordBits'), signals = $('controlSignals');
    container.replaceChildren();
    signals.replaceChildren();
    var entry = currentWord();
    if (!entry) {
      container.appendChild(el('p', 'muted', 'Assemble a program to inspect bit fields.'));
      return;
    }
    var d = RV.decode(entry.word);
    var heading = el('div', 'bit-field');
    heading.appendChild(el('span', 'bf-name', 'word'));
    heading.appendChild(el('span', 'bf-bits', hx(entry.word)));
    heading.appendChild(el('span', 'bf-value', RV.formatAsm(d)));
    container.appendChild(heading);
    RV.wordBits(entry.word).forEach(function (f) {
      var row = el('div', 'bit-field');
      row.appendChild(el('span', 'bf-name', f.name));
      row.appendChild(el('span', 'bf-bits', f.bits));
      row.appendChild(el('span', 'bf-value',
        f.name + '[' + f.hi + ':' + f.lo + '] = ' + f.value + ' (0x' + f.value.toString(16) + ')'));
      container.appendChild(row);
    });
    var ctrl = RV.controlSignals(d);
    Object.keys(ctrl).forEach(function (key) {
      var item = el('div', 'control-item' + (ctrl[key] ? ' on' : ''));
      item.appendChild(el('span', 'ck', key));
      item.appendChild(el('span', 'cv', String(ctrl[key])));
      signals.appendChild(item);
    });
  }

  function buildDatapath() {
    var list = $('datapathList');
    list.replaceChildren();
    RV.DATAPATH.forEach(function (c) {
      var item = el('div', 'dp-item');
      item.appendChild(el('span', 'dp-stage', c.stage));
      item.appendChild(el('div', 'dp-name', c.name));
      item.appendChild(el('div', 'dp-detail', c.detail));
      list.appendChild(item);
    });
  }

  /* ---------------------------------------------------------------- *
   * Rendering
   * ---------------------------------------------------------------- */
  function renderAll() {
    renderStats();
    renderStages();
    renderTimeline();
    renderRegisters();
    renderMemory();
    renderTrace();
    renderVerification();
  }

  function renderStats() {
    var s = state.pipe ? state.pipe.snapshot() : null;
    $('statCycle').textContent = s ? s.cycle : 0;
    $('statRetired').textContent = s ? s.retired : 0;
    $('statCpi').textContent = s ? s.cpi.toFixed(2) : '0.00';
    $('statStalls').textContent = s ? s.stalls : 0;
    $('statFlushes').textContent = s ? s.flushes : 0;
    $('statPc').textContent = s ? hx(s.pc) : hx(0);
    $('statStalls').parentNode.classList.toggle('hot', !!s && s.stalls > 0);
    $('statFlushes').parentNode.classList.toggle('hot', !!s && s.flushes > 0);
    $('stepBtn').disabled = !state.pipe || state.pipe.done;
    $('playBtn').disabled = !state.pipe || state.pipe.done || state.playing;
    $('pauseBtn').disabled = !state.playing;
    $('refStepBtn').disabled = !state.cpu || state.cpu.halted;
    $('refRunBtn').disabled = !state.cpu || state.cpu.halted;
  }

  function renderStages() {
    var diag = $('stageDiagram'), lanes = $('stageLanes');
    diag.replaceChildren();
    lanes.replaceChildren();
    var s = state.pipe ? state.pipe.snapshot() : null;
    var names = ['IF', 'ID', 'EX', 'MEM', 'WB'];
    var row = state.pipe && state.pipe.timeline.length
      ? state.pipe.timeline[state.pipe.timeline.length - 1] : null;
    names.forEach(function (name) {
      var box = el('div', 'stage-box');
      box.appendChild(el('div', 'stage-name', name));
      var value = s ? s.stages[name] : 'idle';
      var filled = value !== 'idle' && value !== 'bubble';
      var bubble = value === 'bubble';
      if (filled) box.classList.add('filled');
      if (bubble) box.classList.add('bubble');
      box.appendChild(el('div', 'stage-inst', value));
      diag.appendChild(box);
      var lane = el('div', 'lane' + (bubble ? ' bubble' : '') +
        (row && row.note && row.note.indexOf('redirect') >= 0 ? ' redirect' : ''));
      lane.appendChild(el('span', 'lane-name', name));
      var bar = el('div', 'lane-bar');
      var fill = el('div', 'lane-fill');
      fill.style.width = filled ? '100%' : (bubble ? '38%' : '0%');
      bar.appendChild(fill);
      lane.appendChild(bar);
      lanes.appendChild(lane);
    });
  }

  function renderTimeline() {
    var body = $('timelineBody');
    body.replaceChildren();
    if (!state.pipe) return;
    var rows = state.pipe.timeline.slice(-14);
    rows.forEach(function (r, i) {
      var tr = el('tr', i === rows.length - 1 ? 'current' : '');
      tr.appendChild(el('td', '', r.cycle));
      ['IF', 'ID', 'EX', 'MEM', 'WB'].forEach(function (k) {
        var cell = el('td', r[k] ? 'hi' : '', r[k] ? r[k].asm : '');
        if (r[k] && r[k].d && r[k].d.halt) cell.className = 'halt';
        tr.appendChild(cell);
      });
      var note = r.note || '';
      if (r.stalls) note = 'stall';
      if (r.flushes) note = 'flush ' + r.flushes;
      var cls = r.stalls ? 'stall' : (r.flushes ? 'flush' : '');
      tr.appendChild(el('td', cls, note));
      body.appendChild(tr);
    });
    $('timelineHint').textContent = rows.length
      ? 'cycles ' + rows[0].cycle + ' to ' + rows[rows.length - 1].cycle : 'no cycles yet';
  }

  function renderRegisters() {
    var grid = $('regGrid');
    grid.replaceChildren();
    var useAbi = $('abiChk').checked;
    var regs = state.pipe ? state.pipe.snapshot().regs : new Array(32).fill(0);
    var before = state.cpu && state.cpu.events.length
      ? state.cpu.events[state.cpu.events.length - 1].regsBefore : new Array(32).fill(0);
    for (var i = 0; i < 32; i++) {
      var cell = el('div', 'reg-cell' + (regs[i] !== before[i] ? ' changed' : '') + (i === 0 ? ' zero' : ''));
      cell.appendChild(el('span', 'rn', useAbi ? RV.ABI[i] : 'x' + i));
      cell.appendChild(el('span', 'rv', hx(regs[i])));
      grid.appendChild(cell);
    }
  }

  function renderMemory() {
    var grid = $('memGrid');
    grid.replaceChildren();
    var words = state.pipe ? state.pipe.snapshot().data : [];
    words.slice(0, 16).forEach(function (w) {
      var cell = el('div', 'mem-cell');
      cell.appendChild(el('span', 'ma', hx(w.addr)));
      cell.appendChild(el('span', 'mv', hx(w.value)));
      grid.appendChild(cell);
    });
    if (!words.length) grid.appendChild(el('p', 'muted', 'No data segment.'));
  }

  function renderTrace() {
    var body = $('traceBody');
    body.replaceChildren();
    if (!state.cpu) return;
    var events = state.cpu.events.slice(-24);
    events.forEach(function (e) {
      var tr = el('tr');
      tr.appendChild(el('td', '', e.cycle));
      tr.appendChild(el('td', '', hx(e.pc)));
      tr.appendChild(el('td', e.halted ? 'halt' : 'hi', e.asm));
      var out = e.halted ? 'halt' : (e.rdVal === null || e.rdVal === undefined
        ? (e.memAccess ? e.memAccess.kind + ' ' + hx(e.memAccess.addr) : '')
        : String(e.rdVal));
      tr.appendChild(el('td', '', out));
      body.appendChild(tr);
    });
    $('refBadge').textContent = state.cpu.events.length + ' instructions';
  }

  function renderVerification() {
    var node = $('verificationBadge');
    var program = state.program;
    if (!program) { node.textContent = 'Waiting for assembly'; node.className = 'verification'; return; }
    /* The differential result is computed once per assembly and cached:
       running all four configurations on every redraw would make single
       stepping unusably slow on long programs. */
    var check = state.verifyResult || verifyProgram(program);
    state.verifyResult = check;
    node.textContent = check.ok
      ? 'Differential check: ' + check.count + ' configurations, registers and memory agree'
      : 'Differential check failed: ' + check.detail;
    node.className = 'verification ' + (check.ok ? 'ok' : 'bad');
  }

  /* ---------------------------------------------------------------- *
   * Differential verification: pipeline against functional model.
   * ---------------------------------------------------------------- */
  function verifyProgram(program) {
    var cpu = RV.createCPU(program).run();
    var configs = [
      { forwarding: true, branchPrediction: 'not-taken' },
      { forwarding: false, branchPrediction: 'not-taken' },
      { forwarding: true, branchPrediction: 'taken' },
      { forwarding: false, branchPrediction: 'taken' }
    ];
    var count = 0;
    for (var i = 0; i < configs.length; i++) {
      var pipe = RV.createPipeline(program, configs[i]).run();
      if (pipe.retired !== cpu.retired) {
        return { ok: false, count: count, detail: 'retirement mismatch' };
      }
      for (var r = 0; r < 32; r++) {
        if (pipe.regs[r] !== cpu.regs[r]) {
          return { ok: false, count: count, detail: 'x' + r + ' mismatch' };
        }
      }
      if (JSON.stringify(pipe.snapshot().data) !== JSON.stringify(cpu.snapshot().data)) {
        return { ok: false, count: count, detail: 'memory mismatch' };
      }
      count++;
    }
    return { ok: true, count: count, detail: '' };
  }

  function compareStates() {
    if (!state.program) return;
    var cpu = RV.createCPU(state.program).run();
    var pipe = RV.createPipeline(state.program, pipelineOptions()).run();
    var diffs = [];
    for (var r = 0; r < 32; r++) {
      if (cpu.regs[r] !== pipe.regs[r]) {
        diffs.push('x' + r + ': ' + cpu.regs[r] + ' vs ' + pipe.regs[r]);
      }
    }
    if (JSON.stringify(cpu.snapshot().data) !== JSON.stringify(pipe.snapshot().data)) {
      diffs.push('data segment differs');
    }
    var node = $('compareResult');
    var text = diffs.length
      ? 'MISMATCH ' + diffs.join(', ')
      : 'MATCH: ' + cpu.retired + ' instructions, 32 registers and data segment agree. Pipeline: ' +
        pipe.cycle + ' cycles, ' + pipe.stalls + ' stalls, ' + pipe.flushes + ' flushes, CPI ' +
        pipe.snapshot().cpi.toFixed(3) + '.';
    node.textContent = text;
    node.className = 'compare-result ' + (diffs.length ? 'bad' : 'ok');
    state.lastReport = text;
  }

  /* ---------------------------------------------------------------- *
   * Controls
   * ---------------------------------------------------------------- */
  function stepCycle() {
    if (!state.pipe || state.pipe.done) { stopPlay(); return; }
    state.pipe.step();
    if (state.pipe.done) stopPlay();
    renderAll();
  }

  function stepReference() {
    if (!state.cpu || state.cpu.halted) return;
    state.cpu.step();
    renderTrace();
    renderRegisters();
    renderStats();
  }

  function runReference() {
    if (!state.cpu) return;
    state.cpu.run();
    renderTrace();
    renderRegisters();
    renderStats();
  }

  function runAll() {
    if (!state.pipe) return;
    stopPlay();
    state.pipe.run();
    renderAll();
  }

  function play() {
    if (!state.pipe || state.pipe.done || state.playing) return;
    state.playing = true;
    state.tick = 0;
    renderStats();
  }

  function stopPlay() {
    state.playing = false;
    state.tick = 0;
  }

  function pause() { stopPlay(); renderStats(); }

  function animationFrame() {
    if (!state.playing || !state.pipe || state.pipe.done) { stopPlay(); renderStats(); return; }
    state.tick += 1;
    if (state.tick >= state.speed) {
      state.tick = 0;
      state.pipe.step();
      renderAll();
    }
    if (state.pipe.done) { stopPlay(); renderStats(); return; }
    requestAnimationFrame(animationFrame);
  }

  function setTab(which) {
    var decode = which === 'decode';
    $('tabDecode').classList.toggle('active', decode);
    $('tabFields').classList.toggle('active', !decode);
    $('tabDecode').setAttribute('aria-selected', decode ? 'true' : 'false');
    $('tabFields').setAttribute('aria-selected', decode ? 'false' : 'true');
    $('decodeView').hidden = !decode;
    $('fieldsView').hidden = decode;
  }

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    $('themeBtn').textContent = state.theme === 'dark' ? 'Light theme' : 'Dark theme';
    try { localStorage.setItem('rv32-theme', state.theme); } catch (e) { /* storage optional */ }
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 0);
  }

  function buildReport() {
    var check = verifyProgram(state.program);
    var s = state.pipe.snapshot();
    var lines = [
      'RV32 Datapath Studio verification report',
      'Program words: ' + state.program.text.length,
      'Data bytes: ' + state.program.data.length,
      'Pipeline: forwarding=' + s.forwarding + ', prediction=' + s.branchPrediction,
      'Cycles: ' + s.cycle + ', retired: ' + s.retired + ', CPI: ' + s.cpi.toFixed(4),
      'Stalls: ' + s.stalls + ', flushes: ' + s.flushes,
      'Differential configurations checked: ' + check.count,
      'Differential result: ' + (check.ok ? 'PASS' : 'FAIL ' + check.detail),
      'Last comparison: ' + (state.lastReport || 'not run'),
      '',
      'Final registers:'
    ];
    for (var r = 0; r < 32; r++) {
      lines.push('  ' + RV.ABI[r].padEnd(4) + ' (x' + String(r).padStart(2, '0') + ') = ' + hx(s.regs[r]) + ' (' + s.regs[r] + ')');
    }
    lines.push('', 'Program:');
    RV.disassembleProgram(state.program).forEach(function (l) {
      lines.push('  ' + hx(l.addr) + '  ' + hx(l.word) + '  ' + l.asm);
    });
    return lines.join('\n') + '\n';
  }

  function bind() {
    $('assembleBtn').addEventListener('click', assemble);
    $('resetBtn').addEventListener('click', reset);
    $('runBtn').addEventListener('click', runAll);
    $('stepBtn').addEventListener('click', stepCycle);
    $('playBtn').addEventListener('click', function () { play(); requestAnimationFrame(animationFrame); });
    $('pauseBtn').addEventListener('click', pause);
    $('refStepBtn').addEventListener('click', stepReference);
    $('refRunBtn').addEventListener('click', runReference);
    $('compareBtn').addEventListener('click', compareStates);
    $('tabDecode').addEventListener('click', function () { setTab('decode'); });
    $('tabFields').addEventListener('click', function () { setTab('fields'); });
    $('abiChk').addEventListener('change', renderRegisters);
    $('themeBtn').addEventListener('click', toggleTheme);
    $('helpBtn').addEventListener('click', function () { $('helpDialog').hidden = false; });
    $('helpCloseBtn').addEventListener('click', function () { $('helpDialog').hidden = true; });
    $('helpDialog').addEventListener('click', function (e) {
      if (e.target === $('helpDialog')) $('helpDialog').hidden = true;
    });
    $('forwardingChk').addEventListener('change', reset);
    $('predictSel').addEventListener('change', reset);
    $('speedSel').addEventListener('change', function () {
      state.speed = Math.max(1, Number($('speedSel').value) || 1);
    });
    $('keysChk').addEventListener('change', function () {
      state.shortcuts = $('keysChk').checked;
      try { localStorage.setItem('rv32-keys', state.shortcuts ? 'on' : 'off'); } catch (e) { /* storage optional */ }
    });
    /* WCAG 2.3.3 style tab pattern: arrow keys move between tabs. */
    ['tabDecode', 'tabFields'].forEach(function (id, i, ids) {
      $(id).addEventListener('keydown', function (e) {
        var d = e.key === 'ArrowRight' ? 1 : (e.key === 'ArrowLeft' ? -1 : 0);
        if (!d) return;
        e.preventDefault();
        var next = $(ids[(i + d + ids.length) % ids.length]);
        next.focus();
        next.click();
      });
    });
    $('asmSource').addEventListener('input', function () {
      if (state.presetId !== null) { state.presetId = null; markActivePreset(); }
    });
    $('exportJsonBtn').addEventListener('click', function () {
      if (!state.program) return;
      download('rv32-program.json', RV.programToJSON(state.program), 'application/json');
    });
    $('exportTraceBtn').addEventListener('click', function () {
      if (!state.cpu) return;
      download('rv32-trace.csv', RV.traceToCSV(state.cpu), 'text/csv');
    });
    $('exportTimelineBtn').addEventListener('click', function () {
      if (!state.pipe) return;
      download('rv32-timeline.csv', RV.pipelineToCSV(state.pipe), 'text/csv');
    });
    $('exportReportBtn').addEventListener('click', function () {
      if (!state.program) return;
      download('rv32-verification.txt', buildReport(), 'text/plain');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { $('helpDialog').hidden = true; return; }
      if (!state.shortcuts) return;
      if (e.target && (e.target.id === 'asmSource' || e.target.tagName === 'SELECT')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var key = String(e.key).toLowerCase();
      if (key === 's') { e.preventDefault(); stepCycle(); }
      else if (key === 'p') { e.preventDefault(); if (state.playing) pause(); else { play(); requestAnimationFrame(animationFrame); } }
      else if (key === 'r') { e.preventDefault(); reset(); }
      else if (key === 'a') { e.preventDefault(); assemble(); }
    });
  }

  function init() {
    if (!RV) return;
    buildPresets();
    bind();
    try {
      var saved = localStorage.getItem('rv32-theme');
      if (saved === 'light') toggleTheme();
      var keys = localStorage.getItem('rv32-keys');
      if (keys === 'off') { state.shortcuts = false; $('keysChk').checked = false; }
    } catch (e) { /* storage optional */ }
    state.speed = Number($('speedSel').value) || 1;
    loadPreset(RV.PRESETS[0].id);
  }

  init();
  globalThis.RV32Studio = {
    state: state,
    assemble: assemble,
    stepCycle: stepCycle,
    stepReference: stepReference,
    compareStates: compareStates,
    verifyProgram: verifyProgram,
    buildReport: buildReport,
    reset: reset,
    loadPreset: loadPreset,
    play: play,
    pause: pause
  };
})();
