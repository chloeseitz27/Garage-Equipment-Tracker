import { useState } from 'react';

import { updateSettings } from '../api.js';

interface Props {
  aiEnabled: boolean;
  onChanged: (aiEnabled: boolean) => void;
}

/** App-wide switches. Changes apply to every visitor, not just this browser. */
export function SettingsManager({ aiEnabled, onChanged }: Props): JSX.Element {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (enabled: boolean): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      const saved = await updateSettings({ aiEnabled: enabled });
      onChanged(saved.aiEnabled);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="manager">
      <h3>Settings</h3>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <label className="settings-toggle">
        <input
          type="checkbox"
          checked={aiEnabled}
          disabled={saving}
          onChange={(event) => void toggle(event.target.checked)}
        />
        {' '}AI features
      </label>
      <p className="muted small">
        Shows Ask and the Project Assistant on the Search page. When off, only inventory search is
        available, and the assistant API refuses requests. Applies to everyone.
      </p>
    </div>
  );
}
