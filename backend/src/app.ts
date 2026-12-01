import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { requestLogger } from './middleware/logging.js';
import { errorHandler, ApiError } from './middleware/errors.js';
import { setProfileProvider } from './profile/provider.js';
import { MemoryProfileProvider } from './profile/memoryProvider.js';
import { healthRouter } from './routes/health.js';
import { formRouter } from './routes/form.js';
import { vaultRouter } from './routes/vault.js';
import { profileRouter } from './routes/profile.js';

/**
 * Builds the Express app.
 *
 * Exported separately from the server bootstrap so tests can exercise every
 * endpoint without binding a port.
 */
export function createApp(): express.Express {
  // Register the demo profile provider. The database developer replaces this
  // single call with their on-device vault implementation.
  setProfileProvider(new MemoryProfileProvider());

  const app = express();

  app.use(
    cors({
      origin(origin, callback) {
        // No origin: curl, server-to-server, or the Electron overlay itself.
        if (!origin) return callback(null, true);
        if (config.corsOrigins.includes(origin)) return callback(null, true);
        // Any localhost port is allowed in development, for the overlay and
        // the browser bridge, which pick ports dynamically.
        if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(requestLogger);

  app.use('/api', healthRouter);
  app.use('/api', formRouter);
  app.use('/api', vaultRouter);
  app.use('/api', profileRouter);

  app.use((req, _res, next) => {
    next(new ApiError(404, 'not_found', `No such endpoint: ${req.method} ${req.path}`));
  });

  app.use(errorHandler);

  return app;
}
