import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { Router } from 'express';

/**
 * Serves the built web app from the API's origin, so the hosted app is one
 * container with one URL and same-origin cookies. Returns null when there's no
 * build (local development, where Vite serves the app and proxies /api).
 *
 * Hashed assets are cached for a year; index.html is revalidated every time so a
 * deploy takes effect on the next load. Any other GET outside /api gets
 * index.html, letting the client router handle deep links like /manage/repairs.
 */
export function webAppRoutes(distDir: string): Router | null {
  const indexFile = join(distDir, 'index.html');
  if (!existsSync(indexFile)) return null;

  const router = Router();
  router.use(express.static(distDir, {
    index: false,
    setHeaders: (res, path) => {
      res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache');
    },
  }));
  router.get(/^(?!\/api(?:\/|$)).*/, (req, res, next) => {
    if (!req.accepts('html')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });
  return router;
}
