import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Item, Location, Repair } from '@garage/shared';

import { config } from '../config.js';
import { composeRepairNotification, type RepairNotification } from '../notifications.js';
import { JsonCatalogRepository } from '../repository/json-repository.js';
import { authRoutes } from './auth.js';
import { repairRoutes } from './repairs.js';

const equipment = (id: string, extra: Partial<Item> = {}): Item => ({
  id, name: 'Band Saw', kind: 'equipment', categoryIds: ['cat-wood'], locationId: 'loc-bench',
  tags: [], goodFor: [], status: 'available', quantity: 1, trainingRequired: 'supervised', ...extra,
} as Item);

const locations: Location[] = [
  { id: 'loc-room', name: 'Common Makerspace', parentId: null, kind: 'room' },
  { id: 'loc-bench', name: 'Workbench B', parentId: 'loc-room', kind: 'workbench', letter: 'B' },
];

let server: Server;
let base: string;
let directory: string;
let repository: JsonCatalogRepository;
let sent: RepairNotification[];
let failNotifications: boolean;
let cookie: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'garage-repairs-test-'));
  // No repairs.json, matching a runtime directory created before repair reports existed.
  await Promise.all([
    writeFile(join(directory, 'items.json'), JSON.stringify([
      equipment('itm-saw'),
      equipment('itm-old-saw', { name: 'Old Saw', retiredAt: '2026-01-01T00:00:00.000Z' }),
      { id: 'itm-glue', name: 'Wood Glue', kind: 'consumable', categoryIds: ['cat-wood'], locationId: 'loc-bench', tags: [], goodFor: [], stockLevel: 'in-stock' },
    ])),
    writeFile(join(directory, 'locations.json'), JSON.stringify(locations)),
    writeFile(join(directory, 'categories.json'), JSON.stringify([{ id: 'cat-wood', name: 'Woodworking' }])),
    // A leftover flags.json from the retired flag queue is ignored, even if it's inconsistent.
    writeFile(join(directory, 'flags.json'), JSON.stringify([{ id: 'flg-1', itemId: 'itm-gone', type: 'not-here' }])),
  ]);
  repository = new JsonCatalogRepository(directory);
  await repository.load();
  sent = [];
  failNotifications = false;

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRoutes());
  app.use('/api', repairRoutes(repository, {
    name: 'test',
    send: async (notification) => {
      if (failNotifications) throw new Error('Mail service offline');
      sent.push(notification);
    },
  }, { appUrl: 'https://garage.example.com/' }));
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase: config.staffPassphrase }),
  });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(directory, { recursive: true, force: true });
});

const report = (body: unknown): Promise<Response> => fetch(`${base}/api/repairs`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const staff = (path: string, init: RequestInit = {}): Promise<Response> => fetch(`${base}${path}`, {
  ...init, headers: { 'content-type': 'application/json', cookie, ...init.headers },
});

test('anyone can report a problem; it is saved as open and volunteers are notified', async () => {
  const response = await report({ itemId: 'itm-saw', problem: 'broken', description: '  Blade guard is cracked  ', hazard: true });
  assert.equal(response.status, 201);
  const body = await response.json() as { id: string };
  assert.deepEqual(Object.keys(body), ['id']);

  const [repair] = await repository.getRepairs();
  assert.equal(repair?.id, body.id);
  assert.equal(repair?.status, 'open');
  assert.equal(repair?.problem, 'broken');
  assert.equal(repair?.description, 'Blade guard is cracked');
  assert.equal(repair?.hazard, true);
  // Reports never change the item; staff decide whether to mark it out for repair.
  assert.equal((await repository.getItem('itm-saw') as Item & { status: string }).status, 'available');
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'repairs.json'), 'utf8')), [repair]);

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.subject, '[SAFETY HAZARD] Repair needed: Band Saw');
  assert.equal(sent[0]?.location, 'Common Makerspace → Workbench B');
  assert.equal(sent[0]?.queueUrl, 'https://garage.example.com/manage/repairs');
  assert.match(sent[0]?.text ?? '', /Location: Common Makerspace → Workbench B/);
  assert.match(sent[0]?.text ?? '', /Blade guard is cracked/);
  assert.match(sent[0]?.text ?? '', /https:\/\/garage\.example\.com\/manage\/repairs/);
});

test('invalid reports are rejected without saving or notifying', async () => {
  for (const [body, status, error] of [
    [{ itemId: 'itm-saw', problem: 'broken', description: '   ' }, 400, /Describe the problem/],
    [{ itemId: 'itm-saw', problem: 'broken', description: 'x'.repeat(1001) }, 400, /under 1000 characters/],
    [{ itemId: 'itm-missing', problem: 'broken', description: 'Broken' }, 404, /Item not found/],
    [{ itemId: 'itm-old-saw', problem: 'broken', description: 'Broken' }, 404, /Item not found/],
    [{ itemId: 'itm-saw', description: 'No problem type' }, 400, /Required|Invalid/],
    [{ itemId: 'itm-glue', problem: 'broken', description: 'Leaking' }, 400, /missing or running low/],
    [{ itemId: 'itm-saw', problem: 'low' }, 400, /broken or missing/],
    [{ itemId: 'itm-saw', problem: 'missing', hazard: true }, 400, /Only broken items/],
  ] as const) {
    const response = await report(body);
    assert.equal(response.status, status);
    assert.match((await response.json() as { error: string }).error, error);
  }
  assert.deepEqual(await repository.getRepairs(), []);
  assert.equal(sent.length, 0);
});

test('a notification failure still saves the report and succeeds for the reporter', async (t) => {
  t.mock.method(console, 'error', () => {});
  failNotifications = true;
  const response = await report({ itemId: 'itm-saw', problem: 'broken', description: 'Motor will not start' });
  assert.equal(response.status, 201);
  assert.equal((await repository.getRepairs()).length, 1);
});

test('reports are rate limited because each one notifies volunteers', async () => {
  for (let index = 0; index < 10; index++) {
    assert.equal((await report({ itemId: 'itm-saw', problem: 'missing', description: `Report ${index}` })).status, 201);
  }
  assert.equal((await report({ itemId: 'itm-saw', problem: 'missing', description: 'One too many' })).status, 429);
  assert.equal((await repository.getRepairs()).length, 10);
});

test('only staff can list repairs, and In progress needs a name that Fixed keeps and Open clears', async () => {
  const first = await (await report({ itemId: 'itm-saw', problem: 'broken', description: 'First' })).json() as { id: string };
  await new Promise((resolve) => setTimeout(resolve, 5));
  await report({ itemId: 'itm-saw', problem: 'broken', description: 'Second' });

  assert.equal((await fetch(`${base}/api/repairs`)).status, 401);
  const anonymousPatch = await fetch(`${base}/api/repairs/${first.id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'fixed' }),
  });
  assert.equal(anonymousPatch.status, 401);

  const list = await (await staff('/api/repairs')).json() as Repair[];
  assert.deepEqual(list.map((repair) => repair.description), ['Second', 'First']);

  const patch = (id: string, body: unknown) => staff(`/api/repairs/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
  const unnamed = await patch(first.id, { status: 'in-progress' });
  assert.equal(unnamed.status, 400);
  assert.match((await unnamed.json() as { error: string }).error, /who's on it/);
  assert.equal((await patch(first.id, { status: 'in-progress', assignee: '   ' })).status, 400);

  const updated = await patch(first.id, { status: 'in-progress', assignee: '  Sam  ' });
  assert.equal(updated.status, 200);
  const repair = await updated.json() as Repair;
  assert.equal(repair.status, 'in-progress');
  assert.equal(repair.assignee, 'Sam');
  assert.ok(repair.updatedAt > repair.createdAt);

  assert.equal((await patch(first.id, { assignee: '' })).status, 400, 'In progress keeps needing a name');
  assert.equal((await (await patch(first.id, { assignee: 'Alex' })).json() as Repair).assignee, 'Alex');
  assert.deepEqual(
    await (await patch(first.id, { status: 'fixed' })).json().then((fixed: Repair) => [fixed.status, fixed.assignee]),
    ['fixed', 'Alex'],
  );
  assert.equal((await patch(first.id, { status: 'done' })).status, 400);
  assert.equal((await patch(first.id, {})).status, 400);
  assert.equal((await patch(first.id, { assignee: 'x'.repeat(81) })).status, 400);
  assert.equal((await staff('/api/repairs/rep-missing', { method: 'PATCH', body: JSON.stringify({ status: 'fixed' }) })).status, 404);

  const reloaded = new JsonCatalogRepository(directory);
  await reloaded.load();
  const saved = (await reloaded.getRepairs()).find((candidate) => candidate.id === first.id);
  assert.deepEqual([saved?.status, saved?.assignee], ['fixed', 'Alex']);

  const reopened = await (await patch(first.id, { status: 'open', assignee: 'Ignored' })).json() as Repair;
  assert.deepEqual([reopened.status, reopened.assignee], ['open', ''], 'Moving back to Open clears the name');
});

test('notification text keeps the subject to one line and omits hazard and link lines when absent', () => {
  const notification = composeRepairNotification({
    repair: {
      id: 'rep-1', itemId: 'itm-saw', problem: 'broken', description: 'Line one\nLine two', hazard: false,
      status: 'open', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
    },
    item: equipment('itm-saw', { name: 'Band\nSaw' }),
    locationPath: locations,
  });
  assert.equal(notification.subject, 'Repair needed: Band Saw');
  assert.equal(notification.queueUrl, undefined);
  assert.doesNotMatch(notification.text, /SAFETY HAZARD|Repair queue/);
  assert.match(notification.text, /Line one\nLine two/);
});

test("equipment can be reported broken or missing, consumables missing or running low, details optional except broken", async () => {
  for (const body of [
    { itemId: 'itm-saw', problem: 'missing' },
    { itemId: 'itm-glue', problem: 'missing', description: 'Not on Workbench B' },
    { itemId: 'itm-glue', problem: 'low' },
  ]) {
    assert.equal((await report(body)).status, 201);
  }
  const repairs = await repository.getRepairs();
  assert.deepEqual(repairs.map((repair) => [repair.itemId, repair.problem, repair.description, repair.hazard]), [
    ['itm-saw', 'missing', '', false],
    ['itm-glue', 'missing', 'Not on Workbench B', false],
    ['itm-glue', 'low', '', false],
  ]);
  assert.deepEqual(sent.map((notification) => notification.subject), [
    "Can't find it: Band Saw",
    "Can't find it: Wood Glue",
    'Running low: Wood Glue',
  ]);
  assert.doesNotMatch(sent[0]?.text ?? '', /Details:/);
});

test('reports saved before problem types existed load as broken', async () => {
  await writeFile(join(directory, 'repairs.json'), JSON.stringify([{
    id: 'rep-old', itemId: 'itm-saw', description: 'Wobbles', hazard: false,
    status: 'open', createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
  }]));
  const reloaded = new JsonCatalogRepository(directory);
  await reloaded.load();
  assert.equal((await reloaded.getRepairs())[0]?.problem, 'broken');
});

test('visitors cannot file maintenance, and staff can add a completion note that reopening clears', async () => {
  assert.equal((await report({ itemId: 'itm-saw', problem: 'maintenance', description: 'Oil it' })).status, 400);
  assert.equal((await repository.getRepairs()).length, 0);

  const { id } = await (await report({ itemId: 'itm-saw', problem: 'missing' })).json() as { id: string };
  const patch = async (body: unknown): Promise<Repair> =>
    (await staff(`/api/repairs/${id}`, { method: 'PATCH', body: JSON.stringify(body) })).json() as Promise<Repair>;

  const fixed = await patch({ status: 'fixed', assignee: 'Sam', note: '  Found it in the closet  ' });
  assert.deepEqual([fixed.status, fixed.note], ['fixed', 'Found it in the closet']);
  assert.ok(fixed.completedAt && fixed.completedAt >= fixed.createdAt);
  const edited = await patch({ note: 'Back on Workbench B' });
  assert.deepEqual([edited.note, edited.completedAt], ['Back on Workbench B', fixed.completedAt]);
  assert.equal((await staff(`/api/repairs/${id}`, { method: 'PATCH', body: JSON.stringify({ note: 'x'.repeat(1001) }) })).status, 400);

  const reopened = await patch({ status: 'open' });
  assert.deepEqual([reopened.note, reopened.assignee, reopened.completedAt], ['', '', undefined]);
});