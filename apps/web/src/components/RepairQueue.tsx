import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatLocationPath, getLocationPath, REPAIR_STATUSES, type Item, type Location, type Repair, type RepairStatus } from '@garage/shared';

import { fetchRepairs, updateRepairStatus } from '../api.js';
import { PROBLEM_LABELS } from './RepairReport.js';

interface Props {
  items: Item[];
  locations: Location[];
  onEditItem: (item: Item) => void;
}

const STATUS_LABELS: Record<RepairStatus, string> = {
  open: 'Open',
  'in-progress': 'In progress',
  fixed: 'Fixed',
};

const ITEM_STATE_LABELS: Record<string, string> = {
  available: 'Available',
  'in-use': 'In use',
  'out-for-repair': 'Out for repair',
  'in-stock': 'In stock',
  low: 'Low',
  out: 'Out',
};

const itemState = (item: Item): string => {
  const state = item.kind === 'equipment' ? item.status : item.stockLevel;
  return ITEM_STATE_LABELS[state] ?? state;
};

/**
 * Problem reports from the kiosk: broken items, items people can't find, and
 * consumables running low. Volunteers are notified when a report arrives;
 * staff move it from open to fixed here. Reports never change the item, so
 * correcting it is a separate, deliberate edit.
 */
export function RepairQueue({ items, locations, onEditItem }: Props): JSX.Element {
  const [repairs, setRepairs] = useState<Repair[] | null>(null);
  const [params, setParams] = useSearchParams();
  const showFixed = params.get('fixed') === '1';
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    fetchRepairs()
      .then(setRepairs)
      .catch((cause: Error) => setError(cause.message));
  }, []);

  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const visible = (repairs ?? []).filter((repair) => showFixed || repair.status !== 'fixed');
  const activeCount = (repairs ?? []).filter((repair) => repair.status !== 'fixed').length;

  const changeStatus = async (repair: Repair, status: RepairStatus): Promise<void> => {
    setError(null);
    setPending((current) => new Set(current).add(repair.id));
    try {
      const updated = await updateRepairStatus(repair.id, status);
      setRepairs((current) => current?.map((candidate) => (candidate.id === updated.id ? updated : candidate)) ?? null);
    } catch (cause) {
      setError(`Could not update the repair: ${(cause as Error).message}`);
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(repair.id);
        return next;
      });
    }
  };

  return (
    <div className="manager">
      <h3>
        Repairs{' '}
        {activeCount > 0 ? <span className="badge">{activeCount} active</span> : <span className="muted">— all clear</span>}
      </h3>
      <p className="muted small">
        Problems reported from the kiosk: broken items, items people can&apos;t find, and supplies running low.
        Volunteers are notified of each new report. Reports don&apos;t change the item; edit it to correct its
        location, status, or stock.
      </p>

      <label className="inline-check">
        <input
          type="checkbox"
          checked={showFixed}
          onChange={(event) => {
            const checked = event.target.checked;
            setParams((current) => {
              const next = new URLSearchParams(current);
              if (checked) next.set('fixed', '1');
              else next.delete('fixed');
              return next;
            });
          }}
        />
        Show fixed
      </label>

      {error ? <p className="error" role="alert">{error}</p> : null}

      {repairs === null && !error ? <p className="muted" role="status">Loading repairs...</p> : null}
      {repairs !== null && visible.length === 0 ? <p className="muted">No repairs to show.</p> : null}
      {visible.length > 0 ? (
        <ul className="flat-list repair-list">
          {visible.map((repair) => {
            const item = itemsById.get(repair.itemId);
            const busy = pending.has(repair.id);
            return (
              <li key={repair.id} className={repair.status === 'fixed' ? 'resolved' : ''}>
                <div className="repair-summary">
                  <span className="tree-name">
                    {item?.name ?? repair.itemId}
                    <span className="kind">{PROBLEM_LABELS[repair.problem]}</span>
                    {repair.hazard ? <span className="kind kind-safety">Safety hazard</span> : null}
                  </span>
                  <span className="muted small">
                    Reported {new Date(repair.createdAt).toLocaleString()}
                    {item ? ` · ${formatLocationPath(getLocationPath(locations, item.locationId))}` : ''}
                    {item ? ` · Item: ${itemState(item)}` : ''}
                  </span>
                  {repair.description ? <p className="repair-description">{repair.description}</p> : null}
                </div>
                <span className="tree-actions">
                  <label className="visually-hidden" htmlFor={`repair-status-${repair.id}`}>Status</label>
                  <select
                    id={`repair-status-${repair.id}`}
                    value={repair.status}
                    disabled={busy}
                    onChange={(event) => void changeStatus(repair, event.target.value as RepairStatus)}
                  >
                    {REPAIR_STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
                  </select>
                  {item ? (
                    <button type="button" onClick={() => onEditItem(item)}>
                      Edit item
                    </button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
