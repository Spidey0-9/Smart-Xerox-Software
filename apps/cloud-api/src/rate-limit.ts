import type { RequestHandler } from 'express';
import { HttpError } from './errors.js';

/**
 * Fixed-window in-memory rate limiter (per process). Suitable for the
 * single-instance cloud API; for multi-instance deployments replace with
 * a shared store (Redis) — the interface is the middleware factory below.
 * This is a traffic-shaping/abuse control, not an authorization control.
 */
export function rateLimit(options: {
  limitPerMinute: number;
  keyPrefix: string;
  windowMs?: number;
}): RequestHandler {
  const windowMs = options.windowMs ?? 60_000;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  // Periodic cleanup so the map cannot grow unboundedly.
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, windowMs);
  cleanup.unref?.();

  return (req, _res, next) => {
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const key = `${options.keyPrefix}:${ip}`;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > options.limitPerMinute) {
      next(
        new HttpError(
          429,
          'RATE_LIMITED',
          'Too many requests. Please retry after a short pause.',
        ),
      );
      return;
    }
    next();
  };
}
