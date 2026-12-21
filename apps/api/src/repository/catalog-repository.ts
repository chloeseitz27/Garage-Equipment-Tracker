import type { AppSettings, Category, CreateItemInput, Item, Location, Repair, UpdateRepairInput } from '@garage/shared';

/** A repair update that breaks a rule, such as In progress without a name. */
export class RepairUpdateError extends Error {}

/** What callers supply for a new queue entry; the repository owns id, status, and timestamps. */
export type NewRepair = Pick<Repair, 'itemId' | 'problem' | 'description' | 'hazard'>
  & Partial<Pick<Repair, 'maintenanceTaskId' | 'dueDate'>>;

/**
 * Everything above this interface — routes, search, the assistant's grounding
 * layer — goes through it. Storage access stays behind the interface.
 *
 * JSON supports local development; Cosmos and its cache use the same contract.
 */
export interface CatalogRepository {
  getItems(): Promise<Item[]>;
  getItem(id: string): Promise<Item | null>;
  createItem(item: CreateItemInput): Promise<Item>;
  /** Creates a batch in one write, so a partial shelf can't be left half-committed. */
  createItems(items: CreateItemInput[]): Promise<Item[]>;
  saveItem(item: Item): Promise<void>;
  /** Saves a batch in one write, so a bulk edit can't half-apply. */
  saveItems(items: Item[]): Promise<void>;

  getLocations(): Promise<Location[]>;
  createLocation(location: Omit<Location, 'id'>, migrationId?: string): Promise<Location>;
  saveLocation(location: Location): Promise<void>;
  /** Saves all locations atomically; a failed batch leaves every location unchanged. */
  saveLocations(locations: Location[]): Promise<void>;
  deleteLocation(id: string): Promise<void>;

  getCategories(): Promise<Category[]>;
  createCategory(category: Omit<Category, 'id'>): Promise<Category>;
  saveCategory(category: Category): Promise<void>;
  deleteCategory(id: string): Promise<void>;

  getRepairs(): Promise<Repair[]>;
  addRepair(repair: NewRepair): Promise<Repair>;
  /**
   * Applies `applyRepairUpdate` to the stored repair. Returns null when it doesn't
   * exist and throws RepairUpdateError when the update isn't allowed.
   */
  updateRepair(id: string, update: UpdateRepairInput): Promise<Repair | null>;
  /** Records when volunteers were last posted about an entry (maintenance reminders). */
  setRepairNotifiedAt(id: string, notifiedAt: string): Promise<void>;

  /** App-wide settings; defaults when none have been saved. */
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
}
