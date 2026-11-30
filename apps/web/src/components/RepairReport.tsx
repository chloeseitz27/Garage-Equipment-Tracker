import { useId, useState } from 'react';
import { MAX_REPAIR_DESCRIPTION_LENGTH, REPAIR_PROBLEMS_BY_KIND, REPORTED_PROBLEMS, type ItemKind, type RepairProblem } from '@garage/shared';

import { createRepair } from '../api.js';

type ReportedProblem = (typeof REPORTED_PROBLEMS)[number];

export const PROBLEM_LABELS: Record<RepairProblem, string> = {
  broken: 'Broken',
  missing: "Can't find it",
  low: 'Running low',
  maintenance: 'Maintenance',
};

interface Props {
  itemId: string;
  itemName: string;
  kind: ItemKind;
}

/** Lets anyone at the kiosk report a problem with an item. Every report goes to the repair queue. */
export function RepairReport({ itemId, itemName, kind }: Props): JSX.Element {
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<ReportedProblem | null>(null);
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

  const broken = problem === 'broken';
  const ready = problem !== null && (!broken || description.trim() !== '');

  const reset = (): void => {
    setOpen(false);
    setProblem(null);
    setDescription('');
    setHazard(false);
    setError(null);
  };

  const submit = async (): Promise<void> => {
    if (busy || !ready || !problem) return;
    setBusy(true);
    setError(null);
    try {
      await createRepair({ itemId, problem, description: description.trim(), hazard: broken && hazard });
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
      <fieldset className="repair-problems" disabled={busy}>
        <legend>What&apos;s the problem?</legend>
        {REPAIR_PROBLEMS_BY_KIND[kind].map((option, index) => (
          <label key={option} className="inline-check">
            <input
              type="radio"
              name="repair-problem"
              value={option}
              checked={problem === option}
              autoFocus={index === 0}
              onChange={() => {
                setProblem(option);
                if (option !== 'broken') setHazard(false);
              }}
            />
            {PROBLEM_LABELS[option]}
          </label>
        ))}
      </fieldset>
      {problem ? (
        <>
          <label htmlFor={descriptionId}>{broken ? "What's wrong?" : 'Details (optional)'}</label>
          <textarea
            id={descriptionId}
            rows={3}
            required={broken}
            maxLength={MAX_REPAIR_DESCRIPTION_LENGTH}
            value={description}
            disabled={busy}
            onChange={(event) => setDescription(event.target.value)}
          />
          {broken ? (
            <label className="inline-check">
              <input type="checkbox" checked={hazard} disabled={busy} onChange={(event) => setHazard(event.target.checked)} />
              This is a safety hazard
            </label>
          ) : null}
        </>
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
      <div className="repair-report-actions">
        <button type="submit" disabled={busy || !ready}>{busy ? 'Sending...' : 'Send report'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={reset}>Cancel</button>
      </div>
    </form>
  );
}
