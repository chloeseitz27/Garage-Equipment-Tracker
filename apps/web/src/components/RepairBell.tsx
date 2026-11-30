import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchRepairs, REPAIRS_CHANGED_EVENT } from '../api.js';
import { ActionIcon } from './ActionIcon.js';

const POLL_MS = 60_000;

/** Header link to the repair queue, counting repairs that aren't fixed yet. */
export function RepairBell(): JSX.Element {
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    let revision = 0;
    let disposed = false;
    const load = (): void => {
      const current = ++revision;
      fetchRepairs()
        .then((repairs) => {
          if (disposed || current !== revision) return;
          setActive(repairs.filter((repair) => repair.status !== 'fixed').length);
        })
        // Keep the last known count; the queue itself reports load errors.
        .catch(() => undefined);
    };
    const poll = (): void => { if (!document.hidden) load(); };
    load();
    const timer = window.setInterval(poll, POLL_MS);
    window.addEventListener('focus', load);
    window.addEventListener(REPAIRS_CHANGED_EVENT, load);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
      window.removeEventListener(REPAIRS_CHANGED_EVENT, load);
    };
  }, []);

  const label = active === null ? 'Repair queue'
    : active === 0 ? 'Repair queue: none active'
      : `Repair queue: ${active} active`;
  return (
    <Link to="/manage/repairs" className="icon-button repair-bell" aria-label={label} title={label}>
      <ActionIcon name="bell" />
      {active ? <span className="repair-bell-count" aria-hidden="true">{active > 99 ? '99+' : active}</span> : null}
    </Link>
  );
}
