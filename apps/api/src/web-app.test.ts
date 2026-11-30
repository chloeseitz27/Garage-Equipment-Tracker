import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import express from 'express';

import { webAppRoutes } from './web-app.js';

let directory: string;
let server: Server;
let base: string;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'garage-web-app-test-'));
  await mkdir(join(directory, 'assets'));
  await writeFile(join(directory, 'index.html'), '<!doctype html><div id="root"></div>');
  await writeFile(join(directory, 'assets', 'index-abc123.js'), 'console.log("app")');

  const app = express();
  app.get('/api/health', (_req, res) => { res.json({ ok: true }); });
  app.use(webAppRoutes(directory)!);
  app.use((_req, res) => { res.status(404).json({ error: 'Not found' }); });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(directory, { recursive: true, force: true });
});

const get = (path: string, accept = 'text/html'): Promise<Response> => fetch(`${base}${path}`, { headers: { accept } });

test('deep links get the app shell, revalidated on every load so deploys take effect', async () => {
  for (const path of ['/', '/manage/repairs', '/maps?room=loc-common-makerspace']) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /id="root"/);
    assert.equal(response.headers.get('cache-control'), 'no-cache');
  }
});

test('hashed assets are cached for a year', async () => {
  const response = await get('/assets/index-abc123.js', '*/*');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
});

test('API routes and non-page requests are never answered with the app shell', async () => {
  assert.deepEqual(await (await get('/api/health')).json(), { ok: true });
  const unknownApi = await get('/api/nope');
  assert.equal(unknownApi.status, 404);
  assert.deepEqual(await unknownApi.json(), { error: 'Not found' });
  assert.equal((await get('/assets/missing.js', 'application/javascript')).status, 404);
});

test('without a web build there is nothing to serve', () => {
  assert.equal(webAppRoutes(join(directory, 'missing')), null);
});
