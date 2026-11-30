import { Router } from 'express';
import {
  assignLocationIdentities,
  createRepairSchema,
  getLocationPath,
  isRetired,
  REPAIR_PROBLEMS_BY_KIND,
  updateRepairSchema,
} from '@garage/shared';

import { requireStaff } from '../auth.js';
import { asyncHandler, rateLimit } from '../middleware.js';
import { composeRepairNotification, type RepairNotifier } from '../notifications.js';
import { RepairUpdateError, type CatalogRepository } from '../repository/catalog-repository.js';

/**
 * Problem reports: the only write path for anonymous users. Anyone can report
 * an item as broken, missing, or (for consumables) running low; volunteers are
 * notified, and staff track each report in the repair queue. Reports never
 * change the item: staff decide what to change.
 */
export function repairRoutes(
  repository: CatalogRepository,
  notifier: RepairNotifier,
  options: { appUrl?: string },
): Router {
  const router = Router();

  router.post(
    '/repairs',
    // Every report notifies volunteers, so cap how fast one client can send them.
    rateLimit({ windowMs: 10 * 60_000, max: 10 }),
    asyncHandler(async (req, res) => {
      const parsed = createRepairSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid repair report' });
        return;
      }

      const item = await repository.getItem(parsed.data.itemId);
      if (!item || isRetired(item)) {
        res.status(404).json({ error: 'Item not found' });
        return;
      }
      if (!(REPAIR_PROBLEMS_BY_KIND[item.kind] as readonly string[]).includes(parsed.data.problem)) {
        res.status(400).json({
          error: item.kind === 'equipment'
            ? 'Equipment can be reported as broken or missing'
            : 'Consumables can be reported as missing or running low',
        });
        return;
      }

      const repair = await repository.addRepair(parsed.data);

      // The report is already saved; a delivery failure must not lose it or fail the kiosk.
      try {
        const locations = assignLocationIdentities(await repository.getLocations());
        await notifier.send(composeRepairNotification({
          repair,
          item,
          locationPath: getLocationPath(locations, item.locationId),
          ...options,
        }));
      } catch (error) {
        console.error(`[repairs] Could not notify volunteers about ${repair.id} via ${notifier.name}:`, error);
      }

      res.status(201).json({ id: repair.id });
    }),
  );

  router.get(
    '/repairs',
    requireStaff,
    asyncHandler(async (_req, res) => {
      const repairs = await repository.getRepairs();
      res.set('Cache-Control', 'no-store').json(repairs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    }),
  );

  router.patch(
    '/repairs/:id',
    requireStaff,
    asyncHandler(async (req, res) => {
      const parsed = updateRepairSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid repair update', details: parsed.error.issues });
        return;
      }

      let repair;
      try {
        repair = await repository.updateRepair(req.params.id ?? '', parsed.data);
      } catch (error) {
        if (!(error instanceof RepairUpdateError)) throw error;
        res.status(400).json({ error: error.message });
        return;
      }
      if (!repair) {
        res.status(404).json({ error: 'Repair not found' });
        return;
      }
      res.json(repair);
    }),
  );

  return router;
}
