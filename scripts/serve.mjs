// Minimal static file server for local development and the demo capture.
// Node stdlib only. Usage: node scripts/serve.mjs [port]

import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const PUBLIC_FILES = new Set([
  '/index.html', '/style.css', '/app.js', '/src/rv32.js', '/src/microarch.js',
]);
const port = Number(process.argv[2] || process.env.PORT || 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv',
};

export function createStaticServer(listenPort = port) {
  const server = createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(req.url.split('?')[0]);
      if (path === '/') path = '/index.html';
      if (!PUBLIC_FILES.has(path)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const file = join(root, path);
      if (await realpath(file) !== file) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(listenPort, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, root });
    });
  });
}

// Real paths are compared so that a symlinked component, such as macOS
// /var -> /private/var, does not make a direct start look like an import.
const realPath = (file) => { try { return realpathSync(file); } catch { return null; } };
const entry = process.argv[1] && realPath(process.argv[1]);
if (entry && entry === realPath(fileURLToPath(import.meta.url))) {
  const { port: p } = await createStaticServer(port);
  console.log(`RV32 Datapath Studio on http://127.0.0.1:${p}/`);
}
