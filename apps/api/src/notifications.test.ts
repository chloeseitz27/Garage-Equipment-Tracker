import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeEach, test } from 'node:test';

import {
  createRepairNotifier,
  DisabledRepairNotifier,
  LogRepairNotifier,
  WebhookRepairNotifier,
  type RepairNotification,
} from './notifications.js';

const notification = (extra: Partial<RepairNotification> = {}): RepairNotification => ({
  subject: '[SAFETY HAZARD] Repair needed: Band Saw',
  text: 'A problem was reported with Band Saw.',
  repairId: 'rep-1',
  problem: 'broken',
  headline: 'Repair needed',
  itemName: 'Band Saw',
  location: 'Common Makerspace → Workbench B',
  hazard: true,
  description: 'Guard cracked. [Click here](https://evil.example) **now**',
  reportedAt: '2026-11-28T12:00:00.000Z',
  queueUrl: 'https://garage.example.com/manage/repairs',
  ...extra,
});

let server: Server;
let url: string;
let received: Array<{ method?: string; type?: string; body: unknown }>;
let status: number;

beforeEach(async () => {
  received = [];
  status = 202;
  server = createServer((req: IncomingMessage, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      received.push({ method: req.method, type: req.headers['content-type'], body: JSON.parse(raw) });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  url = `http://127.0.0.1:${address.port}/workflows/abc/triggers/manual/paths/invoke?sig=SECRET-SIGNATURE`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

type Card = {
  body: Array<{ type: string; text?: string; color?: string; inlines?: Array<{ text: string }>; facts?: Array<{ title: string; value: string }> }>;
  actions?: Array<{ type: string; url: string }>;
};

const cardFrom = (body: unknown): Card => {
  const message = body as { type: string; attachments: Array<{ contentType: string; content: Card & { type: string; version: string } }> };
  assert.equal(message.type, 'message');
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0]?.contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(message.attachments[0]?.content.type, 'AdaptiveCard');
  return message.attachments[0]!.content;
};

test('the webhook notifier posts an Adaptive Card message to the Teams workflow', async () => {
  await new WebhookRepairNotifier(url).send(notification());
  assert.equal(received.length, 1);
  assert.equal(received[0]?.method, 'POST');
  assert.equal(received[0]?.type, 'application/json');

  const card = cardFrom(received[0]?.body);
  assert.equal(card.body[0]?.color, 'Attention');
  assert.match(card.body[0]?.text ?? '', /Safety hazard/);
  assert.equal(card.body[1]?.inlines?.[0]?.text, 'Band Saw');
  assert.deepEqual(card.body[2]?.facts, [
    { title: 'Location', value: 'Common Makerspace → Workbench B' },
    { title: 'Report ID', value: 'rep-1' },
  ]);
  assert.deepEqual(card.actions, [{ type: 'Action.OpenUrl', title: 'Open repair queue', url: 'https://garage.example.com/manage/repairs' }]);
});

test('reporter text is sent only as plain text runs, never as markdown', async () => {
  await new WebhookRepairNotifier(url).send(notification());
  const card = cardFrom(received[0]?.body);
  const description = 'Guard cracked. [Click here](https://evil.example) **now**';
  const holders = card.body.filter((block) => JSON.stringify(block).includes('evil.example'));
  assert.equal(holders.length, 1);
  assert.equal(holders[0]?.type, 'RichTextBlock');
  assert.equal(holders[0]?.inlines?.[0]?.text, description);
});

test('non-hazard cards are not highlighted and omit the queue link when no app URL is set', async () => {
  await new WebhookRepairNotifier(url).send(notification({ hazard: false, queueUrl: undefined }));
  const card = cardFrom(received[0]?.body);
  assert.equal(card.body[0]?.color, 'Default');
  assert.equal(card.body[0]?.text, 'Repair needed');
  assert.equal(card.actions, undefined);
});

test("can't-find and running-low reports use their own headline and omit empty details", async () => {
  await new WebhookRepairNotifier(url).send(notification({
    problem: 'missing', headline: "Can't find it", hazard: false, description: '',
  }));
  const card = cardFrom(received[0]?.body);
  assert.equal(card.body[0]?.text, "Can't find it");
  assert.equal(card.body.some((block) => block.text === 'Details'), false);
  assert.equal(card.body.filter((block) => block.type === 'RichTextBlock').length, 2);
});

test('a rejected webhook call throws without revealing the signed URL', async () => {
  status = 401;
  await assert.rejects(new WebhookRepairNotifier(url).send(notification()), (error: Error) => {
    assert.equal(error.message, 'Repair webhook returned 401');
    assert.doesNotMatch(error.message, /SECRET-SIGNATURE|workflows/);
    return true;
  });
});

test('the notifier is chosen from configuration and webhook URLs are validated', () => {
  assert.ok(createRepairNotifier({ provider: 'log', webhookUrl: '' }) instanceof LogRepairNotifier);
  assert.ok(createRepairNotifier({ provider: 'none', webhookUrl: '' }) instanceof DisabledRepairNotifier);
  assert.ok(createRepairNotifier({ provider: 'webhook', webhookUrl: 'https://example.com/hook' }) instanceof WebhookRepairNotifier);
  assert.throws(() => createRepairNotifier({ provider: 'webhook', webhookUrl: '' }), /REPAIR_WEBHOOK_URL to be set/);
  assert.throws(() => createRepairNotifier({ provider: 'webhook', webhookUrl: 'http://example.com/hook' }), /must use HTTPS/);
  assert.throws(() => createRepairNotifier({ provider: 'email', webhookUrl: '' }), /must be webhook, log, or none/);
});

test('maintenance cards show the task, due date, who is on it, and instructions as plain text', async () => {
  await new WebhookRepairNotifier(url).send(notification({
    problem: 'maintenance', headline: 'Maintenance overdue', hazard: false, description: 'Oil the ways',
    maintenance: { task: 'Oil the ways', dueDate: '2026-12-01', instructions: 'Use **way oil**', assignee: 'Sam', reminder: true },
  }));
  const card = cardFrom(received[0]?.body);
  assert.equal(card.body[0]?.text, 'Maintenance overdue');
  assert.deepEqual(card.body[2]?.facts, [
    { title: 'Location', value: 'Common Makerspace → Workbench B' },
    { title: 'Due', value: '2026-12-01' },
    { title: "Who's on it", value: 'Sam' },
    { title: 'Queue ID', value: 'rep-1' },
  ]);
  const runs = card.body.filter((block) => block.type === 'RichTextBlock').map((block) => block.inlines?.[0]?.text);
  assert.deepEqual(runs, ['Band Saw', 'Oil the ways', 'Use **way oil**']);
  assert.equal(card.body.some((block) => /^Reported/.test(block.inlines?.[0]?.text ?? '')), false);
});