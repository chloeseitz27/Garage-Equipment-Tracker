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
export const LOCATION_KINDS = ['room', 'station', 'desk', 'table', 'workbench', 'cabinet', 'shelf', 'drawer', 'bin', 'zone'] as const;
export const SURFACE_KINDS = ['table', 'station', 'desk', 'workbench', 'cabinet'] as const;
export const STORAGE_KINDS = ['drawer', 'bin', 'shelf'] as const;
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
 * queue. Reports never change the item; staff decide what to change.
 */
export const REPAIR_STATUSES = ['open', 'in-progress', 'fixed'] as const;
export const REPAIR_PROBLEMS = ['broken', 'missing', 'low'] as const;
export const MAX_REPAIR_DESCRIPTION_LENGTH = 1000;
export const MAX_REPAIR_ASSIGNEE_LENGTH = 80;
export const repairStatusSchema = z.enum(REPAIR_STATUSES);
export const repairProblemSchema = z.enum(REPAIR_PROBLEMS);

/** Problems that can be reported for each kind of item. */
export const REPAIR_PROBLEMS_BY_KIND = {
  equipment: ['broken', 'missing'],
  consumable: ['missing', 'low'],
} as const satisfies Record<(typeof ITEM_KINDS)[number], ReadonlyArray<(typeof REPAIR_PROBLEMS)[number]>>;

export const repairSchema = z.object({
  id: idSchema,
  itemId: idSchema,
  /**
   * Not named `type`: Cosmos uses `type` as the partition key on every document.
   * Reports created before problem types existed were all broken-equipment reports.
   */
  problem: repairProblemSchema.default('broken'),
  description: z.string().max(MAX_REPAIR_DESCRIPTION_LENGTH).default(''),
  hazard: z.boolean(),
  status: repairStatusSchema,
  /** Who's working on it (in progress) or fixed it. Staff share a sign-in, so it's typed. */
  assignee: z.string().max(MAX_REPAIR_ASSIGNEE_LENGTH).default(''),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/**
 * Payload accepted from an anonymous client on POST /api/repairs. Details are
 * required only for broken items, and only broken items can be safety hazards.
 */
export const createRepairSchema = z.object({
  itemId: idSchema,
  problem: repairProblemSchema,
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
}).refine((update) => update.status !== undefined || update.assignee !== undefined, 'Nothing to update');

export const REPAIR_ASSIGNEE_REQUIRED = "Enter who's on it before moving a repair to In progress";

/**
 * The status and name a repair ends up with after a staff update. Moving back
 * to Open clears the name; In progress always needs one; Fixed keeps it as
 * the person who fixed it. Returns an error message when the update isn't allowed.
 */
export function applyRepairUpdate(
  current: { status: (typeof REPAIR_STATUSES)[number]; assignee: string },
  update: z.infer<typeof updateRepairSchema>,
): { status: (typeof REPAIR_STATUSES)[number]; assignee: string } | { error: string } {
  const status = update.status ?? current.status;
  if (status === 'open') return { status, assignee: '' };
  const assignee = update.assignee ?? current.assignee;
  if (status === 'in-progress' && !assignee) return { error: REPAIR_ASSIGNEE_REQUIRED };
  return { status, assignee };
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

/** Shape of each JSON file under data/ — one array per file, easy to diff by hand. */
export const itemsFileSchema = z.array(itemSchema);
export const locationsFileSchema = z.array(locationSchema);
export const categoriesFileSchema = z.array(categorySchema);
export const repairsFileSchema = z.array(repairSchema);
