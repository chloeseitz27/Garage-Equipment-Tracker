import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  formatLocationPath, getLocationPath, MAINTENANCE_ASSIGNEE_REQUIRED, MAX_REPAIR_ASSIGNEE_LENGTH, MAX_REPAIR_NOTE_LENGTH,
  REPAIR_ASSIGNEE_REQUIRED, REPAIR_STATUSES,
  type Item, type Location, type Repair, type RepairStatus, type UpdateRepairInput,
} from '@garage/shared';

import { fetchRepairs, updateRepair } from '../api.js';
import { PROBLEM_LABELS } from './RepairReport.js';

/** Staff share one sign-in, so the last name typed on this device pre-fills open repairs. */
export const REPAIR_NAME_KEY = 'garage-inventory:repair-name';
const readRememberedName = (): string => {
  try { return window.localStorage.getItem(REPAIR_NAME_KEY) ?? ''; } catch { return ''; }
};
const rememberName = (name: string): void => {
  try { window.localStorage.setItem(REPAIR_NAME_KEY, name); } catch { /* storage unavailable; nothing to pre-fill */ }
};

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

export const statusLabel = (repair: Pick<Repair, 'problem'>, status: RepairStatus): string =>
  repair.problem === 'maintenance' && status === 'fixed' ? 'Done' : STATUS_LABELS[status];

/** A YYYY-MM-DD calendar date, shown in the viewer's locale. */
export const formatDay = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString();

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
 * Problem reports from the kiosk (broken items, items people can't find, and
 * consumables running low) and maintenance that has come due. Volunteers are
 * notified when an entry arrives; staff move it from open to fixed or done
 * here, naming who's on it once it's in progress. Entries never change the
 * item, so correcting it is a separate, deliberate edit.
 */
export function RepairQueue({ items, locations, onEditItem }: Props): JSX.Element {
  const [repairs, setRepairs] = useState<Repair[] | null>(null);
  const [params, setParams] = useSearchParams();
  const showFixed = params.get('fixed') === '1';
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [noteDrafts, setNoteDrafts] = useState<Readonly<Record<string, string>>>({});
  const [needsName, setNeedsName] = useState<string | null>(null);
  const [rememberedName, setRememberedName] = useState(readRememberedName);
  const nameFields = useRef(new Map<string, HTMLInputElement>());

  useEffect(() => {
    fetchRepairs()
      .then(setRepairs)
      .catch((cause: Error) => setError(cause.message));
  }, []);

  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const visible = (repairs ?? []).filter((repair) => showFixed || repair.status !== 'fixed');
  const activeCount = (repairs ?? []).filter((repair) => repair.status !== 'fixed').length;

  const nameFor = (repair: Repair): string =>
    drafts[repair.id] ?? (repair.status === 'open' ? rememberedName : repair.assignee);
  const noteFor = (repair: Repair): string => noteDrafts[repair.id] ?? repair.note;
  const setDraft = (id: string, value: string | undefined): void => setDrafts((current) => {
    const { [id]: _previous, ...rest } = current;
    return value === undefined ? rest : { ...rest, [id]: value };
  });
  const setNoteDraft = (id: string, value: string | undefined): void => setNoteDrafts((current) => {
    const { [id]: _previous, ...rest } = current;
    return value === undefined ? rest : { ...rest, [id]: value };
  });
  const requireName = (repair: Repair, message = REPAIR_ASSIGNEE_REQUIRED): void => {
    setError(message);
    setNeedsName(repair.id);
    nameFields.current.get(repair.id)?.focus();
  };

  const save = async (repair: Repair, update: UpdateRepairInput): Promise<void> => {
    setError(null);
    setNeedsName(null);
    setPending((current) => new Set(current).add(repair.id));
    try {
      const updated = await updateRepair(repair.id, update);
      setRepairs((current) => current?.map((candidate) => (candidate.id === updated.id ? updated : candidate)) ?? null);
      setDraft(repair.id, undefined);
      setNoteDraft(repair.id, undefined);
      if (updated.assignee) {
        rememberName(updated.assignee);
        setRememberedName(updated.assignee);
      }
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

  const changeStatus = (repair: Repair, status: RepairStatus): void => {
    const name = nameFor(repair).trim();
    if (status === 'in-progress' && !name) {
      requireName(repair);
      return;
    }
    if (status === 'fixed' && repair.problem === 'maintenance' && !name) {
      requireName(repair, MAINTENANCE_ASSIGNEE_REQUIRED);
      return;
    }
    if (status === 'open' || !name) {
      void save(repair, { status });
      return;
    }
    const note = noteFor(repair).trim();
    void save(repair, status === 'fixed' && note !== repair.note ? { status, assignee: name, note } : { status, assignee: name });
  };

  /** Saves a changed note on a completed entry; until then it's sent with Done. */
  const commitNote = (repair: Repair): void => {
    if (repair.status !== 'fixed' || noteDrafts[repair.id] === undefined) return;
    const note = noteFor(repair).trim();
    if (note === repair.note) {
      setNoteDraft(repair.id, undefined);
      return;
    }
    void save(repair, { note });
  };

  /** Saves a changed name once a repair has someone on it; open repairs keep it as a draft. */
  const commitName = (repair: Repair): void => {
    if (repair.status === 'open' || drafts[repair.id] === undefined) return;
    const name = nameFor(repair).trim();
    if (name === repair.assignee) {
      setDraft(repair.id, undefined);
      return;
    }
    if (!name && (repair.status === 'in-progress' || repair.problem === 'maintenance')) {
      requireName(repair, repair.status === 'fixed' ? MAINTENANCE_ASSIGNEE_REQUIRED : REPAIR_ASSIGNEE_REQUIRED);
      return;
    }
    void save(repair, { assignee: name });
  };

  return (
    <div className="manager">
      <h3>
        Repairs{' '}
        {activeCount > 0 ? <span className="badge">{activeCount} active</span> : <span className="muted">— all clear</span>}
      </h3>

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
        Show fixed and done
      </label>

      {error ? <p className="error" role="alert">{error}</p> : null}

      {repairs === null && !error ? <p className="muted" role="status">Loading repairs...</p> : null}
      {repairs !== null && visible.length === 0 ? <p className="muted">No repairs to show.</p> : null}
      {visible.length > 0 ? (
        <ul className="flat-list repair-list">
          {visible.map((repair) => {
            const item = itemsById.get(repair.itemId);
            const busy = pending.has(repair.id);
            const maintenance = repair.problem === 'maintenance';
            const task = maintenance && item?.kind === 'equipment'
              ? item.maintenance?.find((candidate) => candidate.id === repair.maintenanceTaskId)
              : undefined;
            return (
              <li key={repair.id} className={repair.status === 'fixed' ? 'resolved' : ''}>
                <div className="repair-summary">
                  <span className="tree-name">
                    {item?.name ?? repair.itemId}
                    <span className="kind">{PROBLEM_LABELS[repair.problem]}</span>
                    {repair.hazard ? <span className="kind kind-safety">Safety hazard</span> : null}
                  </span>
                  <span className="muted small">
                    {maintenance && repair.dueDate
                      ? `Due ${formatDay(repair.dueDate)}`
                      : `Reported ${new Date(repair.createdAt).toLocaleString()}`}
                    {item ? ` · ${formatLocationPath(getLocationPath(locations, item.locationId))}` : ''}
                    {item ? ` · Item: ${itemState(item)}` : ''}
                  </span>
                  {repair.description ? <p className="repair-description">{repair.description}</p> : null}
                  {task?.instructions ? <p className="muted small repair-instructions">{task.instructions}</p> : null}
                  {!maintenance && repair.note ? <p className="muted small">Note: {repair.note}</p> : null}
                </div>
                <span className="tree-actions">
                  <label className="visually-hidden" htmlFor={`repair-name-${repair.id}`}>Who&apos;s on it</label>
                  <input
                    id={`repair-name-${repair.id}`}
                    ref={(node) => { if (node) nameFields.current.set(repair.id, node); else nameFields.current.delete(repair.id); }}
                    className="repair-assignee"
                    placeholder="Who's on it?"
                    maxLength={MAX_REPAIR_ASSIGNEE_LENGTH}
                    value={nameFor(repair)}
                    disabled={busy}
                    aria-invalid={needsName === repair.id || undefined}
                    onChange={(event) => {
                      setDraft(repair.id, event.target.value);
                      if (needsName === repair.id) setNeedsName(null);
                    }}
                    onBlur={() => commitName(repair)}
                    onKeyDown={(event) => { if (event.key === 'Enter') commitName(repair); }}
                  />
                  {maintenance ? (
                    <>
                      <label className="visually-hidden" htmlFor={`repair-note-${repair.id}`}>Note</label>
                      <input
                        id={`repair-note-${repair.id}`}
                        className="repair-note"
                        placeholder="Note (optional)"
                        maxLength={MAX_REPAIR_NOTE_LENGTH}
                        value={noteFor(repair)}
                        disabled={busy}
                        onChange={(event) => setNoteDraft(repair.id, event.target.value)}
                        onBlur={() => commitNote(repair)}
                        onKeyDown={(event) => { if (event.key === 'Enter') commitNote(repair); }}
                      />
                    </>
                  ) : null}
                  <label className="visually-hidden" htmlFor={`repair-status-${repair.id}`}>Status</label>
                  <select
                    id={`repair-status-${repair.id}`}
                    value={repair.status}
                    disabled={busy}
                    onChange={(event) => changeStatus(repair, event.target.value as RepairStatus)}
                  >
                    {REPAIR_STATUSES.map((status) => <option key={status} value={status}>{statusLabel(repair, status)}</option>)}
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
