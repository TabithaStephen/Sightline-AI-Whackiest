import 'dotenv/config';

export type AiMode = 'live' | 'mock';

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const apiKey = process.env.ANTHROPIC_API_KEY?.trim() || '';
const requestedMode = (process.env.SIGHTLINE_AI_MODE ?? 'auto').trim().toLowerCase();

/**
 * AI mode resolution.
 *
 * The model id is read from the environment and never assumed to exist. If no
 * key is configured, or the operator forces mock, or a live call fails for any
 * reason at request time, AI-assisted endpoints fall back to deterministic
 * local output and report that honestly as "aiMode": "mock".
 *
 * P0 functionality never calls an LLM at all.
 */
const aiMode: AiMode = requestedMode === 'mock' ? 'mock' : apiKey ? 'live' : 'mock';

export const config = {
  port: int(process.env.PORT, 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',

  corsOrigins: (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),

  ai: {
    /** Configured mode at startup. A live call may still degrade per-request. */
    mode: aiMode,
    apiKey,
    /** Configurable; availability is never assumed. */
    model: process.env.SIGHTLINE_AI_MODEL?.trim() || 'claude-opus-5-5',
    effort: (process.env.SIGHTLINE_AI_EFFORT?.trim() || 'low') as
      | 'low'
      | 'medium'
      | 'high'
      | 'xhigh'
      | 'max',
    timeoutMs: int(process.env.SIGHTLINE_AI_TIMEOUT_MS, 12_000),
    maxTokens: 1024,
  },

  demoProfilePath: process.env.SIGHTLINE_DEMO_PROFILE?.trim() || '',
  previewTtlSeconds: int(process.env.SIGHTLINE_PREVIEW_TTL_SECONDS, 300),
} as const;

/** Standing guarantee echoed in preview and approval responses. */
export const SAFETY_NOTICE =
  'Sightline fills fields only. It never submits forms, makes payments, confirms bookings, ' +
  'or performs any irreversible action, and it never fills passwords, one-time passcodes, ' +
  'card numbers or security codes.';
