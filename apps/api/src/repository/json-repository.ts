import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  categoriesFileSchema,
  findCatalogProblems,
  itemsFileSchema,
  locationsFileSchema,
  repairsFileSchema,
  applyRepairUpdate,
  appSettingsSchema,
  type AppSettings,
  type Category,
  type CreateItemInput,
  type Item,
  type Location,
  type Repair,
  type UpdateRepairInput,
} from '@garage/shared';

import { RepairUpdateError, type CatalogRepository, type NewRepair } from './catalog-repository.js';

/**
 * JSON files on disk, held in memory and rewritten on change.
 *
 * Honest limitations, accepted for the demo (technical-spec.md §4.1): no
 * concurrency control, full-file rewrites, no transactions. Writes go through
 * write-temp-then-rename so a crash mid-write can't truncate a file (§4.3).
 */
export class JsonCatalogRepository implements CatalogRepository {
  private items: Item[] = [];
  private locations: Location[] = [];
  private categories: Category[] = [];
  private repairs: Repair[] = [];
  private settings: AppSettings = appSettingsSchema.parse({});

  constructor(private readonly dataDir: string) {}

  async load(): Promise<void> {
    this.items = itemsFileSchema.parse(await this.readJson('items.json'));
    this.locations = locationsFileSchema.parse(await this.readJson('locations.json'));
    this.categories = categoriesFileSchema.parse(await this.readJson('categories.json'));
    // Runtime directories created before repair reports existed have no repairs.json yet.
    // A leftover flags.json from the retired flag queue is ignored.
    this.repairs = repairsFileSchema.parse(await this.readJson('repairs.json', []));
    this.settings = appSettingsSchema.parse(await this.readJson('settings.json', {}));

    const problems = findCatalogProblems({
      items: this.items,
      locations: this.locations,
      categories: this.categories,
      repairs: this.repairs,
    });

    if (problems.length > 0) {
      throw new Error(
        `Catalog data in ${this.dataDir} is inconsistent:\n  - ${problems.join('\n  - ')}`,
      );
    }
  }

  async getItems(): Promise<Item[]> {
    return [...this.items];
  }

  async getItem(id: string): Promise<Item | null> {
    return this.items.find((item) => item.id === id) ?? null;
  }

  async createItem(input: CreateItemInput): Promise<Item> {
    const item = { ...input, id: this.nextId('itm', input.name, this.items) } as Item;
    this.items.push(item);
    await this.persist('items.json', this.items);
    return item;
  }

  async createItems(inputs: CreateItemInput[]): Promise<Item[]> {
    // IDs are allocated against a growing list so two identically named rows in
    // the same batch can't collide, then the batch lands in a single write.
    const created = inputs.map((input) => {
      const item = { ...input, id: this.nextId('itm', input.name, this.items) } as Item;
      this.items.push(item);
      return item;
    });

    await this.persist('items.json', this.items);
    return created;
  }

  async saveItem(item: Item): Promise<void> {
    const index = this.items.findIndex((existing) => existing.id === item.id);
    if (index === -1) throw new Error(`Unknown item: ${item.id}`);
    this.items[index] = item;
    await this.persist('items.json', this.items);
  }

  async saveItems(items: Item[]): Promise<void> {
    for (const item of items) {
      const index = this.items.findIndex((existing) => existing.id === item.id);
      if (index === -1) throw new Error(`Unknown item: ${item.id}`);
      this.items[index] = item;
    }
    // One rewrite for the whole batch, so a bulk edit can't half-apply.
    await this.persist('items.json', this.items);
  }

  async getLocations(): Promise<Location[]> {
    return [...this.locations];
  }

  async createLocation(input: Omit<Location, 'id'>, migrationId?: string): Promise<Location> {
    const location: Location = { ...input, id: migrationId ?? this.nextId('loc', input.name, this.locations) };
    if (this.locations.some((existing) => existing.id === location.id)) throw new Error(`Location already exists: ${location.id}`);
    const next = [...this.locations, location];
    await this.persist('locations.json', next);
    this.locations = next;
    return location;
  }

  async saveLocation(location: Location): Promise<void> {
    const index = this.locations.findIndex((existing) => existing.id === location.id);
    if (index === -1) throw new Error(`Unknown location: ${location.id}`);
    this.locations[index] = location;
    await this.persist('locations.json', this.locations);
  }

  async deleteLocation(id: string): Promise<void> {
    this.locations = this.locations.filter((location) => location.id !== id);
    await this.persist('locations.json', this.locations);
  }

  async saveLocations(locations: Location[]): Promise<void> {
    const updates = new Map(locations.map((location) => [location.id, location]));
    for (const id of updates.keys()) {
      if (!this.locations.some((location) => location.id === id)) throw new Error(`Unknown location: ${id}`);
    }
    const next = this.locations.map((location) => updates.get(location.id) ?? location);
    await this.persist('locations.json', next);
    this.locations = next;
  }

  async getCategories(): Promise<Category[]> {
    return [...this.categories];
  }

  async createCategory(input: Omit<Category, 'id'>): Promise<Category> {
    const category: Category = { ...input, id: this.nextId('cat', input.name, this.categories) };
    this.categories.push(category);
    await this.persist('categories.json', this.categories);
    return category;
  }

  async saveCategory(category: Category): Promise<void> {
    const index = this.categories.findIndex((existing) => existing.id === category.id);
    if (index === -1) throw new Error(`Unknown category: ${category.id}`);
    this.categories[index] = category;
    await this.persist('categories.json', this.categories);
  }

  async deleteCategory(id: string): Promise<void> {
    this.categories = this.categories.filter((category) => category.id !== id);
    await this.persist('categories.json', this.categories);
  }

  async getRepairs(): Promise<Repair[]> {
    return [...this.repairs];
  }

  async addRepair(input: NewRepair): Promise<Repair> {
    const now = new Date().toISOString();
    const repair: Repair = {
      ...input,
      id: `rep-${randomBytes(6).toString('hex')}`,
      status: 'open',
      assignee: '',
      note: '',
      createdAt: now,
      updatedAt: now,
    };
    const next = [...this.repairs, repair];
    await this.persist('repairs.json', next);
    this.repairs = next;
    return repair;
  }

  async setRepairNotifiedAt(id: string, notifiedAt: string): Promise<void> {
    const next = this.repairs.map((candidate) => (candidate.id === id ? { ...candidate, notifiedAt } : candidate));
    await this.persist('repairs.json', next);
    this.repairs = next;
  }

  async updateRepair(id: string, update: UpdateRepairInput): Promise<Repair | null> {
    const index = this.repairs.findIndex((candidate) => candidate.id === id);
    if (index === -1) return null;
    const current = this.repairs[index]!;
    const result = applyRepairUpdate(current, update);
    if ('error' in result) throw new RepairUpdateError(result.error);
    const repair: Repair = { ...current, ...result, updatedAt: new Date().toISOString() };
    const next = this.repairs.map((candidate, position) => (position === index ? repair : candidate));
    await this.persist('repairs.json', next);
    this.repairs = next;
    return repair;
  }

  async getSettings(): Promise<AppSettings> {
    return { ...this.settings };
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    const next = appSettingsSchema.parse(settings);
    await this.persist('settings.json', next);
    this.settings = next;
  }

  private async readJson(fileName: string, missing?: unknown): Promise<unknown> {
    try {
      return JSON.parse(await readFile(join(this.dataDir, fileName), 'utf8'));
    } catch (error) {
      if (missing !== undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') return missing;
      throw error;
    }
  }

  /** Write to a temp file in the same directory, then rename over the target (§4.3). */
  private async persist(fileName: string, data: unknown): Promise<void> {
    const target = join(this.dataDir, fileName);
    const temp = `${target}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(temp, target);
  }

  /**
   * IDs are stable and never reused, including after retirement
   * (technical-spec.md §3.2) — a reused ID means an assistant recommendation
   * can resolve to the wrong physical object.
   */
  private nextId(prefix: string, name: string, existing: Array<{ id: string }>): string {
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40) || 'item';

    const taken = new Set(existing.map((record) => record.id));
    let candidate = `${prefix}-${slug}`;
    while (taken.has(candidate)) {
      candidate = `${prefix}-${slug}-${randomBytes(2).toString('hex')}`;
    }
    return candidate;
  }
}
