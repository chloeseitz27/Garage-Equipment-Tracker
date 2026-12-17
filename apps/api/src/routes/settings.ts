import { Router } from 'express';
import { updateAppSettingsSchema } from '@garage/shared';

import { requireStaff } from '../auth.js';
import { asyncHandler } from '../middleware.js';
import type { CatalogRepository } from '../repository/catalog-repository.js';

/** App-wide settings: anyone can read them, only staff can change them. */
export function settingsRoutes(repository: CatalogRepository): Router {
  const router = Router();

  router.get(
    '/settings',
    asyncHandler(async (_req, res) => {
      res.set('Cache-Control', 'no-store').json(await repository.getSettings());
    }),
  );

  router.put(
    '/settings',
    requireStaff,
    asyncHandler(async (req, res) => {
      const parsed = updateAppSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings', details: parsed.error.issues });
        return;
      }
      const settings = { ...(await repository.getSettings()), ...parsed.data };
      await repository.saveSettings(settings);
      res.set('Cache-Control', 'no-store').json(settings);
    }),
  );

  return router;
}
