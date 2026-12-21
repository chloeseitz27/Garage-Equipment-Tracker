import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { AppSettings, AssistantProvider } from '@garage/shared';

import type { CatalogRepository } from '../repository/catalog-repository.js';
import { assistantRoutes } from './assistant.js';
import { authRoutes } from './auth.js';
import { settingsRoutes } from './settings.js';

let settings: AppSettings;
let recommendCalls: number;

const repository = {
  getSettings: async () => ({ ...settings }),
  saveSettings: async (next: AppSettings) => { settings = next; },
  getItems: async () => [],
  getLocations: async () => [],
  getCategories: async () => [],
} as unknown as CatalogRepository;

const provider: AssistantProvider = {
  name: 'test',
  recommend: async () => {
    recommendCalls++;
    return { understoodAs: 'x', garageItems: [], notInGarage: [] };
  },
};

let server: Server;
let baseUrl: string;
let cookie: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes());
  app.use('/api', settingsRoutes(repository));
  app.use('/api/assistant', assistantRoutes(repository, provider));
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (typeof address === 'string' || address === null) throw new Error('No port');
  baseUrl = `http://127.0.0.1:${address.port}`;
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase: 'garage' }),
  });
  cookie = response.headers.getSetCookie().join('; ');
});

beforeEach(() => {
  settings = { aiEnabled: true };
  recommendCalls = 0;
});

after(() => server.close());

const call = (method: string, path: string, body?: unknown, auth = true): Promise<Response> =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

test('anyone can read settings, but only staff can change them', async () => {
  assert.deepEqual(await (await call('GET', '/api/settings', undefined, false)).json(), { aiEnabled: true });
  assert.equal((await call('PUT', '/api/settings', { aiEnabled: false }, false)).status, 401);
  assert.equal(settings.aiEnabled, true);
  assert.equal((await call('PUT', '/api/settings', { aiEnabled: 'no' })).status, 400);

  const saved = await call('PUT', '/api/settings', { aiEnabled: false });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { aiEnabled: false });
  assert.deepEqual(await (await call('GET', '/api/settings', undefined, false)).json(), { aiEnabled: false });
});

test('the assistant refuses requests while AI features are off', async () => {
  settings = { aiEnabled: false };
  const refused = await call('POST', '/api/assistant/recommend', { projectDescription: 'a birdhouse' }, false);
  assert.equal(refused.status, 403);
  assert.equal(recommendCalls, 0);

  settings = { aiEnabled: true };
  const allowed = await call('POST', '/api/assistant/recommend', { projectDescription: 'a birdhouse' }, false);
  assert.equal(allowed.status, 200);
});
