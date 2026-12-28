// Local dev server: serves public/ and the API with an in-memory store.
// Usage: INSTRUCTOR_KEY=test node scripts/dev.mjs  (then open http://localhost:8888)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { handle } from '../src/server/api.js';
import { memoryStore } from '../src/server/stores.js';

const store = memoryStore();
const env = { INSTRUCTOR_KEY: process.env.INSTRUCTOR_KEY ?? 'test' };
const root = new URL('../public/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise((r) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => r(d)); });
    const request = new Request(url, { method: req.method, headers: req.headers, body });
    const response = await handle(request, { store, env });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p.endsWith('/')) p += 'index.html';
  try {
    const file = await readFile(join(root, p));
    res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' });
    res.end(file);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(process.env.PORT ?? 8888, () => console.log(`Congress Sim dev server on http://localhost:${process.env.PORT ?? 8888}`));
