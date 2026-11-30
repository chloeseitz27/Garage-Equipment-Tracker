import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addInterval, formatInterval, garageDate, maintenanceEntries, maintenanceHistory, nextMaintenanceDue } from './maintenance.js';
import { applyRepairUpdate, equipmentSchema, maintenanceTaskSchema } from './schema.js';
import type { MaintenanceTask, Repair } from './types.js';

const task: MaintenanceTask = { id: 'oil', name: 'Oil the ways', every: 2, unit: 'weeks', instructions: '', dueDate: '2026-12-01' };
const entry = (id: string, extra: Partial<Repair> = {}): Repair => ({
  id, itemId: 'lathe', problem: 'maintenance', description: 'Oil the ways', hazard: false, status: 'fixed', assignee: 'Sam', note: '',
  maintenanceTaskId: 'oil', dueDate: '2026-12-01', createdAt: '2026-12-01T05:00:00.000Z', updatedAt: '2026-12-01T05:00:00.000Z', ...extra,
});

test('dates are Garage calendar days, even late in the evening in Reston', () => {
  assert.equal(garageDate('2026-12-02T03:30:00.000Z'), '2026-12-01');
  assert.equal(garageDate('2026-07-04T12:00:00.000Z'), '2026-07-04');
});

test('intervals add days, weeks, and months, clamping months to shorter month ends', () => {
  assert.equal(addInterval('2026-12-30', 3, 'days'), '2027-01-02');
  assert.equal(addInterval('2026-12-01', 2, 'weeks'), '2026-12-15');
  assert.equal(addInterval('2027-01-31', 1, 'months'), '2027-02-28');
  assert.equal(addInterval('2028-01-31', 1, 'months'), '2028-02-29');
  assert.equal(addInterval('2026-11-15', 14, 'months'), '2028-01-15');
  assert.equal(formatInterval(1, 'months'), 'Every month');
  assert.equal(formatInterval(3, 'weeks'), 'Every 3 weeks');
});

test('next due is the first due date, then one interval after the latest completion, unless postponed', () => {
  assert.equal(nextMaintenanceDue(task, []), '2026-12-01');
  assert.equal(nextMaintenanceDue(task, [entry('open', { status: 'open', completedAt: undefined })]), '2026-12-01');

  // Done on the due date (late evening in Reston, already the next day in UTC): due two weeks after.
  const done = entry('done', { completedAt: '2026-12-02T03:00:00.000Z' });
  assert.equal(nextMaintenanceDue(task, [done]), '2026-12-15');
  // Done late counts from when it was done, and the latest completion wins.
  const late = entry('late', { completedAt: '2026-12-20T15:00:00.000Z', createdAt: '2026-12-15T05:00:00.000Z' });
  assert.deepEqual(maintenanceHistory([done, late]).map((repair) => repair.id), ['late', 'done']);
  assert.equal(nextMaintenanceDue(task, [done, late]), '2027-01-03');
  // A due date set after the last completion postpones it.
  assert.equal(nextMaintenanceDue({ ...task, dueDate: '2027-02-01' }, [done, late]), '2027-02-01');
});

test('entries are matched by item and task, and only fixed entries count as history', () => {
  const repairs = [
    entry('a'),
    entry('other-item', { itemId: 'saw' }),
    entry('other-task', { maintenanceTaskId: 'belt' }),
    entry('report', { problem: 'broken', maintenanceTaskId: undefined }),
  ];
  assert.deepEqual(maintenanceEntries(repairs, 'lathe', 'oil').map((repair) => repair.id), ['a']);
  assert.deepEqual(maintenanceHistory([entry('no-time')]), []);
});

test('tasks are validated, and Done records a completion time that reopening clears', () => {
  assert.equal(maintenanceTaskSchema.safeParse({ ...task, every: 0 }).success, false);
  assert.equal(maintenanceTaskSchema.safeParse({ ...task, dueDate: '2026-02-30' }).success, false);
  assert.equal(maintenanceTaskSchema.safeParse({ ...task, name: '  ' }).success, false);
  assert.equal(maintenanceTaskSchema.parse({ ...task, instructions: undefined }).instructions, '');
  const lathe = { id: 'lathe', name: 'Lathe', kind: 'equipment', categoryIds: ['metal'], locationId: 'shop', status: 'available', quantity: 1, trainingRequired: 'certified', tags: [], goodFor: [] };
  assert.equal(equipmentSchema.safeParse({ ...lathe, maintenance: [task, task] }).success, false, 'Task ids are unique per item');

  const open = { status: 'open' as const, assignee: '', note: '' };
  assert.deepEqual(
    applyRepairUpdate({ ...open, problem: 'maintenance' }, { status: 'fixed' }),
    { error: 'Enter who did the maintenance before marking it Done' },
  );
  assert.equal(applyRepairUpdate({ ...open, problem: 'missing' }, { status: 'fixed' }).hasOwnProperty('error'), false);
  const done = applyRepairUpdate({ ...open, problem: 'maintenance' }, { status: 'fixed', assignee: 'Sam', note: 'Used way oil' }, '2026-12-01T15:00:00.000Z');
  assert.deepEqual(done, { status: 'fixed', assignee: 'Sam', note: 'Used way oil', completedAt: '2026-12-01T15:00:00.000Z' });
  if ('error' in done) return;
  assert.equal((applyRepairUpdate(done, { note: 'Edited' }, '2026-12-09T00:00:00.000Z') as typeof done).completedAt, done.completedAt);
  assert.deepEqual(applyRepairUpdate(done, { status: 'open' }), { status: 'open', assignee: '', note: '', completedAt: undefined });
  assert.equal((applyRepairUpdate(done, { status: 'in-progress' }) as typeof done).completedAt, undefined);
});
