import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { Item, MaintenanceTask } from '@garage/shared';

import { checkMaintenance } from './maintenance.js';
import type { RepairNotification } from './notifications.js';
import { JsonCatalogRepository } from './repository/json-repository.js';

const oil: MaintenanceTask = {
  id: 'oil', name: 'Oil the ways', every: 2, unit: 'weeks', instructions: 'Way oil is in drawer 3', dueDate: '2026-12-01',
};
const lathe = (extra: Partial<Item> = {}): Item => ({
  id: 'itm-lathe', name: 'Lathe', kind: 'equipment', categoryIds: ['cat-metal'], locationId: 'loc-bench',
  tags: [], goodFor: [], status: 'available', quantity: 1, trainingRequired: 'certified', maintenance: [oil], ...extra,
} as Item);

let directory: string;
let repository: JsonCatalogRepository;
let sent: RepairNotification[];
let failSends: boolean;
const notifier = {
  name: 'test',
  send: async (notification: RepairNotification) => {
    if (failSends) throw new Error('Teams is down');
    sent.push(notification);
  },
};
// Noon in Reston on the given day.
const on = (date: string): Date => new Date(`${date}T17:00:00.000Z`);
const check = (date: string) => checkMaintenance({ repository, notifier, appUrl: 'https://garage.example', now: on(date) });

const setup = async (items: unknown[], repairs?: unknown[]): Promise<void> => {
  await Promise.all([
    ...(repairs ? [writeFile(join(directory, 'repairs.json'), JSON.stringify(repairs))] : []),
    writeFile(join(directory, 'items.json'), JSON.stringify(items)),
    writeFile(join(directory, 'locations.json'), JSON.stringify([
      { id: 'loc-room', name: 'Metal Shop', parentId: null, kind: 'room' },
      { id: 'loc-bench', name: 'Bench', parentId: 'loc-room', kind: 'workbench', letter: 'A' },
    ])),
    writeFile(join(directory, 'categories.json'), JSON.stringify([{ id: 'cat-metal', name: 'Metalworking' }])),
  ]);
  repository = new JsonCatalogRepository(directory);
  await repository.load();
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'garage-maintenance-test-'));
  sent = [];
  failSends = false;
  await setup([lathe()]);
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

test('due maintenance joins the queue once and posts to Teams with its instructions', async () => {
  assert.deepEqual(await check('2026-11-30'), { created: [], reminded: [] });
  assert.equal(sent.length, 0);

  const { created } = await check('2026-12-01');
  assert.equal(created.length, 1);
  const [entry] = await repository.getRepairs();
  assert.equal(entry?.problem, 'maintenance');
  assert.equal(entry?.description, 'Oil the ways');
  assert.equal(entry?.maintenanceTaskId, 'oil');
  assert.equal(entry?.dueDate, '2026-12-01');
  assert.equal(entry?.status, 'open');
  assert.equal(entry?.notifiedAt, on('2026-12-01').toISOString());

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.subject, 'Maintenance due: Lathe');
  assert.deepEqual(sent[0]?.maintenance, {
    task: 'Oil the ways', dueDate: '2026-12-01', instructions: 'Way oil is in drawer 3', assignee: '', reminder: false,
  });
  assert.match(sent[0]?.text ?? '', /Location: Metal Shop → Bench \(A\)[\s\S]*Instructions:\nWay oil is in drawer 3/);

  assert.deepEqual(await check('2026-12-01'), { created: [], reminded: [] });
  assert.deepEqual(await check('2026-12-07'), { created: [], reminded: [] });
  assert.equal((await repository.getRepairs()).length, 1);
  assert.equal(sent.length, 1);
});

test('maintenance that is not done is re-posted weekly, including who is on it', async () => {
  await check('2026-12-01');
  const [entry] = await repository.getRepairs();
  await repository.updateRepair(entry!.id, { status: 'in-progress', assignee: 'Sam' });

  const { reminded } = await check('2026-12-08');
  assert.deepEqual(reminded, [entry!.id]);
  assert.equal(sent.at(-1)?.subject, 'Maintenance overdue: Lathe');
  assert.equal(sent.at(-1)?.maintenance?.assignee, 'Sam');
  assert.equal(sent.at(-1)?.maintenance?.reminder, true);

  assert.deepEqual(await check('2026-12-14'), { created: [], reminded: [] });
  assert.deepEqual((await check('2026-12-15')).reminded, [entry!.id]);
  assert.equal(sent.length, 3);
});

test('once done, the next entry comes due one interval after the completion day', async () => {
  // Done three days late, in the evening in Reston (already Dec 5 in UTC).
  await setup([lathe()], [{
    id: 'rep-first', itemId: 'itm-lathe', problem: 'maintenance', description: 'Oil the ways', hazard: false,
    status: 'fixed', assignee: 'Sam', note: 'Topped up the oiler', maintenanceTaskId: 'oil', dueDate: '2026-12-01',
    completedAt: '2026-12-05T01:00:00.000Z', notifiedAt: '2026-12-01T17:00:00.000Z',
    createdAt: '2026-12-01T17:00:00.000Z', updatedAt: '2026-12-05T01:00:00.000Z',
  }]);

  assert.deepEqual(await check('2026-12-17'), { created: [], reminded: [] });
  const { created } = await check('2026-12-18');
  assert.equal(created.length, 1);
  const repairs = await repository.getRepairs();
  assert.equal(repairs.find((repair) => repair.id === created[0])?.dueDate, '2026-12-18');
  assert.equal(repairs.find((repair) => repair.id === 'rep-first')?.note, 'Topped up the oiler');
});

test('retired items, consumables, and removed tasks never produce entries or reminders', async () => {
  await check('2026-12-01');
  await setup([
    lathe({ id: 'itm-old-lathe', retiredAt: '2026-01-01T00:00:00.000Z' }),
    lathe({ maintenance: [] }),
    { id: 'itm-oil', name: 'Way oil', kind: 'consumable', categoryIds: ['cat-metal'], locationId: 'loc-bench', tags: [], goodFor: [], stockLevel: 'in-stock', maintenance: [oil] },
  ]);
  assert.deepEqual(await check('2026-12-20'), { created: [], reminded: [] });
  assert.equal(sent.length, 1);
});

test('a failed Teams post keeps the entry and retries on the next check without duplicating it', async () => {
  failSends = true;
  const { created } = await check('2026-12-01');
  assert.equal(created.length, 1);
  assert.equal((await repository.getRepairs())[0]?.notifiedAt, undefined);

  failSends = false;
  assert.deepEqual(await check('2026-12-01'), { created: [], reminded: [] });
  const repairs = await repository.getRepairs();
  assert.equal(repairs.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.maintenance?.reminder, false);
  assert.ok(repairs[0]?.notifiedAt);
});
