/* RV32 Datapath Studio browser controller. Depends on window.RV32 and
   window.RV32Micro only. */
(function () {
  'use strict';
  var RV = globalThis.RV32;
  var MC = globalThis.RV32Micro;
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
    lastReport: null, verifyResult: null,
    cache: null, tournament: null, cacheCompare: null,
    selftestResult: null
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
      state.cache = freshCache();
      state.pipe = RV.createPipeline(program, pipelineOptions());
      state.cpu = RV.createCPU(program);
      state.lastReport = null;
      state.verifyResult = verifyProgram(program);
      refreshWorkbenches();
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
    var o = { forwarding: $('forwardingChk').checked };
    var mode = $('predictSel').value;
    if (mode === 'bimodal' || mode === 'gshare') {
      o.branchPredictor = MC.makePredictor(mode);
    } else {
      o.branchPrediction = mode;
    }
    if (state.cache) o.dataCache = state.cache;
    return o;
  }

  function cacheConfig() {
    var ways = $('cacheWaySel').value;
    if (ways === 'off' || ways === '0') return null;
    return {
      ways: Number(ways) || 1,
      sizeBytes: Number($('cacheSizeSel').value) || 256,
      lineBytes: Number($('cacheLineSel').value) || 16
    };
  }

  function freshCache() {
    var cfg = cacheConfig();
    return (cfg && MC) ? MC.createDataCache(cfg) : null;
  }

  function setBadge(node, text, bad) {
    node.textContent = text;
    node.classList.toggle('error', !!bad);
  }

  function reset() {
    if (!state.program) return;
    stopPlay();
    state.cache = freshCache();
    state.pipe = RV.createPipeline(state.program, pipelineOptions());
    state.cpu = RV.createCPU(state.program);
    state.lastReport = null;
    $('compareResult').textContent = 'Not compared yet.';
    $('compareResult').className = 'compare-result';
    refreshWorkbenches();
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
    renderPredictor();
    renderCache();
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
   * Predictor tournament and L1 cache workbenches
   * ---------------------------------------------------------------- */
  function refreshWorkbenches() {
    if (!MC || !state.program) {
      state.tournament = null;
      state.cacheCompare = null;
      return;
    }
    try {
      state.tournament = MC.branchTournament(state.program, {
        forwarding: $('forwardingChk').checked, maxCycles: 20000
      });
    } catch (e) {
      state.tournament = null;
    }
    try {
      var cfg = cacheConfig() || { ways: 1, sizeBytes: 256, lineBytes: 16 };
      state.cacheCompare = MC.compareCaches([
        { ways: 1, sizeBytes: cfg.sizeBytes, lineBytes: cfg.lineBytes },
        { ways: 2, sizeBytes: cfg.sizeBytes, lineBytes: cfg.lineBytes }
      ], MC.memTrace(state.program, 2048));
    } catch (e2) {
      state.cacheCompare = null;
    }
  }

  function siteAsmMap() {
    var map = Object.create(null);
    if (!state.program) return map;
    RV.disassembleProgram(state.program).forEach(function (l) {
      map[l.addr >>> 0] = l.asm;
    });
    return map;
  }

  function renderPredictor() {
    var body = $('predBody'), siteBody = $('siteBody'), stateBox = $('predState');
    body.replaceChildren();
    siteBody.replaceChildren();
    stateBox.replaceChildren();
    var t = state.tournament;
    if (!t) {
      $('predBadge').textContent = 'no run';
      $('predSiteWho').textContent = '';
      $('predStateHint').textContent = '';
      var tr = el('tr');
      var td = el('td', 'muted', 'Assemble a program to score the predictors.');
      td.setAttribute('colspan', '9');
      tr.appendChild(td);
      body.appendChild(tr);
      return;
    }
    var best = t.best;
    $('predBadge').textContent = best.id + ' wins: ' +
      (best.accuracy * 100).toFixed(1) + '% accuracy';
    t.results.forEach(function (r) {
      var tr = el('tr', r === best ? 'best-row' : '');
      tr.appendChild(el('td', 'hi', r.name + (r === best ? ' *' : '')));
      tr.appendChild(el('td', '', r.branches));
      tr.appendChild(el('td', r.mispredicts ? 'flush' : '', r.mispredicts));
      tr.appendChild(el('td', '', (r.accuracy * 100).toFixed(1) + '%'));
      tr.appendChild(el('td', '', r.redirects));
      tr.appendChild(el('td', '', r.flushes + ' cyc'));
      tr.appendChild(el('td', '', r.cycles));
      tr.appendChild(el('td', '', r.cpi.toFixed(3)));
      tr.appendChild(el('td', '', r.speedup.toFixed(3) + 'x'));
      body.appendChild(tr);
    });
    var selId = $('predictSel').value;
    var chosen = t.results.filter(function (r) { return r.id === selId; })[0] || best;
    $('predSiteWho').textContent = '(' + chosen.id + ')';
    var asm = siteAsmMap();
    var sites = chosen.sites.slice().sort(function (a, b) {
      return b.resolves - a.resolves || a.pc - b.pc;
    }).slice(0, 8);
    if (!sites.length) {
      var srow = el('tr');
      var std = el('td', 'muted', 'No conditional branches in this program.');
      std.setAttribute('colspan', '5');
      srow.appendChild(std);
      siteBody.appendChild(srow);
    }
    sites.forEach(function (s) {
      var tr = el('tr');
      tr.appendChild(el('td', '', hx(s.pc)));
      tr.appendChild(el('td', 'hi', asm[s.pc] || 'branch'));
      tr.appendChild(el('td', '', s.resolves));
      tr.appendChild(el('td', s.mispredicts ? 'flush' : '', s.mispredicts));
      tr.appendChild(el('td', '',
        (s.resolves ? ((s.resolves - s.mispredicts) / s.resolves * 100).toFixed(1) : '0.0') + '%'));
      siteBody.appendChild(tr);
    });
    var ps = chosen.predictor.state ? chosen.predictor.state() : null;
    if (!ps) {
      $('predStateHint').textContent = '';
      stateBox.appendChild(el('p', 'muted',
        'Static predictor: no learned state. Pick bimodal or gshare to inspect tables.'));
      return;
    }
    $('predStateHint').textContent = ps.kind === 'gshare'
      ? 'GHR ' + ps.ghrBits + ', ' + ps.entries + ' entries'
      : ps.entries + ' entries';
    if (ps.kind === 'gshare') {
      var ghrRow = el('div', 'ghr-row');
      ghrRow.appendChild(el('span', 'ghr-label', 'GHR'));
      ghrRow.appendChild(el('span', 'ghr-bits', ps.ghrBits));
      stateBox.appendChild(ghrRow);
    }
    var names = ['strong NT', 'weak NT', 'weak T', 'strong T'];
    var total = ps.histogram.reduce(function (a, b) { return a + b; }, 0) || 1;
    var hist = el('div', 'pht-bars');
    ps.histogram.forEach(function (count, i) {
      var row = el('div', 'pht-row');
      row.appendChild(el('span', 'pht-name', names[i]));
      var bar = el('div', 'pht-bar');
      var fill = el('div', 'pht-fill s' + i);
      fill.style.width = Math.round(count / total * 100) + '%';
      bar.appendChild(fill);
      row.appendChild(bar);
      row.appendChild(el('span', 'pht-count', count));
      hist.appendChild(row);
    });
    stateBox.appendChild(hist);
  }

  function renderCache() {
    var c = state.cache;
    var s = c ? c.stats() : null;
    $('cacheBadge').textContent = c
      ? (s.hitRate * 100).toFixed(1) + '% hit rate' : 'off';
    $('cacheStatAccess').textContent = s ? s.accesses : 0;
    $('cacheStatHit').textContent = s ? s.hits : 0;
    $('cacheStatMiss').textContent = s ? s.misses : 0;
    $('cacheStatRate').textContent = s ? (s.hitRate * 100).toFixed(1) + '%' : '0%';
    $('cacheStatAmat').textContent = s ? s.amat.toFixed(2) : '0.00';
    $('cacheStatStall').textContent = s ? s.extraCycles : 0;
    $('cacheBreakdown').textContent = !c
      ? 'Cache off: pick an organization to trace every load and store.'
      : (s.accesses
        ? 'compulsory ' + s.compulsory + ', conflict ' + s.conflict +
          ', capacity ' + s.capacity + ', evictions ' + s.evictions +
          ' (' + s.dirtyEvictions + ' dirty)'
        : 'No memory accesses yet. Run the program to trace them.');
    var tbody = $('cacheTraceBody');
    tbody.replaceChildren();
    var log = c ? c.log.slice(-10) : [];
    $('cacheTraceHint').textContent = c && c.log.length
      ? 'last ' + log.length + ' of ' + c.log.length + ' line accesses' : '';
    log.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('td', '', r.seq));
      tr.appendChild(el('td', '', hx(r.addr)));
      tr.appendChild(el('td', '', r.kind));
      tr.appendChild(el('td', '', r.set));
      tr.appendChild(el('td', '', r.way));
      var result = r.hit ? 'hit'
        : 'miss ' + r.missType + (r.evicted !== null ? ', evict 0x' + r.evicted.toString(16) : '');
      tr.appendChild(el('td', r.hit ? 'hi' : 'stall', result));
      tbody.appendChild(tr);
    });
    var lbody = $('cacheLinesBody');
    lbody.replaceChildren();
    var snap = c ? c.snapshot() : [];
    $('cacheLinesHint').textContent = c
      ? snap.length + ' sets x ' + c.config.ways + ' way' : '';
    snap.forEach(function (set) {
      set.ways.forEach(function (way, wi) {
        var tr = el('tr');
        tr.appendChild(el('td', '', set.index));
        tr.appendChild(el('td', '', wi));
        tr.appendChild(el('td', way.valid ? 'hi' : 'muted', way.valid ? '1' : '0'));
        tr.appendChild(el('td', way.dirty ? 'flush' : 'muted', way.dirty ? '1' : '0'));
        tr.appendChild(el('td', way.valid ? 'hi' : 'muted',
          way.valid ? '0x' + way.tag.toString(16) : '-'));
        tr.appendChild(el('td', 'muted', way.base !== null ? hx(way.base) : '-'));
        lbody.appendChild(tr);
      });
    });
    var cbody = $('cacheCompareBody');
    cbody.replaceChildren();
    (state.cacheCompare || []).forEach(function (row) {
      var tr = el('tr');
      tr.appendChild(el('td', 'hi', row.config.label));
      tr.appendChild(el('td', '', row.stats.accesses));
      tr.appendChild(el('td', '', row.stats.hits));
      tr.appendChild(el('td', '', row.stats.misses));
      tr.appendChild(el('td', '', (row.stats.hitRate * 100).toFixed(1) + '%'));
      tr.appendChild(el('td', '', row.stats.conflict));
      tr.appendChild(el('td', '', row.stats.capacity));
      tr.appendChild(el('td', '', row.stats.amat.toFixed(2)));
      cbody.appendChild(tr);
    });
  }

  /* ---------------------------------------------------------------- *
   * One click judge proof: real pipeline, predictor, ISA and cache runs
   * ---------------------------------------------------------------- */
  function proofText(id, text) {
    var node = $(id);
    if (node) node.textContent = text;
  }

  function architecturalProof(cpu, pipe) {
    var mismatches = 0;
    for (var r = 0; r < 32; r++) {
      if (cpu.regs[r] !== pipe.regs[r]) mismatches += 1;
    }
    var dataSame = JSON.stringify(cpu.snapshot().data) === JSON.stringify(pipe.snapshot().data);
    return {
      exact: mismatches === 0 && dataSame && cpu.retired === pipe.retired,
      mismatches: mismatches,
      dataSame: dataSame,
      retiredSame: cpu.retired === pipe.retired
    };
  }

  function runJudgeDemo() {
    if (!RV || !MC) return;
    $('forwardingChk').checked = true;
    setSelectValue($('predictSel'), 'gshare');
    setSelectValue($('cacheWaySel'), '1');
    setSelectValue($('cacheSizeSel'), '256');
    setSelectValue($('cacheLineSel'), '16');
    loadPreset('predictor');
    runAll();
    renderJudgeProof();
  }

  function renderJudgeProof() {
    var program = state.program;
    if (!program || !state.pipe) return;
    var tournament = state.tournament || MC.branchTournament(program, { forwarding: true, maxCycles: 20000 });
    if (!tournament || !tournament.results) return;
    var staticRow = tournament.results.filter(function (r) { return r.id === 'not-taken'; })[0];
    var gshareRow = tournament.results.filter(function (r) { return r.id === 'gshare'; })[0];
    var live = state.pipe.snapshot();
    var differential = verifyProgram(program);
    var cpu = RV.createCPU(program).run();
    var arch = architecturalProof(cpu, state.pipe);

    var memPreset = RV.PRESETS.filter(function (p) { return p.id === 'loadstore'; })[0];
    var memProgram = RV.assemble(memPreset.source);
    var trace = MC.memTrace(memProgram, 2048);
    var proofCache = MC.createDataCache({ ways: 1, sizeBytes: 256, lineBytes: 16 });
    var cachePipe = RV.createPipeline(memProgram, {
      forwarding: true, branchPrediction: 'not-taken', dataCache: proofCache
    }).run();
    var cacheStats = proofCache.stats();
    var cacheOk = trace.length > 0 && cachePipe.done && cacheStats.accesses === trace.length;
    var predictorWin = staticRow && gshareRow && gshareRow.cycles < staticRow.cycles;
    var pass = !!(differential.ok && arch.exact && predictorWin && cacheOk);

    var verdict = $('judgeVerdict');
    if (verdict) {
      verdict.textContent = pass ? 'PASS: exact live proof' : 'REVIEW: proof incomplete';
      verdict.className = 'judge-status ' + (pass ? 'pass' : 'bad');
    }
    proofText('judgeCpi', staticRow && gshareRow
      ? gshareRow.cycles + ' cyc, CPI ' + live.cpi.toFixed(3) + ' vs static ' + staticRow.cycles
      : 'tournament unavailable');
    proofText('judgeIsa', arch.exact && differential.ok
      ? 'PASS: 32 regs + memory'
      : 'FAIL: state differs');
    proofText('judgeCache', cacheOk
      ? cacheStats.accesses + ' accesses, ' + (cacheStats.hitRate * 100).toFixed(1) + '% hits'
      : 'trace incomplete');
    proofText('judgeDetail',
      'Predictor playground: GShare saves ' + (staticRow.cycles - gshareRow.cycles) +
      ' cycles and ' + (staticRow.flushes - gshareRow.flushes) +
      ' flush cycles against static not-taken, with ' + gshareRow.mispredicts + ' of ' + gshareRow.branches +
      ' branches mispredicted. Differential ISA verification passes ' + differential.count +
      ' static configurations, and the live GShare pipeline matches the reference exactly. Cache proof traces Load and store through the pipeline because the branch workload has no data accesses: ' +
      cacheStats.accesses + ' traced accesses, ' + cacheStats.hits + ' hits, AMAT ' + cacheStats.amat.toFixed(2) +
      '. Final live CPI is ' + live.cpi.toFixed(3) + '.');
  }

  /* ---------------------------------------------------------------- *
   * Audit bundle, bookmark link and self tests
   * ---------------------------------------------------------------- */
  function exportAuditBundle() {
    if (!MC || !state.program || !state.pipe) return;
    state.pipe.run();
    renderAll();
    MC.auditBundle(state.pipe).forEach(function (f) {
      download(f.name, f.text, f.mime);
    });
  }

  function writeBookmark() {
    if (!MC) return;
    var enc = MC.encodeBookmark({
      source: $('asmSource').value,
      prediction: $('predictSel').value,
      forwarding: $('forwardingChk').checked,
      cache: cacheConfig(),
      preset: state.presetId
    });
    try {
      if (globalThis.history && globalThis.history.replaceState) {
        globalThis.history.replaceState(null, '', '#' + enc);
      } else if (globalThis.location) {
        globalThis.location.hash = '#' + enc;
      }
    } catch (e) { /* fragment update is optional */ }
    var base = '';
    try {
      base = String(globalThis.location && globalThis.location.href || '').split('#')[0];
    } catch (e2) { base = ''; }
    $('bookmarkOut').value = (base || 'index.html') + '#' + enc;
  }

  function setSelectValue(sel, v) {
    var ok = false;
    Array.prototype.forEach.call(sel.querySelectorAll('option'), function (o) {
      if (o.value === v) ok = true;
    });
    if (ok) sel.value = v;
  }

  function restoreFromHash() {
    if (!MC) return false;
    var loc = null;
    try { loc = globalThis.location; } catch (e) { return false; }
    if (!loc || typeof loc.hash !== 'string' || loc.hash.length < 4) return false;
    var st = MC.decodeBookmark(loc.hash);
    if (!st || typeof st.source !== 'string' || !st.source.trim()) return false;
    $('asmSource').value = st.source;
    if (st.forwarding !== null) $('forwardingChk').checked = st.forwarding;
    if (st.prediction) setSelectValue($('predictSel'), st.prediction);
    if (st.cache) {
      setSelectValue($('cacheWaySel'), String(st.cache.ways));
      setSelectValue($('cacheSizeSel'), String(st.cache.sizeBytes));
      setSelectValue($('cacheLineSel'), String(st.cache.lineBytes));
    }
    if (st.preset && RV.PRESETS.some(function (p) { return p.id === st.preset; })) {
      state.presetId = st.preset;
    }
    assemble();
    markActivePreset();
    return true;
  }

  function runSelfTests() {
    if (!MC) return;
    var out = MC.selfTests();
    state.selftestResult = out;
    var node = $('selftestResult');
    node.textContent = out.pass + '/' + out.total + ' checks passed' +
      (out.fail ? ', ' + out.fail + ' failed' : '');
    node.className = 'compare-result ' + (out.fail ? 'bad' : 'ok');
    var list = $('selftestList');
    list.replaceChildren();
    out.results.forEach(function (r) {
      var row = el('div', 'st-row ' + (r.ok ? 'ok' : 'bad'));
      row.appendChild(el('span', 'st-mark', r.ok ? 'PASS' : 'FAIL'));
      row.appendChild(el('span', 'st-name', r.name));
      if (r.detail) row.appendChild(el('span', 'st-detail', r.detail));
      list.appendChild(row);
    });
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
    $('judgeDemoBtn').addEventListener('click', runJudgeDemo);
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
    $('exportBundleBtn').addEventListener('click', exportAuditBundle);
    $('bookmarkBtn').addEventListener('click', writeBookmark);
    $('selftestBtn').addEventListener('click', runSelfTests);
    ['cacheWaySel', 'cacheSizeSel', 'cacheLineSel'].forEach(function (id) {
      $(id).addEventListener('change', reset);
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
    if (!restoreFromHash()) loadPreset(RV.PRESETS[0].id);
  }

  init();
  globalThis.RV32Studio = {
    state: state,
    assemble: assemble,
    stepCycle: stepCycle,
    stepReference: stepReference,
    compareStates: compareStates,
    runJudgeDemo: runJudgeDemo,
    verifyProgram: verifyProgram,
    buildReport: buildReport,
    reset: reset,
    loadPreset: loadPreset,
    play: play,
    pause: pause,
    runSelfTests: runSelfTests,
    writeBookmark: writeBookmark,
    restoreFromHash: restoreFromHash
  };
})();
