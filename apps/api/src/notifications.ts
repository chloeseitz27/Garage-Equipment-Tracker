import { formatLocationPath, type Item, type Location, type MaintenanceTask, type Repair, type RepairProblem } from '@garage/shared';
import { config } from './config.js';

/** Everything a volunteer needs about a new repair report or due maintenance, independent of delivery channel. */
export interface RepairNotification {
  subject: string;
  /** Plain-text rendering, for logs and any future email channel. */
  text: string;
  repairId: string;
  problem: RepairProblem;
  /** Message headline, e.g. "Repair needed" or "Maintenance due". */
  headline: string;
  itemName: string;
  location: string;
  hazard: boolean;
  description: string;
  reportedAt: string;
  queueUrl?: string;
  /** Maintenance only. */
  maintenance?: {
    task: string;
    dueDate: string;
    instructions: string;
    /** Who's on it, for overdue reminders about an entry someone already took. */
    assignee: string;
    reminder: boolean;
  };
}

/** Delivers repair notifications to volunteers. */
export interface RepairNotifier {
  readonly name: string;
  send(notification: RepairNotification): Promise<void>;
}

const singleLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

const HEADLINES: Record<RepairProblem, string> = {
  broken: 'Repair needed',
  missing: "Can't find it",
  low: 'Running low',
  maintenance: 'Maintenance due',
};

export function composeRepairNotification(input: {
  repair: Repair;
  item: Item;
  locationPath: Location[];
  appUrl?: string;
  /** The maintenance task for a maintenance entry, if it still exists on the item. */
  task?: MaintenanceTask;
  /** A weekly re-post about maintenance that's still not done. */
  reminder?: boolean;
}): RepairNotification {
  const { repair, item, locationPath, appUrl, task, reminder = false } = input;
  const itemName = singleLine(item.name);
  const isMaintenance = repair.problem === 'maintenance';
  const headline = isMaintenance && reminder ? 'Maintenance overdue' : HEADLINES[repair.problem];
  const location = formatLocationPath(locationPath) || 'Unknown';
  const queueUrl = appUrl ? `${appUrl.replace(/\/$/, '')}/manage/repairs` : undefined;
  const lines = [`${headline}: ${itemName}`, '', `Location: ${location}`];
  if (repair.hazard) lines.push('SAFETY HAZARD: the reporter marked this as a safety hazard.');
  let maintenance: RepairNotification['maintenance'];
  if (isMaintenance) {
    maintenance = {
      task: singleLine(repair.description),
      dueDate: repair.dueDate ?? '',
      instructions: task?.instructions ?? '',
      assignee: repair.assignee,
      reminder,
    };
    lines.push(`Task: ${maintenance.task}`, `Due: ${maintenance.dueDate}`);
    if (maintenance.assignee) lines.push(`Who's on it: ${maintenance.assignee}`);
    if (maintenance.instructions) lines.push('', 'Instructions:', maintenance.instructions);
    lines.push('', `Queue ID: ${repair.id}`);
  } else {
    if (repair.description) lines.push('', 'Details:', repair.description);
    lines.push('', `Reported: ${repair.createdAt}`, `Report ID: ${repair.id}`);
  }
  if (queueUrl) lines.push(`Repair queue: ${queueUrl}`);
  return {
    subject: `${repair.hazard ? '[SAFETY HAZARD] ' : ''}${headline}: ${itemName}`,
    text: lines.join('\n'),
    repairId: repair.id,
    problem: repair.problem,
    headline,
    itemName,
    location,
    hazard: repair.hazard,
    description: repair.description,
    reportedAt: repair.createdAt,
    ...(queueUrl ? { queueUrl } : {}),
    ...(maintenance ? { maintenance } : {}),
  };
}

/**
 * Teams message payload with an Adaptive Card, as accepted by a Teams Workflows
 * "When a Teams webhook request is received" trigger.
 *
 * Reporter-supplied text goes in RichTextBlock text runs, which Teams renders as
 * plain text, so an anonymous report can't inject links or formatting.
 */
export function repairCardMessage(notification: RepairNotification): object {
  return {
    type: 'message',
    attachments: [{
      contentType: 'application/vnd.microsoft.card.adaptive',
      contentUrl: null,
      content: {
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
        type: 'AdaptiveCard',
        version: '1.4',
        body: [
          {
            type: 'TextBlock',
            text: notification.hazard ? `⚠️ Safety hazard: ${notification.headline.toLowerCase()}` : notification.headline,
            weight: 'Bolder',
            color: notification.hazard ? 'Attention' : 'Default',
            wrap: true,
          },
          {
            type: 'RichTextBlock',
            inlines: [{ type: 'TextRun', text: notification.itemName, size: 'Large', weight: 'Bolder' }],
          },
          {
            type: 'FactSet',
            facts: notification.maintenance ? [
              { title: 'Location', value: notification.location },
              { title: 'Due', value: notification.maintenance.dueDate },
              ...(notification.maintenance.assignee ? [{ title: "Who's on it", value: notification.maintenance.assignee }] : []),
              { title: 'Queue ID', value: notification.repairId },
            ] : [
              { title: 'Location', value: notification.location },
              { title: 'Report ID', value: notification.repairId },
            ],
          },
          ...(notification.maintenance ? [
            { type: 'TextBlock', text: 'Task', weight: 'Bolder', spacing: 'Medium' },
            { type: 'RichTextBlock', inlines: [{ type: 'TextRun', text: notification.maintenance.task }] },
            ...(notification.maintenance.instructions ? [
              { type: 'TextBlock', text: 'Instructions', weight: 'Bolder', spacing: 'Medium' },
              { type: 'RichTextBlock', inlines: [{ type: 'TextRun', text: notification.maintenance.instructions }] },
            ] : []),
          ] : [
            ...(notification.description ? [
              { type: 'TextBlock', text: 'Details', weight: 'Bolder', spacing: 'Medium' },
              { type: 'RichTextBlock', inlines: [{ type: 'TextRun', text: notification.description }] },
            ] : []),
            {
              type: 'RichTextBlock',
              inlines: [{ type: 'TextRun', text: `Reported ${notification.reportedAt}`, isSubtle: true, size: 'Small' }],
            },
          ]),
        ],
        ...(notification.queueUrl
          ? { actions: [{ type: 'Action.OpenUrl', title: 'Open repair queue', url: notification.queueUrl }] }
          : {}),
      },
    }],
  };
}

/** Posts each notification as an Adaptive Card to a Teams Workflows webhook. */
export class WebhookRepairNotifier implements RepairNotifier {
  readonly name = 'webhook';

  constructor(
    private readonly url: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(notification: RepairNotification): Promise<void> {
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(repairCardMessage(notification)),
      signal: AbortSignal.timeout(10_000),
    });
    // The URL carries the workflow's signature, so it's never included in errors.
    if (!response.ok) throw new Error(`Repair webhook returned ${response.status}`);
  }
}

/** Development default: prints the message instead of sending it. */
export class LogRepairNotifier implements RepairNotifier {
  readonly name = 'log';

  async send(notification: RepairNotification): Promise<void> {
    console.log(`[repairs] Notification (not sent; REPAIR_NOTIFIER=log)\nSubject: ${notification.subject}\n${notification.text}`);
  }
}

export class DisabledRepairNotifier implements RepairNotifier {
  readonly name = 'none';

  async send(): Promise<void> {}
}

export function createRepairNotifier(settings: { provider: string; webhookUrl: string } = config.repairNotifications): RepairNotifier {
  const { provider, webhookUrl } = settings;
  if (provider === 'log') return new LogRepairNotifier();
  if (provider === 'none') return new DisabledRepairNotifier();
  if (provider === 'webhook') {
    let url: URL;
    try {
      url = new URL(webhookUrl);
    } catch {
      throw new Error('REPAIR_NOTIFIER=webhook requires REPAIR_WEBHOOK_URL to be set to the Teams workflow URL');
    }
    if (url.protocol !== 'https:') throw new Error('REPAIR_WEBHOOK_URL must use HTTPS');
    return new WebhookRepairNotifier(webhookUrl);
  }
  throw new Error(`REPAIR_NOTIFIER must be webhook, log, or none, not "${provider}"`);
}
