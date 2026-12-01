import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export type ErrorCode =
  | 'validation_error'
  | 'not_found'
  | 'preview_expired'
  | 'sensitive_field_violation'
  | 'profile_not_found'
  | 'ai_unavailable'
  | 'ai_upstream_error'
  | 'internal_error';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const notFound = (message: string) => new ApiError(404, 'not_found', message);

/** Central error handler. Produces a predictable JSON envelope, never a stack trace. */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({
      ok: false,
      error: { code: err.code, message: err.message, details: err.details ?? null },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Request body did not match the expected shape.',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }

  // Unexpected: log the message only. Request bodies may hold profile values.
  console.error('[sightline] unhandled error:', err instanceof Error ? err.message : 'unknown');
  res.status(500).json({
    ok: false,
    error: { code: 'internal_error', message: 'Something went wrong on the backend.', details: null },
  });
}
