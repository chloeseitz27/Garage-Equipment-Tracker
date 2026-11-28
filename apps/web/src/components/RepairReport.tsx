import { useId, useState } from 'react';
import { MAX_REPAIR_DESCRIPTION_LENGTH } from '@garage/shared';

import { createRepair } from '../api.js';

/** Lets anyone at the kiosk describe a problem with a piece of equipment. */
export function RepairReport({ itemId, itemName }: { itemId: string; itemName: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [hazard, setHazard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const descriptionId = useId();

  if (sent) return <p className="muted" role="status">Thanks. Volunteers have been notified.</p>;
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)}>Report a problem</button>;
  }

  const submit = async (): Promise<void> => {
    if (busy || !description.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createRepair({ itemId, description: description.trim(), hazard });
      setSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send the report.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="repair-report"
      aria-label={`Report a problem with ${itemName}`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={descriptionId}>What&apos;s wrong?</label>
      <textarea
        id={descriptionId}
        rows={3}
        required
        maxLength={MAX_REPAIR_DESCRIPTION_LENGTH}
        value={description}
        disabled={busy}
        autoFocus
        onChange={(event) => setDescription(event.target.value)}
      />
      <label className="inline-check">
        <input type="checkbox" checked={hazard} disabled={busy} onChange={(event) => setHazard(event.target.checked)} />
        This is a safety hazard
      </label>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <div className="repair-report-actions">
        <button type="submit" disabled={busy || !description.trim()}>{busy ? 'Sending...' : 'Send report'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => {
          setOpen(false);
          setDescription('');
          setHazard(false);
          setError(null);
        }}>Cancel</button>
      </div>
    </form>
  );
}
