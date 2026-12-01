import { Router } from 'express';
import { config } from '../config.js';
import { getProfileProvider } from '../profile/provider.js';

export const healthRouter = Router();

/**
 * GET /api/health
 * Liveness plus the two things a teammate actually needs to know: whether AI is
 * live or mocked, and where profile data is coming from.
 */
healthRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    data: {
      service: 'sightline-backend',
      status: 'up',
      version: '0.1.0',
      uptimeSeconds: Math.round(process.uptime()),
      aiMode: config.ai.mode,
      aiModel: config.ai.mode === 'live' ? config.ai.model : null,
      profileSource: getProfileProvider().describe(),
      vaultIntegration: 'orchestrator (main-process); no HTTP endpoint returns profile values',
    },
    aiMode: config.ai.mode,
  });
});
