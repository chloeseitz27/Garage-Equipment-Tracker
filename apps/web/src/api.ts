import type {
  AppSettings,
  CreateLocationInput,
  CatalogResponse,
  Category,
  CreateItemInput,
  CreateRepairInput,
  Item,
  Location,
  RecommendResponse,
  Repair,
  UpdateRepairInput,
} from '@garage/shared';

/** An HTTP error response from the API; `status` distinguishes auth failures from outages. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(body.error ?? `Request failed (${response.status})`, response.status);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
};

export const fetchCatalog = (): Promise<CatalogResponse> => request('/api/catalog', {
  cache: 'no-store',
  signal: AbortSignal.timeout(10_000),
});

/** Fired on `window` after this tab adds a repair or changes its status. */
export const REPAIRS_CHANGED_EVENT = 'garage-inventory:repairs-changed';
const announceRepairsChanged = <T,>(result: T): T => {
  window.dispatchEvent(new window.Event(REPAIRS_CHANGED_EVENT));
  return result;
};

export const createRepair = (input: CreateRepairInput): Promise<{ id: string }> =>
  request<{ id: string }>('/api/repairs', { method: 'POST', body: JSON.stringify(input) }).then(announceRepairsChanged);

export const recommend = (projectDescription: string, signal?: AbortSignal): Promise<RecommendResponse> =>
  request('/api/assistant/recommend', {
    method: 'POST',
    body: JSON.stringify({ projectDescription }),
    signal,
  });

export const getSession = (): Promise<{ staff: boolean }> => request('/api/auth/session');

export const fetchSettings = (): Promise<AppSettings> => request('/api/settings', {
  cache: 'no-store',
  signal: AbortSignal.timeout(10_000),
});

export const updateSettings = (settings: AppSettings): Promise<AppSettings> =>
  request('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });

export const login = (passphrase: string): Promise<{ staff: boolean }> =>
  request('/api/auth/login', { method: 'POST', body: JSON.stringify({ passphrase }), signal: AbortSignal.timeout(10_000) });

export const logout = (): Promise<{ staff: boolean }> =>
  request('/api/auth/logout', { method: 'POST' });

/* --- Staff writes. Every one of these is enforced server-side too. --- */

export const createItem = (input: CreateItemInput): Promise<Item> =>
  request('/api/items', { method: 'POST', body: JSON.stringify(input) });

export const uploadPhoto = (file: File, signal: AbortSignal): Promise<{ photoUrl: string }> =>
  request('/api/photos', {
    method: 'POST',
    headers: { 'content-type': file.type },
    body: file,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });

export const updateItem = (item: Item): Promise<Item> =>
  request(`/api/items/${encodeURIComponent(item.id)}`, {
    method: 'PUT',
    body: JSON.stringify(item),
  });

export const createItemsBulk = (
  items: CreateItemInput[],
): Promise<{ created: number; items: Item[] }> =>
  request('/api/items/bulk', { method: 'POST', body: JSON.stringify({ items }) });

export interface BulkChanges {
  locationId?: string;
  categoryIds?: string[];
  status?: string;
  stockLevel?: string;
}

export const bulkUpdateItems = (
  ids: string[],
  changes: BulkChanges,
): Promise<{ updated: number; items: Item[] }> =>
  request('/api/items/bulk-update', { method: 'POST', body: JSON.stringify({ ids, changes }) });

/** Moves items to or from the recycle bin. Never destroys anything. */
export const bulkRetireItems = (
  ids: string[],
  retired: boolean,
): Promise<{ updated: number; retired: boolean; items: Item[] }> =>
  request('/api/items/bulk-retire', { method: 'POST', body: JSON.stringify({ ids, retired }) });

export const createLocation = (input: CreateLocationInput): Promise<Location> =>
  request('/api/locations', { method: 'POST', body: JSON.stringify(input) });

export const updateLocation = (location: Location): Promise<Location> =>
  request(`/api/locations/${encodeURIComponent(location.id)}`, {
    method: 'PUT',
    body: JSON.stringify(location),
  });

export const deleteLocation = (id: string): Promise<void> =>
  request(`/api/locations/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const createCategory = (input: Omit<Category, 'id'>): Promise<Category> =>
  request('/api/categories', { method: 'POST', body: JSON.stringify(input) });

export const updateCategory = (category: Category): Promise<Category> =>
  request(`/api/categories/${encodeURIComponent(category.id)}`, {
    method: 'PUT',
    body: JSON.stringify(category),
  });

export const deleteCategory = (id: string): Promise<void> =>
  request(`/api/categories/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const fetchRepairs = (): Promise<Repair[]> => request('/api/repairs');

export const updateRepair = (id: string, update: UpdateRepairInput): Promise<Repair> =>
  request<Repair>(`/api/repairs/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(update),
  }).then(announceRepairsChanged);
