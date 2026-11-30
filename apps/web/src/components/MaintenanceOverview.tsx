import { useEffect, useMemo, useState } from 'react';
import {
  formatInterval,
  formatLocationPath,
  garageDate,
  getLocationPath,
  isRetired,
  maintenanceEntries,
  maintenanceHistory,
  nextMaintenanceDue,
  type Item,
  type Location,
  type MaintenanceTask,
  type Repair,
} from '@garage/shared';

import { fetchRepairs, REPAIRS_CHANGED_EVENT } from '../api.js';
import { formatDay } from './RepairQueue.js';

interface Props {
  items: Item[];
  locations: Location[];
  onEditItem: (item: Item) => void;
}

interface Row {
  item: Item;
  task: MaintenanceTask;
  due: string;
  pending?: Repair;
  history: Array<Repair & { completedAt: string }>;
}

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const dueLabel = (due: string, today: string): { text: string; className: string } => {
  const days = daysBetween(today, due);
  if (days < 0) return { text: `Overdue by ${-days} day${days === -1 ? '' : 's'}`, className: 'kind kind-safety' };
  if (days === 0) return { text: 'Due today', className: 'kind kind-safety' };
  return { text: `In ${days} day${days === 1 ? '' : 's'}`, className: 'kind' };
};

/** Every equipment maintenance schedule, soonest first, with each task's completion history. */
export function MaintenanceOverview({ items, locations, onEditItem }: Props): JSX.Element {
  const [repairs, setRepairs] = useState<Repair[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const today = garageDate();

  useEffect(() => {
    let active = true;
    const load = (): void => {
      fetchRepairs()
        .then((loaded) => { if (active) setRepairs(loaded); })
        .catch((cause: Error) => { if (active) setError(cause.message); });
    };
    load();
    window.addEventListener(REPAIRS_CHANGED_EVENT, load);
    return () => {
      active = false;
      window.removeEventListener(REPAIRS_CHANGED_EVENT, load);
    };
  }, []);

  const rows = useMemo((): Row[] => items
    .filter((item) => item.kind === 'equipment' && !isRetired(item))
    .flatMap((item) => (item.kind === 'equipment' ? item.maintenance ?? [] : []).map((task) => {
      const entries = maintenanceEntries(repairs ?? [], item.id, task.id);
      const pending = entries.find((entry) => entry.status !== 'fixed');
      return {
        item,
        task,
        due: pending?.dueDate ?? nextMaintenanceDue(task, entries),
        ...(pending ? { pending } : {}),
        history: maintenanceHistory(entries),
      };
    }))
    .sort((a, b) => a.due.localeCompare(b.due) || a.item.name.localeCompare(b.item.name)), [items, repairs]);

  return (
    <div className="manager">
      <h3>Maintenance</h3>
      {error ? <p className="error" role="alert">Could not load maintenance history: {error}</p> : null}
      {rows.length === 0 ? (
        <p className="muted">No maintenance is scheduled. Add tasks to equipment in its item editor.</p>
      ) : (
        <ul className="flat-list maintenance-list">
          {rows.map(({ item, task, due, pending, history }) => {
            const label = dueLabel(due, today);
            const last = history[0];
            return (
              <li key={`${item.id}:${task.id}`}>
                <div className="repair-summary">
                  <span className="tree-name">
                    {item.name}
                    <span className={label.className}>{repairs === null ? 'Loading…' : label.text}</span>
                  </span>
                  <span className="maintenance-task">{task.name}</span>
                  <span className="muted small">
                    {formatInterval(task.every, task.unit)} · Next due {formatDay(due)}
                    {' · '}{formatLocationPath(getLocationPath(locations, item.locationId))}
                  </span>
                  <span className="muted small">
                    {pending
                      ? pending.status === 'in-progress' ? `In progress: ${pending.assignee}` : 'In the repair queue'
                      : last ? `Last done ${formatDay(garageDate(last.completedAt))}${last.assignee ? ` by ${last.assignee}` : ''}` : 'Not done yet'}
                  </span>
                  {history.length > 0 ? (
                    <details className="maintenance-history">
                      <summary>History ({history.length})</summary>
                      <ul>
                        {history.map((entry) => (
                          <li key={entry.id}>
                            {formatDay(garageDate(entry.completedAt))}
                            {entry.assignee ? ` · ${entry.assignee}` : ''}
                            {entry.note ? ` · ${entry.note}` : ''}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
                <span className="tree-actions">
                  <button type="button" onClick={() => onEditItem(item)}>Edit item</button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
