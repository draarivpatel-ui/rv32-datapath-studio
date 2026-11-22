/* rv32-datapath-studio microarchitecture workbench: dynamic branch
   predictors, an L1 data cache with 3C miss classification, deterministic
   audit exports with a pure JS SHA-256, URL hash bookmarks and an in page
   self test battery. Zero dependencies; loads in Node (module.exports)
   and in the browser (window.RV32Micro). Depends on RV32. */
(function (root, factory) {
  'use strict';
  var rv = (typeof module === 'object' && module.exports)
    ? require('./rv32.js') : root.RV32;
  var api = factory(rv);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RV32Micro = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (RV) {
  'use strict';

  function u32(v) { return v >>> 0; }
  function hex32(v) { return '0x' + (v >>> 0).toString(16).padStart(8, '0'); }
  function isPow2(n) { return n > 0 && (n & (n - 1)) === 0; }

  /* ------------------------------------------------------------------ *
   * UTF-8 and base64url helpers, dependency free so the sandboxed page
   * and bare Node contexts share identical encodings.
   * ------------------------------------------------------------------ */
  function utf8Encode(str) {
    var s = String(str), out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) { out.push(c); continue; }
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var c2 = s.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
            0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
          i++;
          continue;
        }
      }
      if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    var out = [], i = 0, n = bytes.length;
    while (i < n) {
      var b = bytes[i], cp;
      if (b < 0x80) { cp = b; i += 1; }
      else if (b < 0xe0) { cp = ((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f); i += 2; }
      else if (b < 0xf0) {
        cp = ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
        i += 3;
      } else {
        cp = ((b & 7) << 18) | ((bytes[i + 1] & 0x3f) << 12) |
          ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
        i += 4;
      }
      out.push(cp);
    }
    var s = '';
    for (var j = 0; j < out.length; j++) {
      var p = out[j];
      if (p > 0xffff) {
        p -= 0x10000;
        s += String.fromCharCode(0xd800 + (p >> 10), 0xdc00 + (p & 0x3ff));
      } else s += String.fromCharCode(p);
    }
    return s;
  }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function b64urlEncodeBytes(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : -1,
        b2 = i + 2 < bytes.length ? bytes[i + 2] : -1;
      out += B64[b0 >> 2];
      out += B64[((b0 & 3) << 4) | (b1 < 0 ? 0 : b1 >> 4)];
      if (b1 >= 0) out += B64[((b1 & 15) << 2) | (b2 < 0 ? 0 : b2 >> 6)];
      if (b2 >= 0) out += B64[b2 & 63];
    }
    return out;
  }
  var B64IDX = (function () {
    var m = Object.create(null);
    for (var i = 0; i < B64.length; i++) m[B64[i]] = i;
    return m;
  })();
  function b64urlDecodeBytes(s) {
    if (typeof s !== 'string' || /[^A-Za-z0-9\-_]/.test(s) || (s.length % 4) === 1) return null;
    var out = [];
    for (var i = 0; i < s.length; i += 4) {
      var c0 = B64IDX[s[i]], c1 = i + 1 < s.length ? B64IDX[s[i + 1]] : -1,
        c2 = i + 2 < s.length ? B64IDX[s[i + 2]] : -1,
        c3 = i + 3 < s.length ? B64IDX[s[i + 3]] : -1;
      if (c0 === undefined || c1 === -1 || c1 === undefined) return null;
      out.push((c0 << 2) | (c1 >> 4));
      if (c2 !== -1 && c2 !== undefined) out.push(((c1 & 15) << 4) | (c2 >> 2));
      if (c3 !== -1 && c3 !== undefined) {
        if (c2 === -1 || c2 === undefined) return null;
        out.push(((c2 & 3) << 6) | c3);
      }
    }
    return new Uint8Array(out);
  }
  function b64urlEncodeString(str) { return b64urlEncodeBytes(utf8Encode(str)); }
  function b64urlDecodeString(s) {
    var bytes = b64urlDecodeBytes(s);
    return bytes === null ? null : utf8Decode(bytes);
  }

  /* ------------------------------------------------------------------ *
   * SHA-256, pure JS. Input may be a string (hashed as UTF-8) or a byte
   * array. Returns the lowercase hex digest.
   * ------------------------------------------------------------------ */
  var SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
    0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
    0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
    0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
    0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }

  function sha256Hex(input) {
    var bytes = typeof input === 'string' ? utf8Encode(input) : input;
    var len = bytes.length;
    var bitLo = (len * 8) >>> 0;
    var bitHi = Math.floor(len / 0x20000000) >>> 0;
    var total = (Math.floor((len + 8) / 64) + 1) * 64;
    var msg = new Uint8Array(total);
    msg.set(bytes);
    msg[len] = 0x80;
    msg[total - 8] = (bitHi >>> 24) & 0xff;
    msg[total - 7] = (bitHi >>> 16) & 0xff;
    msg[total - 6] = (bitHi >>> 8) & 0xff;
    msg[total - 5] = bitHi & 0xff;
    msg[total - 4] = (bitLo >>> 24) & 0xff;
    msg[total - 3] = (bitLo >>> 16) & 0xff;
    msg[total - 2] = (bitLo >>> 8) & 0xff;
    msg[total - 1] = bitLo & 0xff;

    var h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var w = new Uint32Array(64);
    for (var off = 0; off < total; off += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        w[t] = ((msg[off + 4 * t] << 24) | (msg[off + 4 * t + 1] << 16) |
          (msg[off + 4 * t + 2] << 8) | msg[off + 4 * t + 3]) >>> 0;
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3],
        e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var bs1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + bs1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var bs0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (bs0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    var out = '';
    for (var k = 0; k < 8; k++) out += h[k].toString(16).padStart(8, '0');
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Branch predictors. predict(pc, d) is consulted in IF; update(pc,
   * taken) fires when a conditional branch resolves in EX, in program
   * order. JAL is unconditional so dynamic predictors always predict it
   * taken (its target is known at fetch); JALR is left to EX. The
   * 'not-taken' and 'taken' predictors reproduce the shipped static
   * modes exactly, which the parity tests pin down.
   * ------------------------------------------------------------------ */
  function siteKey(pc) { return 'x' + (pc >>> 0).toString(16); }

  /* predict() runs at fetch and stores the prediction plus any context
     the implementation needs at resolve (for GShare, the global history
     value before this branch's speculative shift). update() fires when
     the branch reaches EX in program order: it scores the site, repairs
     speculative state on a mispredict and trains the tables. */
  function makePredictor(id, options) {
    var o = options || {};
    var pred = {
      id: id, resolves: 0, mispredicts: 0,
      sites: Object.create(null), pending: Object.create(null)
    };
    var implBefore = null, implPredict, implUpdate = null, implState = null;

    if (id === 'not-taken') {
      pred.name = 'Always not-taken';
      implPredict = function () { return false; };
    } else if (id === 'taken') {
      pred.name = 'Always taken';
      implPredict = function (pc, d) { return d.isBranch || d.kind === 'jal'; };
    } else if (id === 'bimodal') {
      var entries = o.entries === undefined ? 512 : o.entries;
      var init = o.init === undefined ? 2 : o.init;
      if (!isPow2(entries) || entries < 4 || init < 0 || init > 3) {
        throw new Error('bimodal needs a power of two table >= 4 and init in [0,3]');
      }
      var table = new Uint8Array(entries);
      for (var i = 0; i < entries; i++) table[i] = init;
      pred.name = 'Bimodal 2-bit (' + entries + ' entries)';
      implPredict = function (pc, d) {
        if (d.kind === 'jal') return true;
        if (!d.isBranch) return false;
        return table[((pc >>> 2) & (entries - 1))] >= 2;
      };
      implUpdate = function (pc, taken) {
        var idx = (pc >>> 2) & (entries - 1);
        table[idx] = taken ? Math.min(3, table[idx] + 1) : Math.max(0, table[idx] - 1);
      };
      implState = function () {
        var hist = [0, 0, 0, 0];
        for (var j = 0; j < entries; j++) hist[table[j]] += 1;
        return { kind: 'bimodal', entries: entries, init: init,
          histogram: hist, table: Array.from(table) };
      };
    } else if (id === 'gshare') {
      var gEntries = o.entries === undefined ? 256 : o.entries;
      var gInit = o.init === undefined ? 2 : o.init;
      var histBits = o.historyBits === undefined ? 8 : o.historyBits;
      if (!isPow2(gEntries) || gEntries < 4 || gInit < 0 || gInit > 3 ||
          histBits < 1 || histBits > 16) {
        throw new Error('gshare needs a power of two table >= 4, init in [0,3], history in [1,16]');
      }
      var gTable = new Uint8Array(gEntries);
      for (var gi = 0; gi < gEntries; gi++) gTable[gi] = gInit;
      var ghrMask = (1 << histBits) - 1, ghr = 0;
      pred.name = 'GShare (' + histBits + ' bit history, ' + gEntries + ' entries)';
      /* The GHR shifts at fetch with the predicted direction, like real
         GShare; a resolve-time repair discards the shifts of squashed
         younger branches and inserts the true outcome. */
      implBefore = function () { return ghr; };
      implPredict = function (pc, d) {
        if (d.kind === 'jal') return true;
        if (!d.isBranch) return false;
        var r = gTable[(((pc >>> 2) ^ ghr) & (gEntries - 1))] >= 2;
        ghr = ((ghr << 1) | (r ? 1 : 0)) & ghrMask;
        return r;
      };
      implUpdate = function (pc, taken, ghrBefore, wasTaken) {
        var idx = ((pc >>> 2) ^ (ghrBefore || 0)) & (gEntries - 1);
        gTable[idx] = taken ? Math.min(3, gTable[idx] + 1) : Math.max(0, gTable[idx] - 1);
        if (wasTaken !== null && wasTaken !== !!taken) {
          ghr = ((ghrBefore << 1) | (taken ? 1 : 0)) & ghrMask;
        }
      };
      implState = function () {
        var hist = [0, 0, 0, 0];
        for (var gj = 0; gj < gEntries; gj++) hist[gTable[gj]] += 1;
        return { kind: 'gshare', entries: gEntries, init: gInit,
          historyBits: histBits, ghr: ghr,
          ghrBits: ghr.toString(2).padStart(histBits, '0'),
          histogram: hist, table: Array.from(gTable) };
      };
    } else {
      throw new Error('unknown predictor: ' + id);
    }

    pred.predict = function (pc, d) {
      var ctx = implBefore ? implBefore() : null;
      var r = !!implPredict(pc >>> 0, d);
      pred._lastCtx = ctx;
      pred.pending[siteKey(pc)] = { taken: r, ctx: ctx };
      return r;
    };
    pred.update = function (pc, taken, ctx, predTaken) {
      var key = siteKey(pc);
      var p = Object.prototype.hasOwnProperty.call(pred.pending, key)
        ? pred.pending[key] : null;
      if (p) delete pred.pending[key];
      var s = pred.sites[key] || (pred.sites[key] = {
        pc: pc >>> 0, resolves: 0, mispredicts: 0
      });
      s.resolves += 1;
      pred.resolves += 1;
      /* The caller may attach the fetch-time context directly (the pipeline
         carries it on the instruction), which keeps several in-flight copies
         of one static branch distinct; otherwise fall back to the pending
         entry for the newest prediction of that site. */
      var useCtx = ctx !== undefined ? ctx : (p ? p.ctx : null);
      var useTaken = predTaken !== undefined ? !!predTaken
        : (p ? p.taken : null);
      var mispred = useTaken !== null && useTaken !== !!taken;
      if (mispred) {
        s.mispredicts += 1;
        pred.mispredicts += 1;
      }
      if (implUpdate) {
        implUpdate(pc >>> 0, !!taken, useCtx, useTaken);
      }
      return mispred;
    };
    pred.state = implState ? function () { return implState(); } : null;
    pred.siteList = function () {
      return Object.keys(pred.sites).map(function (k) { return pred.sites[k]; });
    };
    return pred;
  }

  /* Run the same program through the real five stage pipeline once per
     predictor and score each on resolved branches, flushes and cycles. */
  var TOURNAMENT_IDS = ['not-taken', 'bimodal', 'gshare'];
  function branchTournament(program, options) {
    var o = options || {};
    var forwarding = o.forwarding !== false;
    var maxCycles = Number(o.maxCycles) > 0 ? Math.floor(o.maxCycles) : 20000;
    var results = TOURNAMENT_IDS.map(function (id) {
      var pred = makePredictor(id, o[id] || {});
      var pipe = RV.createPipeline(program, {
        forwarding: forwarding, branchPredictor: pred, maxCycles: maxCycles
      }).run();
      var s = pipe.snapshot();
      var r = {
        id: id, name: pred.name, predictor: pred, pipe: pipe,
        branches: s.branches, mispredicts: s.mispredicts,
        correct: s.branches - s.mispredicts,
        accuracy: s.branches ? (s.branches - s.mispredicts) / s.branches : 1,
        redirects: s.redirects, flushes: s.flushes, stalls: s.stalls,
        cycles: s.cycle, retired: s.retired, cpi: s.cpi, done: s.done,
        sites: pred.siteList()
      };
      return r;
    });
    var base = results[0];
    results.forEach(function (r) {
      r.cyclesSaved = base.cycles - r.cycles;
      r.flushesSaved = base.flushes - r.flushes;
      r.speedup = (base.cpi > 0 && r.cpi > 0) ? base.cpi / r.cpi : 1;
    });
    var best = results.reduce(function (a, b) { return b.cycles < a.cycles ? b : a; });
    return { results: results, baseline: base, best: best };
  }

  /* ------------------------------------------------------------------ *
   * L1 data cache. Write allocate, write back, LRU replacement inside a
   * set. Every load or store touches each cache line it spans; misses
   * are classified by the textbook 3C model with a shadow fully
   * associative LRU cache holding the same number of lines.
   * ------------------------------------------------------------------ */
  function createDataCache(options) {
    var o = options || {};
    var sizeBytes = o.sizeBytes === undefined ? 256 : o.sizeBytes;
    var lineBytes = o.lineBytes === undefined ? 16 : o.lineBytes;
    var ways = o.ways === undefined ? 1 : o.ways;
    var hitCycles = o.hitCycles === undefined ? 1 : o.hitCycles;
    var missCycles = o.missCycles === undefined ? 12 : o.missCycles;
    if (!isPow2(sizeBytes) || sizeBytes < 32) {
      throw new Error('cache size must be a power of two >= 32 bytes');
    }
    if (!isPow2(lineBytes) || lineBytes < 4 || lineBytes > sizeBytes) {
      throw new Error('line size must be a power of two in [4, size]');
    }
    if (ways !== 1 && ways !== 2 && ways !== 4) {
      throw new Error('associativity must be 1, 2 or 4');
    }
    var setCount = sizeBytes / (lineBytes * ways);
    if (!isPow2(setCount)) {
      throw new Error('cache geometry must yield a power of two set count');
    }

    var sets = [], i, w;
    for (i = 0; i < setCount; i++) {
      var arr = [];
      for (w = 0; w < ways; w++) {
        arr.push({ valid: false, tag: 0, lru: 0, dirty: false });
      }
      sets.push(arr);
    }
    var seq = 0, log = [], seen = new Set();
    var stats = {
      accesses: 0, loads: 0, stores: 0, hits: 0, misses: 0,
      compulsory: 0, conflict: 0, capacity: 0,
      evictions: 0, dirtyEvictions: 0
    };

    /* Shadow fully associative LRU with the same total line count.
       A non-cold miss that would hit here is a conflict miss; one that
       would miss here too is a capacity miss. */
    var faLines = sizeBytes / lineBytes, fa = new Map(), faSeq = 0;
    function faProbe(block) {
      faSeq += 1;
      if (fa.has(block)) { fa.set(block, faSeq); return true; }
      if (fa.size >= faLines) {
        var minKey = -1, minSeq = Infinity;
        fa.forEach(function (v, k) { if (v < minSeq) { minSeq = v; minKey = k; } });
        fa.delete(minKey);
      }
      fa.set(block, faSeq);
      return false;
    }

    function lineAccess(block, kind, addr) {
      var setIdx = block % setCount;
      var tag = Math.floor(block / setCount);
      var set = sets[setIdx];
      var cold = !seen.has(block);
      seen.add(block);
      var faHit = faProbe(block);
      stats.accesses += 1;
      stats[kind === 'store' ? 'stores' : 'loads'] += 1;
      var way = -1, rec;
      for (var j = 0; j < ways; j++) {
        if (set[j].valid && set[j].tag === tag) { way = j; break; }
      }
      seq += 1;
      if (way >= 0) {
        stats.hits += 1;
        set[way].lru = seq;
        if (kind === 'store') set[way].dirty = true;
        rec = { seq: seq, addr: addr, block: block, set: setIdx, way: way,
          hit: true, missType: null, evicted: null, kind: kind };
      } else {
        stats.misses += 1;
        var mt = cold ? 'compulsory' : (faHit ? 'conflict' : 'capacity');
        stats[mt] += 1;
        var victim = -1, oldest = Infinity;
        for (var v = 0; v < ways; v++) {
          if (!set[v].valid) { victim = v; break; }
          if (set[v].lru < oldest) { oldest = set[v].lru; victim = v; }
        }
        var evicted = set[victim].valid ? set[victim].tag : null;
        if (evicted !== null) {
          stats.evictions += 1;
          if (set[victim].dirty) stats.dirtyEvictions += 1;
        }
        set[victim].valid = true;
        set[victim].tag = tag;
        set[victim].lru = seq;
        set[victim].dirty = (kind === 'store');
        rec = { seq: seq, addr: addr, block: block, set: setIdx, way: victim,
          hit: false, missType: mt, evicted: evicted, kind: kind };
      }
      log.push(rec);
      if (log.length > 1024) log.splice(0, log.length - 1024);
      return rec;
    }

    function access(addr, kind, width) {
      var a = addr >>> 0;
      var wdt = (width === 1 || width === 2) ? width : 4;
      var first = Math.floor(a / lineBytes);
      var last = Math.floor((a + wdt - 1) / lineBytes);
      var out = { addr: a, kind: kind, width: wdt, hit: true,
        hits: 0, misses: 0, missTypes: [], missType: null, lines: [] };
      for (var b = first; b <= last; b++) {
        var r = lineAccess(b, kind, a);
        out.lines.push(r);
        if (r.hit) out.hits += 1;
        else { out.misses += 1; out.missTypes.push(r.missType); }
      }
      out.hit = out.misses === 0;
      out.missType = out.missTypes[0] || null;
      return out;
    }

    function statsNow() {
      var s = {}, k;
      for (k in stats) s[k] = stats[k];
      s.hitRate = s.accesses ? s.hits / s.accesses : 0;
      s.missRate = s.accesses ? s.misses / s.accesses : 0;
      s.amat = hitCycles + s.missRate * missCycles;
      s.extraCycles = s.misses * missCycles;
      s.hitCycles = hitCycles;
      s.missCycles = missCycles;
      return s;
    }

    function snapshot() {
      return sets.map(function (set, index) {
        return {
          index: index,
          ways: set.map(function (way) {
            return {
              valid: way.valid, tag: way.tag, dirty: way.dirty, lru: way.lru,
              base: way.valid ? (way.tag * setCount + index) * lineBytes : null
            };
          })
        };
      });
    }

    return {
      access: access, stats: statsNow, snapshot: snapshot, log: log,
      config: {
        sizeBytes: sizeBytes, lineBytes: lineBytes, ways: ways,
        hitCycles: hitCycles, missCycles: missCycles,
        sets: setCount, lines: setCount * ways,
        label: ways === 1 ? 'direct mapped' : ways + ' way set associative'
      }
    };
  }

  /* Collect the load and store address stream of a program by running
     the functional model, bounded so loops without ebreak stay cheap. */
  function memTrace(program, limit) {
    var cpu = RV.createCPU(program).run(limit || 4096);
    var t = [];
    cpu.events.forEach(function (e) {
      if (e.memAccess) {
        t.push({ addr: e.memAccess.addr, kind: e.memAccess.kind, width: e.memAccess.width });
      }
    });
    return t;
  }

  function simulateCache(config, trace) {
    var cache = createDataCache(config);
    for (var i = 0; i < trace.length; i++) {
      cache.access(trace[i].addr, trace[i].kind, trace[i].width);
    }
    return cache;
  }

  function compareCaches(configs, trace) {
    return configs.map(function (config) {
      var cache = simulateCache(config, trace);
      return { config: cache.config, stats: cache.stats(), cache: cache };
    });
  }

  /* ------------------------------------------------------------------ *
   * Deterministic exports: Verilog style hex image, cycle trace JSON
   * with checksums, and a checksum manifest for the whole bundle.
   * ------------------------------------------------------------------ */
  function programToHex(program) {
    var lines = [], lastWordAddr = -1;
    function emit(addr, word) {
      var wa = (addr >>> 0) >>> 2;
      if (wa !== lastWordAddr + 1) {
        lines.push('@' + wa.toString(16).padStart(8, '0'));
      }
      lines.push((word >>> 0).toString(16).padStart(8, '0'));
      lastWordAddr = wa;
    }
    program.text.forEach(function (t) { emit(t.addr, t.word); });
    var data = program.data;
    for (var i = 0; i < data.length; i += 4) {
      var w = 0;
      for (var k = 0; k < 4 && i + k < data.length; k++) {
        w = (w | (data[i + k] << (8 * k))) >>> 0;
      }
      emit(program.dataBase + i, w);
    }
    return lines.join('\n') + '\n';
  }

  function pipelineTraceJSON(pipe) {
    function cell(s) { return s ? { pc: hex32(s.pc), asm: s.asm } : null; }
    var rows = pipe.timeline.map(function (r) {
      return {
        cycle: r.cycle, IF: cell(r.IF), ID: cell(r.ID), EX: cell(r.EX),
        MEM: cell(r.MEM), WB: cell(r.WB),
        stalls: r.stalls || 0, flushes: r.flushes || 0, note: r.note || ''
      };
    });
    var s = pipe.snapshot();
    var hexText = programToHex(pipe.program);
    var doc = {
      format: 'rv32-datapath-studio-trace',
      version: '1.0.0',
      config: {
        forwarding: s.forwarding,
        branchPrediction: s.branchPrediction,
        predictor: s.predictor || null
      },
      summary: {
        cycles: s.cycle, retired: s.retired,
        cpi: Number(s.cpi.toFixed(6)),
        stalls: s.stalls, flushes: s.flushes, redirects: s.redirects,
        branches: s.branches, mispredicts: s.mispredicts
      },
      checksums: {
        programHexSha256: sha256Hex(hexText),
        traceCyclesSha256: sha256Hex(JSON.stringify(rows))
      },
      cycles: rows
    };
    return JSON.stringify(doc, null, 2) + '\n';
  }

  function auditBundle(pipe) {
    var files = [
      { name: 'rv32-trace.json', mime: 'application/json', text: pipelineTraceJSON(pipe) },
      { name: 'rv32-timeline.csv', mime: 'text/csv', text: RV.pipelineToCSV(pipe) },
      { name: 'rv32-program.hex', mime: 'text/plain', text: programToHex(pipe.program) }
    ];
    var manifest = files.map(function (f) {
      return sha256Hex(f.text) + '  ' + f.name;
    }).join('\n') + '\n';
    files.push({ name: 'rv32-sha256.txt', mime: 'text/plain', text: manifest });
    return files;
  }

  /* ------------------------------------------------------------------ *
   * URL hash bookmarks: program source, prediction mode, forwarding and
   * cache geometry packed into the fragment so a configuration can be
   * shared as a plain link.
   * ------------------------------------------------------------------ */
  var PRED_IDS = ['not-taken', 'taken', 'bimodal', 'gshare'];
  function encodeBookmark(state) {
    var st = state || {}, parts = [];
    parts.push('s=' + b64urlEncodeString(st.source || ''));
    if (st.prediction && PRED_IDS.indexOf(st.prediction) >= 0) {
      parts.push('p=' + st.prediction);
    }
    if (st.forwarding === false) parts.push('f=0');
    else if (st.forwarding === true) parts.push('f=1');
    if (st.cache) {
      parts.push('cw=' + (st.cache.ways | 0));
      parts.push('cs=' + (st.cache.sizeBytes | 0));
      parts.push('cl=' + (st.cache.lineBytes | 0));
    }
    if (st.preset) parts.push('pr=' + encodeURIComponent(st.preset));
    return parts.join('&');
  }

  function decodeBookmark(hash) {
    try {
      var h = String(hash == null ? '' : hash);
      if (h[0] === '#') h = h.slice(1);
      if (!h || h.length > 262144) return null;
      var kv = {};
      h.split('&').forEach(function (pair) {
        var eq = pair.indexOf('=');
        if (eq > 0) kv[pair.slice(0, eq)] = pair.slice(eq + 1);
      });
      if (typeof kv.s !== 'string' || !kv.s.length) return null;
      var source = b64urlDecodeString(kv.s);
      if (source === null) return null;
      var out = { source: source, preset: null, prediction: null,
        forwarding: null, cache: null };
      if (kv.p && PRED_IDS.indexOf(kv.p) >= 0) out.prediction = kv.p;
      if (kv.f === '0') out.forwarding = false;
      else if (kv.f === '1') out.forwarding = true;
      if (kv.pr) {
        try { out.preset = decodeURIComponent(kv.pr); } catch (e) { out.preset = null; }
      }
      var cw = parseInt(kv.cw, 10), cs = parseInt(kv.cs, 10), cl = parseInt(kv.cl, 10);
      if (Number.isFinite(cw) && Number.isFinite(cs) && Number.isFinite(cl)) {
        try { out.cache = createDataCache({ ways: cw, sizeBytes: cs, lineBytes: cl }).config; }
        catch (e2) { out.cache = null; }
      }
      return out;
    } catch (e) {
      return null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Self test battery: the same checks the browser Run Self Tests button
   * executes. Every entry returns a name, an ok flag and a detail line.
   * ------------------------------------------------------------------ */
  function selfTests() {
    var results = [];
    function eq(a, b, what) {
      if (a !== b) throw new Error((what || 'value') + ': ' + a + ' !== ' + b);
    }
    function check(name, fn) {
      try {
        var detail = fn() || '';
        results.push({ name: name, ok: true, detail: String(detail) });
      } catch (e) {
        results.push({ name: name, ok: false, detail: String(e && e.message || e) });
      }
    }
    function assertEq(presetId, opts, label) {
      var prog = RV.assemble(presetId);
      var cpu = RV.createCPU(prog).run();
      var pipe = RV.createPipeline(prog, opts).run();
      eq(pipe.retired, cpu.retired, label + ' retired');
      for (var r = 0; r < 32; r++) eq(pipe.regs[r] | 0, cpu.regs[r] | 0, label + ' x' + r);
      eq(JSON.stringify(pipe.snapshot().data), JSON.stringify(cpu.snapshot().data),
        label + ' data');
      return pipe;
    }

    var configs = [
      { n: 'fwd/nt', o: { forwarding: true, branchPrediction: 'not-taken' } },
      { n: 'nofwd/nt', o: { forwarding: false, branchPrediction: 'not-taken' } },
      { n: 'fwd/t', o: { forwarding: true, branchPrediction: 'taken' } },
      { n: 'nofwd/t', o: { forwarding: false, branchPrediction: 'taken' } }
    ];
    RV.PRESETS.forEach(function (preset) {
      configs.forEach(function (cfg) {
        check('equivalence ' + preset.id + ' ' + cfg.n, function () {
          assertEq(preset.source, cfg.o, cfg.n);
        });
      });
    });
    ['bimodal', 'gshare'].forEach(function (pid) {
      RV.PRESETS.forEach(function (preset) {
        check('dynamic ' + pid + ' ' + preset.id, function () {
          assertEq(preset.source,
            { forwarding: true, branchPredictor: makePredictor(pid) }, pid);
        });
      });
    });

    check('sha256 of empty input matches the published digest', function () {
      eq(sha256Hex(''),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    });
    check('sha256 of abc matches the published digest', function () {
      eq(sha256Hex('abc'),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });
    check('bookmark round trip preserves source and configuration', function () {
      var st = {
        source: 'li a0, 7\nlabel: bnez a0, label\nebreak',
        prediction: 'gshare', forwarding: false, preset: 'loop',
        cache: { ways: 2, sizeBytes: 256, lineBytes: 16 }
      };
      var back = decodeBookmark('#' + encodeBookmark(st));
      eq(back.source, st.source, 'source');
      eq(back.prediction, 'gshare', 'prediction');
      eq(back.forwarding, false, 'forwarding');
      eq(back.cache.ways, 2, 'cache ways');
      eq(back.preset, 'loop', 'preset');
    });
    check('hex image emits one word per text word plus data words', function () {
      var prog = RV.assemble('li a0, 1\nebreak');
      var lines = programToHex(prog).trim().split('\n');
      var words = lines.filter(function (l) { return l[0] !== '@'; });
      eq(words.length, prog.text.length, 'word lines');
      eq(words[0], prog.text[0].word.toString(16).padStart(8, '0'), 'first word');
    });
    check('pipeline trace JSON is byte identical across two runs', function () {
      var prog = RV.assemble(RV.PRESETS[2].source);
      var a = pipelineTraceJSON(RV.createPipeline(prog).run());
      var b = pipelineTraceJSON(RV.createPipeline(prog).run());
      eq(a, b, 'trace');
    });
    check('timeline CSV is byte identical across two runs', function () {
      var prog = RV.assemble(RV.PRESETS[2].source);
      var a = RV.pipelineToCSV(RV.createPipeline(prog).run());
      var b = RV.pipelineToCSV(RV.createPipeline(prog).run());
      eq(a, b, 'csv');
    });
    check('dynamic not-taken predictor matches the static mode exactly', function () {
      RV.PRESETS.forEach(function (preset) {
        var prog = RV.assemble(preset.source);
        var s = RV.createPipeline(prog, { branchPrediction: 'not-taken' }).run();
        var d = RV.createPipeline(prog,
          { branchPredictor: makePredictor('not-taken') }).run();
        eq(d.cycle, s.cycle, preset.id + ' cycles');
        eq(d.flushes, s.flushes, preset.id + ' flushes');
        eq(d.retired, s.retired, preset.id + ' retired');
      });
    });
    check('bimodal beats static not-taken on the Fibonacci loop', function () {
      var prog = RV.assemble(RV.PRESETS[5].source);
      var nt = RV.createPipeline(prog,
        { branchPredictor: makePredictor('not-taken') }).run();
      var bm = RV.createPipeline(prog,
        { branchPredictor: makePredictor('bimodal') }).run();
      eq(nt.mispredicts, 9, 'not-taken mispredicts');
      eq(bm.mispredicts, 1, 'bimodal mispredicts');
      if (bm.cycle >= nt.cycle) throw new Error('bimodal did not save cycles');
    });
    check('gshare learns an alternating branch bimodal cannot', function () {
      var prog = RV.assemble(RV.PRESETS[7].source);
      var bm = RV.createPipeline(prog,
        { branchPredictor: makePredictor('bimodal') }).run();
      var gs = RV.createPipeline(prog,
        { branchPredictor: makePredictor('gshare') }).run();
      if (gs.mispredicts >= bm.mispredicts) {
        throw new Error('gshare ' + gs.mispredicts + ' not below bimodal ' + bm.mispredicts);
      }
      return 'gshare ' + gs.mispredicts + ' vs bimodal ' + bm.mispredicts + ' mispredicts';
    });
    check('cache records a compulsory miss then hits the same line', function () {
      var c = createDataCache({ ways: 1, sizeBytes: 64, lineBytes: 16 });
      var first = c.access(0x1000, 'load', 4);
      var second = c.access(0x1002, 'load', 2);
      eq(first.hit, false, 'first hit');
      eq(first.missType, 'compulsory', 'first miss type');
      eq(second.hit, true, 'second hit');
      eq(c.stats().hits, 1, 'hit count');
    });
    check('two way associativity removes ping pong conflict misses', function () {
      var trace = [];
      for (var i = 0; i < 8; i++) {
        trace.push({ addr: 0x1000, kind: 'load', width: 4 });
        trace.push({ addr: 0x1080, kind: 'load', width: 4 });
      }
      var d1 = simulateCache({ ways: 1, sizeBytes: 64, lineBytes: 16 }, trace);
      var d2 = simulateCache({ ways: 2, sizeBytes: 64, lineBytes: 16 }, trace);
      eq(d1.stats().conflict, 14, 'direct conflict misses');
      eq(d2.stats().conflict, 0, 'two way conflict misses');
      eq(d2.stats().hits, 14, 'two way hits');
    });
    check('AMAT combines hit time and miss penalty', function () {
      var c = createDataCache({ ways: 1, sizeBytes: 64, lineBytes: 16,
        hitCycles: 1, missCycles: 12 });
      c.access(0x1000, 'load', 4);
      c.access(0x1000, 'load', 4);
      var s = c.stats();
      eq(s.accesses, 2, 'accesses');
      eq(s.hits, 1, 'hits');
      eq(s.amat, 7, 'amat');
      eq(s.extraCycles, 12, 'extra cycles');
    });

    var pass = results.filter(function (r) { return r.ok; }).length;
    return { total: results.length, pass: pass,
      fail: results.length - pass, results: results };
  }

  return {
    VERSION: '1.0.0',
    PREDICTOR_IDS: PRED_IDS.slice(),
    TOURNAMENT_IDS: TOURNAMENT_IDS.slice(),
    makePredictor: makePredictor,
    branchTournament: branchTournament,
    createDataCache: createDataCache,
    memTrace: memTrace,
    simulateCache: simulateCache,
    compareCaches: compareCaches,
    sha256Hex: sha256Hex,
    utf8Encode: utf8Encode,
    utf8Decode: utf8Decode,
    b64urlEncodeString: b64urlEncodeString,
    b64urlDecodeString: b64urlDecodeString,
    programToHex: programToHex,
    pipelineTraceJSON: pipelineTraceJSON,
    auditBundle: auditBundle,
    encodeBookmark: encodeBookmark,
    decodeBookmark: decodeBookmark,
    selfTests: selfTests
  };
});
