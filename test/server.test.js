'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const repo = path.join(__dirname, '..');
const assets = ['index.html', 'style.css', 'app.js', 'src/rv32.js', 'src/microarch.js'];
const canary = 'synthetic file that must never be served';
let scratch, root, outside, server, port;

before(async () => {
  scratch = fs.mkdtempSync(path.join(tmpdir(), 'rv32-server-test-'));
  root = path.join(scratch, 'studio');
  outside = path.join(scratch, 'studio-other');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(outside);
  fs.copyFileSync(path.join(repo, 'scripts/serve.mjs'), path.join(root, 'scripts/serve.mjs'));
  for (const asset of assets) fs.copyFileSync(path.join(repo, asset), path.join(root, asset));
  for (const file of ['.env', '.git/config', 'package.json', 'private.js', 'private.html', 'private.json', 'src/private.js']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), file === 'package.json' ? '{}' : canary);
  }
  fs.writeFileSync(path.join(outside, 'canary.js'), canary);
  fs.writeFileSync(path.join(outside, 'rv32.js'), canary);
  const { createStaticServer } = await import(pathToFileURL(path.join(root, 'scripts/serve.mjs')).href);
  ({ server, port } = await createStaticServer(0));
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
});

function request(target, listenPort = port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: listenPort, path: target, agent: false, timeout: 5000 }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('request timed out')));
  });
}

test('npm start uses the hardened server on the documented port', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.start, 'node scripts/serve.mjs 8000');
});

test('the development server binds only IPv4 loopback', () => {
  assert.equal(server.address().address, '127.0.0.1');
});

test('root queries and every browser asset retain their contents and MIME types', async () => {
  const index = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  for (const target of ['/', '/?audit=1', '/index.html?audit=1']) {
    const response = await request(target);
    assert.equal(response.status, 200, target);
    assert.equal(response.body, index, target);
  }
  for (const asset of assets) {
    const response = await request(`/${asset}?v=1`);
    assert.equal(response.status, 200, asset);
    assert.equal(response.body, fs.readFileSync(path.join(repo, asset), 'utf8'), asset);
    const mime = asset.endsWith('.html') ? 'text/html' : asset.endsWith('.css') ? 'text/css' : 'text/javascript';
    assert.equal(response.headers['content-type'], `${mime}; charset=utf-8`);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
});

test('raw, encoded and double-encoded traversal paths are refused', async () => {
  for (const target of [
    '/../studio-other/canary.js', '/../index.html', '/src/../app.js', '/./index.html',
    '/%2e%2e/studio-other/canary.js', '/%2E%2E%2Fstudio-other%2Fcanary.js',
    '/src/%2e%2e/app.js', '/..%5cstudio-other%5ccanary.js', '/..\\studio-other\\canary.js',
    '/%252e%252e%252findex.html', '//index.html',
  ]) {
    const response = await request(target);
    assert.equal(response.status, 403, target);
    assert.equal(response.body, 'forbidden', target);
  }
});

test('dotfiles, repository metadata and non-public files are refused', async () => {
  for (const target of [
    '/.env', '/%2eenv', '/.git/config', '/package.json', '/scripts/serve.mjs',
    '/private.js', '/private.html', '/private.json', '/src/private.js',
    '/test/server.test.js', '/README.md', '/demo/steps.json',
  ]) {
    const response = await request(target);
    assert.equal(response.status, 403, target);
    assert.equal(response.body, 'forbidden', target);
  }
});

test('public filenames cannot symlink to disallowed files inside or outside the root', async () => {
  const file = path.join(root, 'app.js');
  fs.renameSync(file, `${file}.saved`);
  try {
    for (const target of [path.join(root, 'private.js'), path.join(outside, 'canary.js')]) {
      fs.symlinkSync(target, file);
      try {
        const response = await request('/app.js');
        assert.equal(response.status, 403);
        assert.equal(response.body, 'forbidden');
      } finally {
        fs.unlinkSync(file);
      }
    }
  } finally {
    fs.renameSync(`${file}.saved`, file);
  }
});

test('public asset directories cannot symlink inside the root or to a sibling-prefix root', async () => {
  const directory = path.join(root, 'src');
  fs.renameSync(directory, `${directory}.saved`);
  try {
    for (const target of [`${directory}.saved`, outside]) {
      fs.symlinkSync(target, directory, 'dir');
      try {
        const response = await request('/src/rv32.js');
        assert.equal(response.status, 403);
        assert.equal(response.body, 'forbidden');
      } finally {
        fs.unlinkSync(directory);
      }
    }
  } finally {
    fs.renameSync(`${directory}.saved`, directory);
  }
});

test('malformed encoding and null bytes are refused without crashing the server', async () => {
  for (const target of ['/%', '/%GG', '/%C0%AF']) assert.equal((await request(target)).status, 404, target);
  assert.equal((await request('/app.js%00')).status, 403);
  assert.equal((await request('/')).status, 200);
});

test('the CLI serves its own repository rather than its working directory', { timeout: 10000 }, async t => {
  const child = spawn(process.execPath, [path.join(root, 'scripts/serve.mjs'), '0'], {
    cwd: outside, stdio: ['ignore', 'pipe', 'ignore'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });
  const listenPort = await new Promise((resolve, reject) => {
    let output = '';
    child.on('error', reject);
    child.on('exit', code => reject(new Error(`server exited before startup: ${code}`)));
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(output);
      if (match) resolve(Number(match[1]));
    });
  });
  const response = await request('/?audit=1', listenPort);
  assert.equal(response.status, 200);
  assert.equal(response.body, fs.readFileSync(path.join(repo, 'index.html'), 'utf8'));
  assert.equal((await request('/../studio-other/canary.js', listenPort)).status, 403);
  assert.equal((await request('/package.json', listenPort)).status, 403);
});
