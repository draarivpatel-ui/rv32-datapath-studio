// Headless Chromium audit for RV32 Datapath Studio.
//
// Serves the repository locally, loads the page at desktop and mobile
// viewports, exercises the predictor select, the L1 cache workbench,
// stepping, running, every export, the bookmark link and the self test
// battery, and reports console errors, page errors, external network
// requests and horizontal overflow.
//
// Usage:
//   PLAYWRIGHT_REQUIRE_BASE=/path/to/node_modules node scripts/browser-audit.mjs
// PLAYWRIGHT_REQUIRE_BASE points at a node_modules directory that contains
// playwright (it is an audit tool dependency, never a runtime one).

import { createRequire } from 'node:module';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require2 = createRequire(path.resolve(process.env.PLAYWRIGHT_REQUIRE_BASE || repo) + '/');
const { chromium } = require2('playwright');

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.md': 'text/plain', '.hex': 'text/plain'
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.join(repo, p);
    if (!file.startsWith(repo)) { res.writeHead(403); res.end(); return; }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail: detail || '' });
}

async function auditViewport(width, height, label) {
  const consoleErrors = [];
  const pageErrors = [];
  const external = [];
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    browser = await chromium.launch({ channel: 'chrome' });
  }
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));
  page.on('request', req => {
    const u = req.url();
    if (!u.startsWith(base) && !u.startsWith('about:') &&
        !u.startsWith('data:') && !u.startsWith('blob:')) {
      external.push(u);
    }
  });
  const downloads = [];
  page.on('download', d => downloads.push(d.suggestedFilename()));

  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForSelector('#predBody tr');
  check(label + ' boots with zero console errors', consoleErrors.length === 0,
    consoleErrors.join(' | '));
  check(label + ' predictor tournament renders 3 rows',
    (await page.locator('#predBody tr').count()) === 3);

  // Exercise the dynamic predictor select then run the whole program.
  await page.locator('.preset-btn').nth(7).click(); // predictor playground
  await page.selectOption('#predictSel', 'gshare');
  await page.click('#runBtn');
  const snap = await page.evaluate(() => RV32Studio.state.pipe.snapshot());
  check(label + ' gshare drives the live pipeline', snap.predictor === 'gshare');
  check(label + ' gshare resolves branches with 6 mispredicts',
    snap.branches === 24 && snap.mispredicts === 6,
    `branches=${snap.branches} mispredicts=${snap.mispredicts}`);
  check(label + ' tournament badge names gshare the winner',
    /gshare wins/.test(await page.locator('#predBadge').textContent()));

  // Step through the load/store preset with the 2 way cache attached.
  await page.locator('.preset-btn').nth(1).click();
  await page.selectOption('#cacheWaySel', '2');
  await page.click('#stepBtn');
  await page.click('#runBtn');
  const cacheStats = await page.evaluate(() => RV32Studio.state.cache.stats());
  check(label + ' two way cache traces all four memory accesses',
    cacheStats.accesses === 4, `accesses=${cacheStats.accesses}`);
  check(label + ' cache badge shows a live hit rate',
    /hit rate/.test(await page.locator('#cacheBadge').textContent()));
  check(label + ' cache trace rows are visible',
    (await page.locator('#cacheTraceBody tr').count()) >= 4);
  check(label + ' cache line state table is populated',
    (await page.locator('#cacheLinesBody tr').count()) > 0);

  // Exports: four existing buttons plus the audit bundle.
  for (const id of ['exportJsonBtn', 'exportTraceBtn', 'exportTimelineBtn',
                    'exportReportBtn', 'exportBundleBtn']) {
    await page.click('#' + id);
  }
  await page.waitForTimeout(400);
  check(label + ' exports produce 8 downloads',
    downloads.length === 8, downloads.join(','));
  check(label + ' audit bundle names are exact',
    ['rv32-trace.json', 'rv32-timeline.csv', 'rv32-program.hex', 'rv32-sha256.txt']
      .every(n => downloads.includes(n)));

  // Bookmark link.
  await page.click('#bookmarkBtn');
  const link = await page.locator('#bookmarkOut').inputValue();
  check(label + ' bookmark link encodes program state', /#s=/.test(link));
  const restored = await page.evaluate(h =>
    RV32Micro.decodeBookmark(h).source,
    link.slice(link.indexOf('#')));
  check(label + ' bookmark decodes back to the live source',
    restored === await page.locator('#asmSource').inputValue());

  // Hash restore on boot inside the same context.
  await page.goto(base + '/' + link.slice(link.indexOf('#')), { waitUntil: 'load' });
  check(label + ' hash bookmark restores the program on boot',
    (await page.locator('#asmSource').inputValue()) === restored);

  // Self test battery.
  await page.click('#selftestBtn');
  const selftest = await page.locator('#selftestResult').textContent();
  check(label + ' in-page self tests report a full pass',
    /^60\/60 checks passed/.test(selftest), selftest);

  // Layout checks.
  const overflow = await page.evaluate(() =>
    Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth,
             document.body.scrollWidth - document.body.clientWidth));
  check(label + ' zero horizontal overflow', overflow <= 0, `overflow=${overflow}px`);
  check(label + ' no uncaught page errors', pageErrors.length === 0,
    pageErrors.join(' | '));
  check(label + ' no external network requests', external.length === 0,
    external.join(' | '));
  check(label + ' zero console errors after full exercise',
    consoleErrors.length === 0, consoleErrors.join(' | '));

  await browser.close();
}

await auditViewport(1440, 900, 'desktop 1440x900');
await auditViewport(390, 844, 'mobile 390x844');

server.close();
const pass = checks.filter(c => c.ok).length;
console.log('\n=== BROWSER AUDIT ===');
checks.forEach(c => console.log((c.ok ? 'PASS' : 'FAIL') + '  ' + c.name +
  (c.detail ? '  [' + c.detail + ']' : '')));
console.log(`${pass}/${checks.length} checks passed`);
process.exit(pass === checks.length ? 0 : 1);
