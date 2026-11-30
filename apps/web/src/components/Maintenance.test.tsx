import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { addInterval, garageDate, type Item, type MaintenanceTask, type Repair } from '@garage/shared';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: dom.window },
  document: { configurable: true, value: dom.window.document },
  navigator: { configurable: true, value: dom.window.navigator },
  Node: { configurable: true, value: dom.window.Node },
  HTMLElement: { configurable: true, value: dom.window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { ItemEditor } = await import('./ItemEditor.js');
const { MaintenanceOverview } = await import('./MaintenanceOverview.js');
const { RepairQueue } = await import('./RepairQueue.js');

const today = garageDate();
const oil: MaintenanceTask = { id: 'oil', name: 'Oil the ways', every: 2, unit: 'weeks', instructions: 'Way oil is in drawer 3', dueDate: '2026-12-01' };
const lathe: Item = {
  id: 'lathe', name: 'Lathe', kind: 'equipment', status: 'available', categoryIds: ['metal'], locationId: 'shop',
  quantity: 1, trainingRequired: 'certified', tags: [], goodFor: [], maintenance: [oil],
};
const glue: Item = {
  id: 'glue', name: 'Wood Glue', kind: 'consumable', stockLevel: 'in-stock', categoryIds: ['metal'], locationId: 'shop', tags: [], goodFor: [],
};
const locations = [{ id: 'shop', name: 'Metal Shop', kind: 'room' as const, parentId: null }];
const categories = [{ id: 'metal', name: 'Metalworking' }];
const entry = (id: string, extra: Partial<Repair> = {}): Repair => ({
  id, itemId: 'lathe', problem: 'maintenance', description: 'Oil the ways', hazard: false, status: 'fixed', assignee: 'Sam',
  note: '', maintenanceTaskId: 'oil', dueDate: '2026-12-01', createdAt: '2026-12-01T17:00:00.000Z', updatedAt: '2026-12-01T17:00:00.000Z', ...extra,
});

let root: Root;
let host: HTMLDivElement;
let router: ReturnType<typeof createMemoryRouter> | undefined;
let requests: Array<{ url: unknown; options?: RequestInit }>;
let repairs: Repair[];
let saved: number;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  window.localStorage.clear();
  requests = [];
  repairs = [];
  saved = 0;
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url === '/api/repairs') return Response.json(repairs);
    if (String(url).startsWith('/api/repairs/')) {
      const current = repairs.find((repair) => `/api/repairs/${repair.id}` === url)!;
      return Response.json({ ...current, ...JSON.parse(String(options?.body)) });
    }
    return Response.json(JSON.parse(String(options?.body)));
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  router?.dispose();
  router = undefined;
  host.remove();
  globalThis.fetch = originalFetch;
});
after(() => dom.window.close());

const render = async (element: ReturnType<typeof createElement>): Promise<void> => {
  router = createMemoryRouter([{ path: '*', element }]);
  const active = router;
  await act(async () => { root.render(createElement(RouterProvider, { router: active })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const renderEditor = (item: Item | null): Promise<void> => render(createElement(ItemEditor, {
  item, locations, categories, onSaved: () => { saved++; }, onCancel: () => {},
}));
const button = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label);
  assert.ok(found, `Missing button: ${label}`);
  return found;
};
const click = async (node: HTMLElement): Promise<void> => { await act(async () => { node.click(); }); };
const setValue = async (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): Promise<void> => {
  const prototype = field instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype
    : field instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  await act(() => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new dom.window.Event(field instanceof dom.window.HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
};
const taskFields = (index: number) => {
  const fieldset = host.querySelectorAll('.maintenance-task-fields')[index]!;
  const inputs = fieldset.querySelectorAll('input');
  return {
    name: inputs[0]!, every: inputs[1]!, due: inputs[2]!,
    unit: fieldset.querySelector('select')!, instructions: fieldset.querySelector('textarea')!,
  };
};
const savedItem = (): Item => JSON.parse(String(requests.find((request) => request.options?.method === 'PUT' || request.url === '/api/items')?.options?.body)) as Item;

test('the editor shows the next due date from history but keeps the stored date unless it is changed', async () => {
  // Done Dec 5 (Reston), so it's next due two weeks later.
  repairs = [entry('done', { completedAt: '2026-12-05T17:00:00.000Z' })];
  await renderEditor(lathe);
  assert.equal(taskFields(0).name.value, 'Oil the ways');
  assert.equal(taskFields(0).due.value, '2026-12-19');
  assert.equal(taskFields(0).instructions.value, 'Way oil is in drawer 3');

  await click(button('Save changes'));
  assert.deepEqual((savedItem() as Extract<Item, { kind: 'equipment' }>).maintenance, [oil]);
  assert.equal(saved, 1);
});

test('postponing, adding, and removing tasks are saved with the item', async () => {
  await renderEditor(lathe);
  await setValue(taskFields(0).due, '2027-01-15');
  await click(button('Add maintenance task'));
  assert.equal(taskFields(1).due.value, addInterval(today, 1, 'months'));
  await setValue(taskFields(1).name, '  Check belt tension ');
  await setValue(taskFields(1).every, '3');
  await setValue(taskFields(1).unit, 'weeks');
  assert.equal(taskFields(1).due.value, addInterval(today, 3, 'weeks'), 'A new task follows its interval until a date is picked');
  await click(button('Add maintenance task'));
  await click(button('Remove maintenance task 3'));

  await click(button('Save changes'));
  const tasks = (savedItem() as Extract<Item, { kind: 'equipment' }>).maintenance!;
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks[0], { ...oil, dueDate: '2027-01-15' });
  assert.match(tasks[1]!.id, /^mnt-/);
  assert.deepEqual({ ...tasks[1], id: undefined }, {
    id: undefined, name: 'Check belt tension', every: 3, unit: 'weeks', instructions: '', dueDate: addInterval(today, 3, 'weeks'),
  });
});

test('unnamed tasks are not saved, removing every task drops the schedule, and consumables have no maintenance', async () => {
  await renderEditor({ ...lathe, maintenance: undefined });
  await click(button('Add maintenance task'));
  await click(button('Save changes'));
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Name each maintenance task/);
  assert.equal(requests.filter((request) => request.options?.method === 'PUT').length, 0);

  await click(button('Remove maintenance task 1'));
  await click(button('Save changes'));
  assert.equal('maintenance' in savedItem(), false);

  await act(() => root.unmount());
  root = createRoot(host);
  await renderEditor(glue);
  assert.equal(host.querySelector('.editor-maintenance'), null);
});

test('the overview lists schedules soonest first with their state and history', async () => {
  const belt: MaintenanceTask = { id: 'belt', name: 'Check belt', every: 1, unit: 'months', instructions: '', dueDate: addInterval(today, 10, 'days') };
  const saw: Item = { ...lathe, id: 'saw', name: 'Band Saw', maintenance: [belt] };
  const retired: Item = { ...lathe, id: 'old', name: 'Old Lathe', retiredAt: '2026-01-01T00:00:00.000Z' };
  const overdue = addInterval(today, -3, 'days');
  repairs = [
    entry('first', { completedAt: '2026-11-01T17:00:00.000Z', note: 'Topped up', assignee: 'Ana' }),
    entry('now', { status: 'in-progress', assignee: 'Sam', dueDate: overdue }),
  ];
  const edited: string[] = [];
  await render(createElement(MaintenanceOverview, { items: [saw, retired, lathe, glue], locations, onEditItem: (item: Item) => { edited.push(item.id); } }));

  const rows = [...host.querySelectorAll('.maintenance-list > li')];
  assert.equal(rows.length, 2);
  assert.match(rows[0]?.textContent ?? '', /Lathe.*Overdue by 3 days.*Oil the ways.*Every 2 weeks.*In progress: Sam.*History \(1\)/);
  assert.match(rows[0]?.querySelector('details')?.textContent ?? '', /Ana · Topped up/);
  assert.match(rows[1]?.textContent ?? '', /Band Saw.*In 10 days.*Check belt.*Every month.*Not done yet/);
  await click(rows[1]!.querySelector('button')!);
  assert.deepEqual(edited, ['saw']);
});

test('due maintenance in the queue shows its due date and instructions, and Done needs a name and takes a note', async () => {
  repairs = [entry('due', { status: 'open', assignee: '', completedAt: undefined })];
  await render(createElement(RepairQueue, { items: [lathe], locations, onEditItem: () => {} }));
  const row = host.querySelector('.repair-list li')!;
  assert.match(row.textContent ?? '', /Lathe.*Maintenance.*Due .*Oil the ways.*Way oil is in drawer 3/);
  const select = row.querySelector('select')!;
  assert.deepEqual([...select.options].map((option) => option.textContent), ['Open', 'In progress', 'Done']);

  await setValue(select, 'fixed');
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /who did the maintenance/);
  assert.equal(requests.filter((request) => request.options?.method === 'PATCH').length, 0);

  await setValue(row.querySelector<HTMLInputElement>('.repair-assignee')!, 'Sam');
  await setValue(row.querySelector<HTMLInputElement>('.repair-note')!, ' Used way oil ');
  await setValue(select, 'fixed');
  const patch = requests.find((request) => request.options?.method === 'PATCH');
  assert.equal(patch?.url, '/api/repairs/due');
  assert.deepEqual(JSON.parse(String(patch?.options?.body)), { status: 'fixed', assignee: 'Sam', note: 'Used way oil' });
});
