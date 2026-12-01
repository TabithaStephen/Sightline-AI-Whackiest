import type { NextFunction, Request, Response } from 'express';

/**
 * Safe request logging.
 *
 * Logs the method, path, status and duration only. Request and response bodies
 * are never logged, because they can carry profile values and page content.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const started = Date.now();
  res.on('finish', () => {
    console.log(`[sightline] ${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms`);
  });
  next();
}
