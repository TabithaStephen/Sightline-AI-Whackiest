import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The renderer only ever does `import type` from the vault contracts, so the
// alias is just for editors and tests; nothing from database/ ships in the bundle.
export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@sightline/vault/contracts': fileURLToPath(new URL('../database/src/contracts.ts', import.meta.url)),
    },
  },
  server: { port: 5173, strictPort: true }, // matches allowedOrigins in database/INTEGRATION.md
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
});
