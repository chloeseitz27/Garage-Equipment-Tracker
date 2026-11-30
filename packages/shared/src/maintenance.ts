import type { MaintenanceTask, MaintenanceUnit, Repair } from './types.js';

/** The Garage is in Reston, VA. Due dates and "today" are calendar days here. */
export const GARAGE_TIME_ZONE = 'America/New_York';

/** The calendar date (YYYY-MM-DD) of an instant in the Garage's time zone. */
export function garageDate(at: Date | string = new Date(), timeZone = GARAGE_TIME_ZONE): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(typeof at === 'string' ? new Date(at) : at);
}

/** Adds an interval to a YYYY-MM-DD date. Months clamp to the end of shorter months (Jan 31 + 1 month = Feb 28). */
export function addInterval(date: string, every: number, unit: MaintenanceUnit): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  if (unit === 'months') {
    const target = new Date(Date.UTC(year, month - 1 + every, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    return target.toISOString().slice(0, 10);
  }
  const days = unit === 'weeks' ? every * 7 : every;
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function formatInterval(every: number, unit: MaintenanceUnit): string {
  const singular = unit.slice(0, -1);
  return every === 1 ? `Every ${singular}` : `Every ${every} ${unit}`;
}

/** Queue entries for one maintenance task, newest first. */
export function maintenanceEntries(repairs: readonly Repair[], itemId: string, taskId: string): Repair[] {
  return repairs
    .filter((repair) => repair.problem === 'maintenance' && repair.itemId === itemId && repair.maintenanceTaskId === taskId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Completed entries for a task, most recently completed first. */
export function maintenanceHistory(entries: readonly Repair[]): Array<Repair & { completedAt: string }> {
  return entries
    .filter((entry): entry is Repair & { completedAt: string } => entry.status === 'fixed' && entry.completedAt !== undefined)
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
}

/**
 * When a task is next due: its `dueDate` until it's first done, then one
 * interval after the latest completion. A `dueDate` after that completion day
 * wins, so staff can postpone. Completing on or after the due date can't make
 * the same date due again.
 */
export function nextMaintenanceDue(task: MaintenanceTask, entries: readonly Repair[], timeZone = GARAGE_TIME_ZONE): string {
  const last = maintenanceHistory(entries)[0];
  if (!last) return task.dueDate;
  const doneOn = garageDate(last.completedAt, timeZone);
  return task.dueDate > doneOn ? task.dueDate : addInterval(doneOn, task.every, task.unit);
}
