import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import type { Item, Repair } from '@garage/shared';
import { buildRecords } from '../search.js';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: dom.window },
  document: { configurable: true, value: dom.window.document },
  navigator: { configurable: true, value: dom.window.navigator },
  Node: { configurable: true, value: dom.window.Node },
  HTMLElement: { configurable: true, value: dom.window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { ItemDetail } = await import('./ItemDetail.js');
const { RepairQueue } = await import('./RepairQueue.js');
const { RepairBell } = await import('./RepairBell.js');

const saw: Item = {
  id: 'saw', name: 'Band Saw', kind: 'equipment', status: 'available',
  categoryIds: ['wood'], locationId: 'bench', quantity: 1, trainingRequired: 'supervised', tags: [], goodFor: [],
};
const glue: Item = {
  id: 'glue', name: 'Wood Glue', kind: 'consumable', stockLevel: 'in-stock',
  categoryIds: ['wood'], locationId: 'bench', tags: [], goodFor: [],
};
const catalog = {
  items: [saw, glue],
  locations: [
    { id: 'room', name: 'Shop', kind: 'room' as const, parentId: null },
    { id: 'bench', name: 'Bench', kind: 'workbench' as const, parentId: 'room' },
  ],
  categories: [{ id: 'wood', name: 'Woodworking' }],
};
const repair = (id: string, extra: Partial<Repair> = {}): Repair => ({
  id, itemId: 'saw', problem: 'broken', description: 'Blade wobbles', hazard: false, status: 'open',
  createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z', ...extra,
});

let root: Root;
let host: HTMLDivElement;
let router: ReturnType<typeof createMemoryRouter> | undefined;
let requests: Array<{ url: unknown; options?: RequestInit }>;
let respond: (url: unknown, options?: RequestInit) => Promise<Response>;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  requests = [];
  respond = async () => Response.json({ id: 'rep-1' }, { status: 201 });
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return respond(url, options);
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

const button = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === label);
  assert.ok(found, `Missing button: ${label}`);
  return found;
};
const click = async (node: HTMLElement): Promise<void> => { await act(async () => { node.click(); }); };
const type = async (field: HTMLTextAreaElement, value: string): Promise<void> => {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(() => {
    setter.call(field, value);
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
};
const renderDetail = async (item: Item): Promise<void> => {
  const record = buildRecords({ ...catalog, items: [item] })[0]!;
  await act(() => root.render(createElement(ItemDetail, { record, locations: catalog.locations, onClose: () => {} })));
};

const choose = async (label: string): Promise<void> => {
  const radio = [...host.querySelectorAll<HTMLInputElement>('.repair-problems input[type="radio"]')]
    .find((input) => input.parentElement?.textContent?.trim() === label);
  assert.ok(radio, `Missing problem option: ${label}`);
  await click(radio);
};
const problemOptions = (): string[] =>
  [...host.querySelectorAll('.repair-problems label')].map((label) => label.textContent?.trim() ?? '');

test('items have one Report a problem action and no separate Not here, Running low, or Out buttons', async () => {
  for (const item of [saw, glue]) {
    await renderDetail(item);
    const labels = [...host.querySelectorAll('.item-detail button')].map((node) => node.textContent?.trim());
    assert.ok(labels.includes('Report a problem'));
    for (const retired of ['Not here', 'Running low', 'Out']) assert.equal(labels.includes(retired), false);
  }
});

test('broken equipment needs a description, can be marked a hazard, and sends the problem type', async () => {
  await renderDetail(saw);
  await click(button('Report a problem'));
  assert.deepEqual(problemOptions(), ['Broken', "Can't find it"]);
  assert.equal(button('Send report').disabled, true);
  assert.equal(host.querySelector('.repair-report textarea'), null);

  await choose('Broken');
  assert.equal(button('Send report').disabled, true);
  const field = host.querySelector<HTMLTextAreaElement>('.repair-report textarea');
  assert.ok(field?.required);
  await type(field!, '  Blade guard is cracked ');
  await click(host.querySelector<HTMLInputElement>('.repair-report input[type="checkbox"]')!);
  await click(button('Send report'));

  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, '/api/repairs');
  assert.equal(requests[0]?.options?.method, 'POST');
  assert.deepEqual(JSON.parse(String(requests[0]?.options?.body)), {
    itemId: 'saw', problem: 'broken', description: 'Blade guard is cracked', hazard: true,
  });
  assert.match(host.querySelector('[role="status"]')?.textContent ?? '', /Volunteers have been notified/);
  assert.equal(host.querySelector('.repair-report'), null);
});

test("can't-find reports need no details and switching away from Broken clears the hazard", async () => {
  await renderDetail(saw);
  await click(button('Report a problem'));
  await choose('Broken');
  await click(host.querySelector<HTMLInputElement>('.repair-report input[type="checkbox"]')!);
  await choose("Can't find it");
  assert.equal(host.querySelector('.repair-report input[type="checkbox"]'), null);
  assert.equal(host.querySelector<HTMLTextAreaElement>('.repair-report textarea')?.required, false);
  assert.equal(button('Send report').disabled, false);
  await click(button('Send report'));
  assert.deepEqual(JSON.parse(String(requests[0]?.options?.body)), {
    itemId: 'saw', problem: 'missing', description: '', hazard: false,
  });
});

test('consumables offer can\'t find it and running low, with optional details and no hazard', async () => {
  await renderDetail(glue);
  await click(button('Report a problem'));
  assert.deepEqual(problemOptions(), ["Can't find it", 'Running low']);
  await choose('Running low');
  assert.equal(host.querySelector('.repair-report input[type="checkbox"]'), null);
  await type(host.querySelector<HTMLTextAreaElement>('.repair-report textarea')!, 'Last bottle');
  await click(button('Send report'));
  assert.deepEqual(JSON.parse(String(requests[0]?.options?.body)), {
    itemId: 'glue', problem: 'low', description: 'Last bottle', hazard: false,
  });
});

test('a failed report keeps the draft for retry, and cancel discards it without sending', async () => {
  respond = async () => Response.json({ error: 'Too many requests — try again in a moment.' }, { status: 429 });
  await renderDetail(saw);
  await click(button('Report a problem'));
  await choose('Broken');
  await type(host.querySelector<HTMLTextAreaElement>('.repair-report textarea')!, 'Motor hums');
  await click(button('Send report'));
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Too many requests/);
  assert.equal(host.querySelector<HTMLTextAreaElement>('.repair-report textarea')?.value, 'Motor hums');

  await click(button('Cancel'));
  assert.equal(host.querySelector('.repair-report'), null);
  await click(button('Report a problem'));
  assert.equal(host.querySelector('.repair-report textarea'), null);
  assert.equal(problemOptions().length, 2);
  assert.equal(host.querySelector<HTMLInputElement>('.repair-problems input:checked'), null);
  assert.equal(requests.length, 1);
});

test('the repair queue hides fixed repairs by default, highlights hazards, and updates status', async () => {
  respond = async (url, options) => {
    if (url === '/api/repairs') return Response.json([
      repair('rep-new', { hazard: true, description: 'Guard cracked' }),
      repair('rep-done', { status: 'fixed', description: 'Already fixed' }),
    ]);
    const body = JSON.parse(String(options?.body)) as { status: Repair['status'] };
    return Response.json(repair('rep-new', { hazard: true, description: 'Guard cracked', status: body.status }));
  };
  const edited: string[] = [];
  router = createMemoryRouter([{
    path: '*',
    element: createElement(RepairQueue, { items: catalog.items, locations: catalog.locations, onEditItem: (item: Item) => { edited.push(item.id); } }),
  }], { initialEntries: ['/manage/repairs'] });
  const active = router;
  await act(async () => { root.render(createElement(RouterProvider, { router: active })); });

  assert.match(host.querySelector('h3')?.textContent ?? '', /1 active/);
  const rows = host.querySelectorAll('.repair-list li');
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.textContent ?? '', /Band Saw.*Broken.*Safety hazard/);
  assert.match(rows[0]?.textContent ?? '', /Shop → Bench B?/);
  assert.match(rows[0]?.textContent ?? '', /Item: Available/);
  assert.doesNotMatch(host.textContent ?? '', /Already fixed/);

  const select = rows[0]!.querySelector('select')!;
  await act(async () => {
    select.value = 'in-progress';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  const patch = requests.at(-1);
  assert.equal(patch?.url, '/api/repairs/rep-new');
  assert.equal(patch?.options?.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(patch?.options?.body)), { status: 'in-progress' });
  assert.equal(host.querySelector<HTMLSelectElement>('.repair-list select')?.value, 'in-progress');

  await click(button('Edit item'));
  assert.deepEqual(edited, ['saw']);

  await click(host.querySelector<HTMLInputElement>('.inline-check input')!);
  assert.equal(router.state.location.search, '?fixed=1');
  assert.match(host.textContent ?? '', /Already fixed/);
});

test('a failed status update shows an error and keeps the saved status', async () => {
  respond = async (url) => url === '/api/repairs'
    ? Response.json([repair('rep-1')])
    : Response.json({ error: 'Staff sign-in required' }, { status: 401 });
  router = createMemoryRouter([{
    path: '*',
    element: createElement(RepairQueue, { items: catalog.items, locations: catalog.locations, onEditItem: () => {} }),
  }]);
  const active = router;
  await act(async () => { root.render(createElement(RouterProvider, { router: active })); });
  const select = host.querySelector<HTMLSelectElement>('.repair-list select')!;
  await act(async () => {
    select.value = 'fixed';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Staff sign-in required/);
  assert.equal(host.querySelector<HTMLSelectElement>('.repair-list select')?.value, 'open');
});

test('the repair queue labels running-low and can\'t-find reports, shows stock, and omits empty details', async () => {
  respond = async () => Response.json([
    repair('rep-low', { itemId: 'glue', problem: 'low', description: '' }),
    repair('rep-missing', { problem: 'missing', description: '' }),
  ]);
  router = createMemoryRouter([{
    path: '*',
    element: createElement(RepairQueue, { items: catalog.items, locations: catalog.locations, onEditItem: () => {} }),
  }]);
  const active = router;
  await act(async () => { root.render(createElement(RouterProvider, { router: active })); });
  const rows = [...host.querySelectorAll('.repair-list li')];
  assert.match(rows[0]?.textContent ?? '', /Wood Glue.*Running low.*Item: In stock/);
  assert.match(rows[1]?.textContent ?? '', /Band Saw.*Can't find it/);
  assert.equal(host.querySelectorAll('.repair-description').length, 0);
  assert.equal(host.querySelectorAll('.kind-safety').length, 0);
});

test('the header bell counts unfixed repairs, links to the queue, and updates after a status change', async () => {
  let saved = [repair('rep-1'), repair('rep-2', { status: 'in-progress' }), repair('rep-3', { status: 'fixed' })];
  respond = async (url, options) => {
    if (url === '/api/repairs') return Response.json(saved);
    const { status } = JSON.parse(String(options?.body)) as { status: Repair['status'] };
    saved = saved.map((entry) => (entry.id === 'rep-1' ? { ...entry, status } : entry));
    return Response.json(saved.find((entry) => entry.id === 'rep-1'));
  };
  router = createMemoryRouter([{
    path: '*',
    element: createElement('div', null,
      createElement(RepairBell),
      createElement(RepairQueue, { items: catalog.items, locations: catalog.locations, onEditItem: () => {} })),
  }]);
  const active = router;
  await act(async () => { root.render(createElement(RouterProvider, { router: active })); });

  const bell = host.querySelector<HTMLAnchorElement>('.repair-bell')!;
  assert.equal(bell.getAttribute('href'), '/manage/repairs');
  assert.equal(bell.getAttribute('aria-label'), 'Repair queue: 2 active');
  assert.equal(bell.querySelector('.repair-bell-count')?.textContent, '2');

  const select = host.querySelector<HTMLSelectElement>('.repair-list select')!;
  await act(async () => {
    select.value = 'fixed';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  assert.equal(bell.querySelector('.repair-bell-count')?.textContent, '1');

  saved = saved.map((entry) => ({ ...entry, status: 'fixed' as const }));
  await act(async () => { window.dispatchEvent(new dom.window.Event('focus')); });
  assert.equal(bell.getAttribute('aria-label'), 'Repair queue: none active');
  assert.equal(bell.querySelector('.repair-bell-count'), null);
});