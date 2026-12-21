import { useEffect, useId, useRef, useState } from 'react';
import {
  addInterval,
  EQUIPMENT_STATUSES,
  garageDate,
  maintenanceEntries,
  MAINTENANCE_UNITS,
  MAX_MAINTENANCE_INSTRUCTIONS_LENGTH,
  MAX_MAINTENANCE_INTERVAL,
  MAX_MAINTENANCE_NAME_LENGTH,
  nextMaintenanceDue,
  STOCK_LEVELS,
  TRAINING_LEVELS,
  MAX_PHOTO_BYTES,
  PHOTO_MIME_TYPES,
  resolveLocationMap,
  type Category,
  type CreateItemInput,
  type Item,
  type ItemKind,
  type Location,
  type MaintenanceTask,
  type MaintenanceUnit,
  type Repair,
} from '@garage/shared';

import { createItem, fetchRepairs, updateItem, uploadPhoto } from '../api.js';
import { LocationPicker } from './LocationPicker.js';
import { CategoryPicker } from './CategoryPicker.js';
import { RoomMap } from './RoomMap.js';
import { UnsavedItemDialog, useItemDraftGuard } from './UnsavedItemChanges.js';
import { ItemPhoto } from './ItemPhoto.js';
import { ActionIcon } from './ActionIcon.js';

interface Props {
  item: Item | null;
  categories: Category[];
  locations: Location[];
  onSaved: () => void;
  onCancel: () => void;
}

/** Text fields are converted to a typed item on submit. */
interface FormState {
  name: string;
  /** Empty until chosen: new items must pick a kind. */
  kind: ItemKind | '';
  categoryIds: string[];
  locationId: string;
  description: string;
  photoUrl: string;
  tags: string;
  goodFor: string;
  notes: string;
  safetyNotes: string;
  status: string;
  quantity: string;
  trainingRequired: string;
  stockLevel: string;
  maintenance: TaskForm[];
}

/** A maintenance task as edited. Equipment only. */
interface TaskForm {
  id: string;
  name: string;
  every: string;
  unit: MaintenanceUnit;
  instructions: string;
  /** The next due date, as shown and edited. */
  due: string;
  /**
   * What `due` showed when the editor opened (or its automatic value for a new
   * task). Leaving it unchanged keeps `savedDue`, so a completion recorded while
   * the editor is open isn't undone by saving.
   */
  shownDue: string;
  /** The stored `dueDate`; null for a task that hasn't been saved yet. */
  savedDue: string | null;
}

const toTaskForms = (item: Item | null, repairs: Repair[] | null): TaskForm[] =>
  item?.kind === 'equipment'
    ? (item.maintenance ?? []).map((task) => {
      const shown = repairs ? nextMaintenanceDue(task, maintenanceEntries(repairs, item.id, task.id)) : task.dueDate;
      return {
        id: task.id,
        name: task.name,
        every: String(task.every),
        unit: task.unit,
        instructions: task.instructions,
        due: shown,
        shownDue: shown,
        savedDue: task.dueDate,
      };
    })
    : [];

const newTaskId = (): string => `mnt-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const UNIT_LABELS: Record<MaintenanceUnit, string> = { days: 'days', weeks: 'weeks', months: 'months' };

const toForm = (item: Item | null, categories: Category[], locations: Location[], repairs: Repair[] | null = null): FormState => ({
  name: item?.name ?? '',
  kind: item?.kind ?? '',
  categoryIds: item ? [...item.categoryIds].sort() : [],
  locationId: item?.locationId ?? locations[0]?.id ?? '',
  description: item?.description ?? '',
  photoUrl: item?.photoUrl ?? '',
  tags: item?.tags.join(', ') ?? '',
  goodFor: item?.goodFor.join(', ') ?? '',
  notes: item?.notes ?? '',
  safetyNotes: item?.safetyNotes ?? '',
  status: item?.kind === 'equipment' ? item.status : 'available',
  quantity: item?.kind === 'equipment' ? String(item.quantity) : '1',
  trainingRequired: item?.kind === 'equipment' ? item.trainingRequired : 'none',
  stockLevel: item?.kind === 'consumable' ? item.stockLevel : 'in-stock',
  maintenance: toTaskForms(item, repairs),
});

const splitList = (value: string): string[] =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

/** Optional text fields are omitted rather than sent as empty strings. */
const optional = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

export function ItemEditor({ item, categories, locations, onSaved, onCancel }: Props): JSX.Element {
  const [baseline, setBaseline] = useState<FormState>(() => toForm(item, categories, locations));
  const [form, setForm] = useState<FormState>(baseline);
  const [repairs, setRepairs] = useState<Repair[] | null>(null);
  const latest = useRef({ form, baseline });
  latest.current = { form, baseline };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const imageTitleId = useId();
  const imageHintId = useId();
  const maintenanceTitleId = useId();
  const upload = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const dirty = photoFile !== null || JSON.stringify(form) !== JSON.stringify(baseline);
  const { blocker, dirtyRef, markSaved } = useItemDraftGuard(dirty);
  const mapped = resolveLocationMap(locations, form.locationId);
  const rooms = locations.filter((location) => location.parentId === null && location.kind === 'room' && location.mapId);
  const [roomId, setRoomId] = useState(mapped?.room.id);
  const room = rooms.find((candidate) => candidate.id === roomId) ?? rooms[0];

  useEffect(() => {
    setRoomId(mapped?.room.id);
  }, [form.locationId, mapped?.room.id]);

  useEffect(() => {
    // Catalog refreshes must not overwrite a draft while the user is editing it.
    if (dirtyRef.current) return;
    const next = toForm(item, categories, locations, repairs);
    setForm(next);
    setBaseline(next);
    setError(null);
  }, [item, categories, locations, repairs, dirtyRef]);

  const hasMaintenance = item?.kind === 'equipment' && (item.maintenance?.length ?? 0) > 0;
  useEffect(() => {
    if (!hasMaintenance) return;
    let active = true;
    // Next due dates depend on completion history; until it loads, stored dates are shown.
    fetchRepairs()
      .then((loaded) => {
        if (!active) return;
        const { form: current, baseline: saved } = latest.current;
        if (JSON.stringify(current.maintenance) === JSON.stringify(saved.maintenance)) {
          const maintenance = toTaskForms(item, loaded);
          setForm((draft) => ({ ...draft, maintenance }));
          setBaseline((draft) => ({ ...draft, maintenance }));
        }
        setRepairs(loaded);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [item, hasMaintenance]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      upload.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!photoFile) {
      setPhotoPreview(null);
      return;
    }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photoFile]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]): void =>
    setForm((current) => ({ ...current, [key]: value }));

  const updateTask = (id: string, changes: Partial<TaskForm>): void => setForm((current) => ({
    ...current,
    maintenance: current.maintenance.map((task) => {
      if (task.id !== id) return task;
      const next = { ...task, ...changes };
      // A new task's due date follows its interval until someone picks a date.
      const every = Number(next.every);
      if (task.savedDue === null && task.due === task.shownDue && changes.due === undefined
        && Number.isInteger(every) && every >= 1 && every <= MAX_MAINTENANCE_INTERVAL) {
        next.due = next.shownDue = addInterval(garageDate(), every, next.unit);
      }
      return next;
    }),
  }));

  const addTask = (): void => {
    const due = addInterval(garageDate(), 1, 'months');
    set('maintenance', [...form.maintenance, {
      id: newTaskId(), name: '', every: '1', unit: 'months', instructions: '', due, shownDue: due, savedDue: null,
    }]);
  };

  const buildMaintenance = (): MaintenanceTask[] | null => {
    const tasks: MaintenanceTask[] = [];
    for (const task of form.maintenance) {
      const name = task.name.trim();
      const every = Number(task.every);
      if (!name) {
        setError('Name each maintenance task.');
        return null;
      }
      if (!Number.isInteger(every) || every < 1 || every > MAX_MAINTENANCE_INTERVAL) {
        setError(`Maintenance intervals must be a whole number from 1 to ${MAX_MAINTENANCE_INTERVAL}.`);
        return null;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(task.due)) {
        setError(`Choose when "${name}" is next due.`);
        return null;
      }
      tasks.push({
        id: task.id,
        name,
        every,
        unit: task.unit,
        instructions: task.instructions.trim(),
        dueDate: task.savedDue !== null && task.due === task.shownDue ? task.savedDue : task.due,
      });
    }
    return tasks;
  };

  const selectLocation = (locationId: string): void => {
    if (busy) return;
    set('locationId', locationId);
    setRoomId(resolveLocationMap(locations, locationId)?.room.id);
  };

  const buildInput = (): CreateItemInput | null => {
    const shared = {
      name: form.name.trim(),
      categoryIds: form.categoryIds,
      locationId: form.locationId,
      description: optional(form.description),
      photoUrl: optional(form.photoUrl),
      tags: splitList(form.tags),
      goodFor: splitList(form.goodFor),
      notes: optional(form.notes),
      safetyNotes: optional(form.safetyNotes),
    };

    if (!shared.name) {
      setError('Name is required.');
      return null;
    }
    if (!form.kind) {
      setError('Choose Equipment or Consumable.');
      return null;
    }
    if (!shared.categoryIds.length) {
      setError('Choose at least one category.');
      return null;
    }
    if (!shared.locationId) {
      setError('A location is required.');
      return null;
    }

    if (form.kind === 'equipment') {
      const quantity = Number(form.quantity);
      if (!Number.isInteger(quantity) || quantity < 1) {
        setError('Quantity must be a whole number of 1 or more.');
        return null;
      }
      const maintenance = buildMaintenance();
      if (!maintenance) return null;
      return {
        ...shared,
        kind: 'equipment',
        status: form.status as (typeof EQUIPMENT_STATUSES)[number],
        quantity,
        trainingRequired: form.trainingRequired as (typeof TRAINING_LEVELS)[number],
        ...(maintenance.length ? { maintenance } : {}),
      };
    }

    return {
      ...shared,
      kind: 'consumable',
      stockLevel: form.stockLevel as (typeof STOCK_LEVELS)[number],
    };
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    setError(null);
    const input = buildInput();
    if (!input) return;

    setBusy(true);
    const controller = new AbortController();
    upload.current = controller;
    try {
      let savedForm = form;
      if (photoFile) {
        const { photoUrl } = await uploadPhoto(photoFile, controller.signal);
        if (!mounted.current || controller.signal.aborted) return;
        input.photoUrl = photoUrl;
        savedForm = { ...form, photoUrl };
        // Retain a successful upload if the item write fails, so retrying does not upload twice.
        setForm(savedForm);
        setPhotoFile(null);
        if (photoInput.current) photoInput.current.value = '';
      }
      // Editing keeps the existing ID: IDs are permanent, and the assistant
      // grounds its recommendations on them (technical-spec.md §3.2).
      if (item) await updateItem({ ...input, id: item.id } as Item);
      else await createItem(input);
      if (!mounted.current) return;
      setBaseline(savedForm);
      markSaved();
      onSaved();
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not save the item.');
    } finally {
      if (upload.current === controller) upload.current = null;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <form
      className="editor"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3>{item ? `Edit ${item.name}` : 'New item'}</h3>
      <fieldset className="editor-fields" disabled={busy}>
        <label>
          Name
          <input value={form.name} onChange={(event) => set('name', event.target.value)} required />
        </label>

        <div className="field-row">
          <label>
            Kind
            <select
              value={form.kind}
              onChange={(event) => set('kind', event.target.value as ItemKind)}
              disabled={item !== null}
              required
            >
              {form.kind === '' ? <option value="" disabled>Choose…</option> : null}
              <option value="equipment">Equipment</option>
              <option value="consumable">Consumable</option>
            </select>
            {item ? <span className="hint">Kind can&apos;t change after creation.</span> : null}
          </label>

          <CategoryPicker
            categories={categories}
            selected={form.categoryIds}
            disabled={busy}
            onChange={(ids) => set('categoryIds', ids)}
          />
        </div>

        {form.kind === 'equipment' ? (
          <div className="field-row">
            <label>
              Status
              <select value={form.status} onChange={(event) => set('status', event.target.value)}>
                {EQUIPMENT_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Quantity
              <input
                type="number"
                min={1}
                value={form.quantity}
                onChange={(event) => set('quantity', event.target.value)}
              />
            </label>

            <label>
              Training required
              <select
                value={form.trainingRequired}
                onChange={(event) => set('trainingRequired', event.target.value)}
              >
                {TRAINING_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : form.kind === 'consumable' ? (
          <label>
            Stock level
            <select
              value={form.stockLevel}
              onChange={(event) => set('stockLevel', event.target.value)}
            >
              {STOCK_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
            <span className="hint">A coarse manual flag, never a count.</span>
          </label>
        ) : null}

        <label>
          Description
          <textarea
            rows={2}
            value={form.description}
            onChange={(event) => set('description', event.target.value)}
          />
        </label>

        <label>
          Tags / aliases <span className="hint">Comma separated. Alternate names people search for.</span>
          <input value={form.tags} onChange={(event) => set('tags', event.target.value)} />
        </label>

        <label>
          Good for <span className="hint">Comma separated. Project types — improves assistant matching.</span>
          <input value={form.goodFor} onChange={(event) => set('goodFor', event.target.value)} />
        </label>

        <label>
          Notes
          <textarea
            rows={2}
            value={form.notes}
            onChange={(event) => set('notes', event.target.value)}
          />
        </label>

        <label className="safety-field">
          Safety notes
          <textarea
            rows={3}
            value={form.safetyNotes}
            onChange={(event) => set('safetyNotes', event.target.value)}
          />
        </label>

        {form.kind === 'equipment' ? (
          <section className="editor-maintenance" aria-labelledby={maintenanceTitleId}>
            <h4 id={maintenanceTitleId}>Maintenance</h4>
            <p className="hint">
              Staff only. When a task comes due, it joins the repair queue and posts to Teams. After it&apos;s done,
              the next due date counts from the day it was done.
            </p>
            {form.maintenance.map((task, index) => {
              const label = task.name.trim() || `maintenance task ${index + 1}`;
              return (
                <fieldset key={task.id} className="maintenance-task-fields">
                  <legend className="visually-hidden">{`Maintenance task ${index + 1}`}</legend>
                  <div className="field-row">
                    <label>
                      Task
                      <input
                        value={task.name}
                        maxLength={MAX_MAINTENANCE_NAME_LENGTH}
                        placeholder="e.g. Replace blade"
                        onChange={(event) => updateTask(task.id, { name: event.target.value })}
                      />
                    </label>
                    <div className="maintenance-interval">
                      <span>Every</span>
                      <span className="maintenance-interval-inputs">
                        <input
                          type="number"
                          min={1}
                          max={MAX_MAINTENANCE_INTERVAL}
                          aria-label={`How often: ${label}`}
                          value={task.every}
                          onChange={(event) => updateTask(task.id, { every: event.target.value })}
                        />
                        <select
                          aria-label={`Interval unit: ${label}`}
                          value={task.unit}
                          onChange={(event) => updateTask(task.id, { unit: event.target.value as MaintenanceUnit })}
                        >
                          {MAINTENANCE_UNITS.map((unit) => <option key={unit} value={unit}>{UNIT_LABELS[unit]}</option>)}
                        </select>
                      </span>
                    </div>
                    <label>
                      Next due
                      <input
                        type="date"
                        value={task.due}
                        onChange={(event) => updateTask(task.id, { due: event.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remove ${label}`}
                      title="Remove task"
                      onClick={() => set('maintenance', form.maintenance.filter((candidate) => candidate.id !== task.id))}
                    >
                      <ActionIcon name="delete" />
                    </button>
                  </div>
                  <label>
                    Instructions <span className="hint">Optional. Included in the Teams post.</span>
                    <textarea
                      rows={2}
                      maxLength={MAX_MAINTENANCE_INSTRUCTIONS_LENGTH}
                      value={task.instructions}
                      onChange={(event) => updateTask(task.id, { instructions: event.target.value })}
                    />
                  </label>
                </fieldset>
              );
            })}
            <button type="button" className="secondary" onClick={addTask}>Add maintenance task</button>
          </section>
        ) : null}

      </fieldset>
      <fieldset className="editor-fields editor-location" disabled={busy}>
        <legend className="visually-hidden">Item image and location</legend>
        <section className="editor-image" aria-labelledby={imageTitleId}>
          <h4 id={imageTitleId}>Image</h4>
          <input
            ref={photoInput}
            type="file"
            hidden
            aria-label="Choose item image"
            accept={PHOTO_MIME_TYPES.join(',')}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (!PHOTO_MIME_TYPES.some((type) => type === file.type) || file.size === 0 || file.size > MAX_PHOTO_BYTES) {
                setError('Choose a nonempty JPEG, PNG, or WebP photo no larger than 10 MB.');
                event.target.value = '';
                return;
              }
              setError(null);
              setPhotoFile(file);
            }}
          />
          <div className="image-upload-area">
            <button
              type="button"
              className="image-upload"
              aria-label={photoPreview || form.photoUrl ? 'Replace image' : 'Upload image'}
              aria-describedby={imageHintId}
              onClick={() => photoInput.current?.click()}
            >
              {photoPreview || form.photoUrl
                ? <ItemPhoto src={photoPreview ?? form.photoUrl} name={form.name} />
                : <ActionIcon name="add" />}
            </button>
            {photoFile || form.photoUrl ? (
              <button
                type="button"
                className="icon-button image-clear"
                aria-label="Clear image"
                title="Clear image"
                onClick={() => {
                  setPhotoFile(null);
                  set('photoUrl', '');
                  if (photoInput.current) photoInput.current.value = '';
                }}
              >
                <ActionIcon name="cancel" />
              </button>
            ) : null}
          </div>
          <span id={imageHintId} className="hint">JPEG, PNG, or WebP, up to 10 MB. Uploaded when you save.</span>
        </section>
        <LocationPicker
          label="Location"
          showMapButton={false}
          locations={locations}
          value={form.locationId}
          disabled={busy}
          onSelect={selectLocation}
        />
        {room ? (
          <div>
            <nav className="tabs sub-tabs" aria-label="Item room maps">
              {rooms.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  className={candidate.id === room.id ? 'active' : ''}
                  aria-pressed={candidate.id === room.id}
                  disabled={busy}
                  onClick={() => setRoomId(candidate.id)}
                >{candidate.name}</button>
              ))}
            </nav>
            <RoomMap
              key={room.id}
              room={room}
              locations={locations}
              selectedLocationId={form.locationId}
              onSelect={selectLocation}
              caption="Click a shape to change the location. Changes are saved with the item."
            />
            {mapped?.room.id !== room.id ? (
              <p className="hint">
                {mapped
                  ? `The selected location is in ${mapped.room.name}. Switching room tabs does not move the item.`
                  : 'The selected location has no floor plan. Click a floor-plan shape to choose a new location.'}
              </p>
            ) : null}
          </div>
        ) : <p className="hint">No floor plan is available for this location. Use search to select another location.</p>}
      </fieldset>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <div className="editor-actions editor-footer">
        <button
          type="submit"
          className="icon-button"
          disabled={busy}
          aria-busy={busy}
          aria-label={item ? 'Save changes' : 'Create item'}
          title={busy ? 'Saving…' : item ? 'Save changes' : 'Create item'}
        >
          <ActionIcon name={item ? 'save' : 'add'} />
        </button>
        <button type="button" className="icon-button secondary" disabled={busy} aria-label="Cancel" title="Cancel" onClick={onCancel}>
          <ActionIcon name="cancel" />
        </button>
      </div>
      {blocker.state === 'blocked' ? (
        <UnsavedItemDialog busy={busy} onStay={blocker.reset} onLeave={blocker.proceed} />
      ) : null}
    </form>
  );
}
