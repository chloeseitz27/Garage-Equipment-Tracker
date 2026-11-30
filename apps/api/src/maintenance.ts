import {
  assignLocationIdentities,
  garageDate,
  getLocationPath,
  isRetired,
  maintenanceEntries,
  nextMaintenanceDue,
  type Item,
  type MaintenanceTask,
  type Repair,
} from '@garage/shared';

import { composeRepairNotification, type RepairNotifier } from './notifications.js';
import type { CatalogRepository } from './repository/catalog-repository.js';

export const MAINTENANCE_CHECK_INTERVAL_MS = 60 * 60_000;
export const MAINTENANCE_REMINDER_MS = 7 * 24 * 60 * 60_000;

interface MaintenanceCheckOptions {
  repository: CatalogRepository;
  notifier: RepairNotifier;
  appUrl?: string;
  now?: Date;
}

export interface MaintenanceCheckResult {
  /** Queue entries created for tasks that came due. */
  created: string[];
  /** Entries posted to Teams again because they're still not done. */
  reminded: string[];
}

/**
 * Adds due maintenance to the repair queue and posts it to Teams, then re-posts
 * weekly until it's done. Safe to run repeatedly: a task never has more than one
 * entry that isn't done, and retired items and removed tasks stop producing entries.
 */
export async function checkMaintenance(options: MaintenanceCheckOptions): Promise<MaintenanceCheckResult> {
  const { repository, notifier, appUrl } = options;
  const now = options.now ?? new Date();
  const today = garageDate(now);
  const [items, repairs, rawLocations] = await Promise.all([
    repository.getItems(),
    repository.getRepairs(),
    repository.getLocations(),
  ]);
  const locations = assignLocationIdentities(rawLocations);
  const result: MaintenanceCheckResult = { created: [], reminded: [] };

  const post = async (repair: Repair, item: Item, task: MaintenanceTask, reminder: boolean): Promise<boolean> => {
    try {
      await notifier.send(composeRepairNotification({
        repair, item, task, reminder, appUrl, locationPath: getLocationPath(locations, item.locationId),
      }));
      await repository.setRepairNotifiedAt(repair.id, now.toISOString());
      return true;
    } catch (error) {
      console.error(`[maintenance] Could not post ${repair.id} via ${notifier.name}:`, error);
      return false;
    }
  };

  for (const item of items) {
    if (item.kind !== 'equipment' || isRetired(item) || !item.maintenance?.length) continue;
    for (const task of item.maintenance) {
      try {
        const entries = maintenanceEntries(repairs, item.id, task.id);
        const pending = entries.find((entry) => entry.status !== 'fixed');
        if (pending) {
          // No notifiedAt means the first post failed; retry it rather than waiting a week.
          if (!pending.notifiedAt) {
            await post(pending, item, task, false);
          } else if (now.getTime() - Date.parse(pending.notifiedAt) >= MAINTENANCE_REMINDER_MS) {
            if (await post(pending, item, task, true)) result.reminded.push(pending.id);
          }
          continue;
        }

        const dueDate = nextMaintenanceDue(task, entries);
        if (dueDate > today) continue;
        const entry = await repository.addRepair({
          itemId: item.id,
          problem: 'maintenance',
          description: task.name,
          hazard: false,
          maintenanceTaskId: task.id,
          dueDate,
        });
        result.created.push(entry.id);
        await post(entry, item, task, false);
      } catch (error) {
        console.error(`[maintenance] Could not check ${item.id} task ${task.id}:`, error);
      }
    }
  }
  return result;
}

/** Runs the check now and then on an interval, never overlapping. Returns a stop function. */
export function startMaintenanceChecks(
  options: Omit<MaintenanceCheckOptions, 'now'>,
  intervalMs = MAINTENANCE_CHECK_INTERVAL_MS,
): () => void {
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const { created, reminded } = await checkMaintenance(options);
      if (created.length || reminded.length) {
        console.log(`[maintenance] ${created.length} due, ${reminded.length} overdue reminder(s)`);
      }
    } catch (error) {
      console.error('[maintenance] Check failed:', error);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
