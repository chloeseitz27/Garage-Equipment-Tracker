import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';

import { config } from '../config.js';
import { authRoutes } from './auth.js';

let server: Server;
let base: string;

beforeEach(async () => {
  const app = express();
  // As in production behind Container Apps ingress.
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes());
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

const login = (passphrase: string, ip: string): Promise<Response> => fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
  body: JSON.stringify({ passphrase }),
});

test('passphrase guesses are limited per visitor, so a public app cannot be brute-forced', async () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    assert.equal((await login(`guess-${attempt}`, '203.0.113.7')).status, 401);
  }
  const blocked = await login(config.staffPassphrase, '203.0.113.7');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('set-cookie'), null, 'Even the right passphrase is refused once limited');

  // Another visitor behind the same proxy is unaffected.
  const other = await login(config.staffPassphrase, '198.51.100.20');
  assert.equal(other.status, 200);
  assert.match(other.headers.get('set-cookie') ?? '', /garage_staff=.*HttpOnly.*SameSite=Lax/);
});
