import { z } from 'zod';
import { ROOM_MAP_IDS } from './room-maps.js';

/**
 * Schemas are the source of truth for the data model; the TypeScript types in
 * `types.ts` are inferred from them. Defining the model once means the client,
 * the server, and the seed validator cannot drift apart — which matters because
 * the assistant's grounding layer depends on item IDs and location IDs being
 * exactly right (technical-spec.md §2, §3).
 */

export const ITEM_KINDS = ['equipment', 'consumable'] as const;
/**
 * Operational state of a piece of equipment. Retirement is deliberately NOT a
 * status: it applies to consumables too, so it lives on the shared `retiredAt`
 * field instead of being duplicated per kind.
 */
export const EQUIPMENT_STATUSES = ['available', 'in-use', 'out-for-repair'] as const;
export const STOCK_LEVELS = ['in-stock', 'low', 'out'] as const;
export const TRAINING_LEVELS = ['none', 'orientation', 'supervised', 'certified'] as const;
export const LOCATION_KINDS = ['room', 'station', 'desk', 'table', 'workbench', 'cabinet', 'shelf', 'drawer', 'bin', 'ground', 'zone'] as const;
export const SURFACE_KINDS = ['table', 'station', 'desk', 'workbench', 'cabinet'] as const;
export const STORAGE_KINDS = ['drawer', 'bin', 'shelf', 'ground'] as const;
export const isStationKind = (kind: typeof LOCATION_KINDS[number]): boolean => kind === 'station' || kind === 'zone';

export const itemKindSchema = z.enum(ITEM_KINDS);
export const equipmentStatusSchema = z.enum(EQUIPMENT_STATUSES);
export const stockLevelSchema = z.enum(STOCK_LEVELS);
export const trainingLevelSchema = z.enum(TRAINING_LEVELS);
export const locationKindSchema = z.enum(LOCATION_KINDS);

const idSchema = z.string().min(1);

const categoryIdsSchema = z
  .array(idSchema.refine((id) => id.trim().length > 0, 'Category ids must not be blank'))
  .min(1, 'At least one category is required')
  .refine((ids) => new Set(ids).size === ids.length, 'Category ids must be unique');

/** Read legacy records/payloads without dropping any canonical assignments. */
const migrateCategoryIds = (input: unknown, ctx: z.RefinementCtx): unknown => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  const record = input as Record<string, unknown>;
  if (!Object.hasOwn(record, 'categoryId')) return input;
  if (!Object.hasOwn(record, 'categoryIds')) {
    return { ...record, categoryIds: [record.categoryId] };
  }
  if (!Array.isArray(record.categoryIds) || !record.categoryIds.includes(record.categoryId)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['categoryIds'],
      message: 'Legacy categoryId conflicts with categoryIds',
    });
  }
  return input;
};

/** A calendar date (YYYY-MM-DD) in the Garage's time zone. */
export const isoDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'Use a real calendar date');

export const MAINTENANCE_UNITS = ['days', 'weeks', 'months'] as const;
export const MAX_MAINTENANCE_INTERVAL = 999;
export const MAX_MAINTENANCE_NAME_LENGTH = 80;
export const MAX_MAINTENANCE_INSTRUCTIONS_LENGTH = 1000;

/**
 * A recurring job on a piece of equipment. When it comes due, an entry joins
 * the repair queue. The next due date is derived, never stored: it's `dueDate`
 * until the task is first done, then one interval after the latest completion,
 * unless staff set `dueDate` to a later day (`nextMaintenanceDue`).
 */
export const maintenanceTaskSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1, 'Name each maintenance task')
    .max(MAX_MAINTENANCE_NAME_LENGTH, `Keep maintenance task names under ${MAX_MAINTENANCE_NAME_LENGTH} characters`),
  every: z.number().int().min(1, 'Maintenance intervals must be at least 1')
    .max(MAX_MAINTENANCE_INTERVAL, `Maintenance intervals can't exceed ${MAX_MAINTENANCE_INTERVAL}`),
  unit: z.enum(MAINTENANCE_UNITS),
  instructions: z.string()
    .max(MAX_MAINTENANCE_INSTRUCTIONS_LENGTH, `Keep instructions under ${MAX_MAINTENANCE_INSTRUCTIONS_LENGTH} characters`)
    .default(''),
  /** The first due date, or a later date staff chose to postpone to. */
  dueDate: isoDateSchema,
});

const maintenanceTasksSchema = z.array(maintenanceTaskSchema)
  .refine((tasks) => new Set(tasks.map((task) => task.id)).size === tasks.length, 'Maintenance task ids must be unique');

const itemBaseShape = {
  id: idSchema,
  name: z.string().min(1),
  categoryIds: categoryIdsSchema,
  locationId: idSchema,
  description: z.string().optional(),
  photoUrl: z.string().optional(),
  tags: z.array(z.string()).default([]),
  goodFor: z.array(z.string()).default([]),
  notes: z.string().optional(),
  /** Verbatim only. Never model-generated (chatbot-spec.md §5). */
  safetyNotes: z.string().optional(),
  /**
   * ISO timestamp set when the item is retired; absent means live.
   *
   * Retirement is a state, never a delete — the record and its id survive
   * because the assistant grounds recommendations on ids (technical-spec.md
   * §3.2). Retired items leave search and assistant results and appear only in
   * the staff recycle bin, where they can be restored.
   */
  retiredAt: z.string().optional(),
};

export const equipmentSchema = z.object({
  ...itemBaseShape,
  kind: z.literal('equipment'),
  status: equipmentStatusSchema,
  quantity: z.number().int().positive(),
  trainingRequired: trainingLevelSchema,
  /** Staff-only scheduled maintenance; stripped from visitor catalogs. */
  maintenance: maintenanceTasksSchema.optional(),
});

export const consumableSchema = z.object({
  ...itemBaseShape,
  kind: z.literal('consumable'),
  /** Coarse manual flag, never a count (product-spec.md §5.1). */
  stockLevel: stockLevelSchema,
});

export const itemSchema = z.preprocess(
  migrateCategoryIds,
  z.discriminatedUnion('kind', [equipmentSchema, consumableSchema]),
);

export const locationSchema = z.object({
  id: idSchema,
  name: z.string().min(1),
  parentId: idSchema.nullable(),
  kind: locationKindSchema,
  staffOnly: z.boolean().optional(),
  letter: z.string().regex(/^[A-Z]+$/).optional(),
  number: z.number().int().positive().safe().optional(),
  mapId: z.enum(ROOM_MAP_IDS).optional(),
});

export const categorySchema = z.object({
  id: idSchema,
  name: z.string().min(1),
});

/**
 * Problem reports: anyone can report a broken item, one they can't find, or a
 * consumable running low, and staff track each one to completion in the repair
 * queue. Due maintenance joins the same queue as `problem: 'maintenance'`.
 * Entries never change the item; staff decide what to change.
 */
export const REPAIR_STATUSES = ['open', 'in-progress', 'fixed'] as const;
export const REPAIR_PROBLEMS = ['broken', 'missing', 'low', 'maintenance'] as const;
/** Problems people can report; maintenance entries come only from schedules. */
export const REPORTED_PROBLEMS = ['broken', 'missing', 'low'] as const;
export const MAX_REPAIR_DESCRIPTION_LENGTH = 1000;
export const MAX_REPAIR_ASSIGNEE_LENGTH = 80;
export const MAX_REPAIR_NOTE_LENGTH = 1000;
export const repairStatusSchema = z.enum(REPAIR_STATUSES);
export const repairProblemSchema = z.enum(REPAIR_PROBLEMS);

/** Problems that can be reported for each kind of item. */
export const REPAIR_PROBLEMS_BY_KIND = {
  equipment: ['broken', 'missing'],
  consumable: ['missing', 'low'],
} as const satisfies Record<(typeof ITEM_KINDS)[number], ReadonlyArray<(typeof REPORTED_PROBLEMS)[number]>>;

export const repairSchema = z.object({
  id: idSchema,
  itemId: idSchema,
  /**
   * Not named `type`: Cosmos uses `type` as the partition key on every document.
   * Reports created before problem types existed were all broken-equipment reports.
   */
  problem: repairProblemSchema.default('broken'),
  /** The reporter's details, or the task name for maintenance. */
  description: z.string().max(MAX_REPAIR_DESCRIPTION_LENGTH).default(''),
  hazard: z.boolean(),
  status: repairStatusSchema,
  /** Who's working on it (in progress) or fixed it. Staff share a sign-in, so it's typed. */
  assignee: z.string().max(MAX_REPAIR_ASSIGNEE_LENGTH).default(''),
  /** Optional note from whoever completed it. */
  note: z.string().max(MAX_REPAIR_NOTE_LENGTH).default(''),
  /** Set when the entry is marked fixed or done; cleared if it's reopened. */
  completedAt: z.string().optional(),
  /** Maintenance only: the task on the item, and the date it came due. */
  maintenanceTaskId: idSchema.optional(),
  dueDate: isoDateSchema.optional(),
  /** Maintenance only: when volunteers were last posted about it in Teams. */
  notifiedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/**
 * Payload accepted from an anonymous client on POST /api/repairs. Details are
 * required only for broken items, and only broken items can be safety hazards.
 */
export const createRepairSchema = z.object({
  itemId: idSchema,
  problem: z.enum(REPORTED_PROBLEMS),
  description: z.string().trim()
    .max(MAX_REPAIR_DESCRIPTION_LENGTH, `Keep the description under ${MAX_REPAIR_DESCRIPTION_LENGTH} characters`)
    .default(''),
  hazard: z.boolean().default(false),
}).superRefine((report, ctx) => {
  if (report.problem === 'broken' && !report.description) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['description'], message: 'Describe the problem' });
  }
  if (report.problem !== 'broken' && report.hazard) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hazard'], message: 'Only broken items can be reported as safety hazards' });
  }
});

export const updateRepairSchema = z.object({
  status: repairStatusSchema.optional(),
  assignee: z.string().trim()
    .max(MAX_REPAIR_ASSIGNEE_LENGTH, `Keep the name under ${MAX_REPAIR_ASSIGNEE_LENGTH} characters`)
    .optional(),
  note: z.string().trim()
    .max(MAX_REPAIR_NOTE_LENGTH, `Keep the note under ${MAX_REPAIR_NOTE_LENGTH} characters`)
    .optional(),
}).refine(
  (update) => update.status !== undefined || update.assignee !== undefined || update.note !== undefined,
  'Nothing to update',
);

export const REPAIR_ASSIGNEE_REQUIRED = "Enter who's on it before moving a repair to In progress";
export const MAINTENANCE_ASSIGNEE_REQUIRED = 'Enter who did the maintenance before marking it Done';

interface RepairProgress {
  problem?: (typeof REPAIR_PROBLEMS)[number];
  status: (typeof REPAIR_STATUSES)[number];
  assignee: string;
  note: string;
  completedAt?: string;
}

/**
 * The progress a repair ends up with after a staff update. Moving back to Open
 * clears the name, note, and completion time; In progress always needs a name,
 * and so does Done for maintenance; Fixed keeps the name as the person who
 * fixed it and records when. Returns an error message when the update isn't allowed.
 */
export function applyRepairUpdate(
  current: RepairProgress,
  update: z.infer<typeof updateRepairSchema>,
  now: string = new Date().toISOString(),
): (Omit<RepairProgress, 'completedAt' | 'problem'> & { completedAt: string | undefined }) | { error: string } {
  const status = update.status ?? current.status;
  if (status === 'open') return { status, assignee: '', note: '', completedAt: undefined };
  const assignee = update.assignee ?? current.assignee;
  if (status === 'in-progress' && !assignee) return { error: REPAIR_ASSIGNEE_REQUIRED };
  if (status === 'fixed' && current.problem === 'maintenance' && !assignee) return { error: MAINTENANCE_ASSIGNEE_REQUIRED };
  const note = update.note ?? current.note;
  if (status === 'in-progress') return { status, assignee, note, completedAt: undefined };
  return { status, assignee, note, completedAt: current.status === 'fixed' ? current.completedAt ?? now : now };
}

/** Staff item writes. The server owns `id` on create (technical-spec.md §3.2). */
export const createItemSchema = z.preprocess(
  migrateCategoryIds,
  z.discriminatedUnion('kind', [
    equipmentSchema.omit({ id: true }),
    consumableSchema.omit({ id: true }),
  ]),
);

export const updateItemSchema = itemSchema;

export const createLocationSchema = locationSchema.omit({ id: true, letter: true, number: true }).extend({
  name: z.string().optional(),
});
export const createCategorySchema = categorySchema.omit({ id: true });

export const updateLocationSchema = locationSchema;
export const updateCategorySchema = categorySchema;

export const LOCATION_WRITE_BATCH_LIMIT = 100;

/**
 * Bulk item creation (product-spec.md §6.5). Cataloging a shelf one modal at a
 * time is the fastest way to abandon this project, so staff can commit a whole
 * batch in one write.
 *
 * Capped at 100 because that's the Cosmos transactional-batch limit — keeping
 * the batch inside one transaction is what makes the route's all-or-nothing
 * promise true at the storage layer rather than only during validation.
 */
export const bulkCreateItemsSchema = z.object({
  items: z.array(createItemSchema).min(1).max(100),
});

/**
 * Bulk edits to existing items (product-spec.md §6.5 — moving a shelf's worth
 * of items should not be one modal at a time).
 *
 * Capped at 100 to match the Cosmos transactional-batch limit, so the whole
 * selection lands or none of it does.
 */
export const bulkUpdateItemsSchema = z.object({
  ids: z.array(idSchema).min(1).max(100),
  changes: z.preprocess(
    migrateCategoryIds,
    z
      .object({
        locationId: idSchema.optional(),
        categoryIds: categoryIdsSchema.optional(),
        status: equipmentStatusSchema.optional(),
        stockLevel: stockLevelSchema.optional(),
      })
      .refine((changes) => Object.values(changes).some((value) => value !== undefined), {
        message: 'At least one change is required',
      }),
  ),
});

/** Moves items to or from the recycle bin. Never destroys anything. */
export const bulkRetireItemsSchema = z.object({
  ids: z.array(idSchema).min(1).max(100),
  retired: z.boolean(),
});

export const loginSchema = z.object({
  passphrase: z.string().min(1),
});

export const recommendRequestSchema = z.object({
  projectDescription: z.string().min(1).max(1000),
});

/**
 * App-wide settings staff can change at runtime. Missing fields fall back to
 * their defaults, so stores written before a setting existed still load.
 */
export const appSettingsSchema = z.object({
  /** AI features on the web pages, such as the Project Assistant's Ask. */
  aiEnabled: z.boolean().default(true),
});
export const updateAppSettingsSchema = z.object({
  aiEnabled: z.boolean(),
}).strict();

/** Shape of each JSON file under data/ — one array per file, easy to diff by hand. */
export const itemsFileSchema = z.array(itemSchema);
export const locationsFileSchema = z.array(locationSchema);
export const categoriesFileSchema = z.array(categorySchema);
export const repairsFileSchema = z.array(repairSchema);
