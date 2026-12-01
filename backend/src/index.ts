import { config } from './config.js';
import { createApp } from './app.js';

const app = createApp();

const server = app.listen(config.port, () => {
  console.log(`[sightline] backend listening on http://localhost:${config.port}`);
  console.log(`[sightline] AI mode: ${config.ai.mode}${config.ai.mode === 'live' ? ` (model: ${config.ai.model})` : ' (no API key configured — deterministic fallback output)'}`);
  console.log('[sightline] Sightline fills fields only. It never submits, pays or confirms.');
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`[sightline] ${signal} received, shutting down.`);
    server.close(() => process.exit(0));
  });
}
