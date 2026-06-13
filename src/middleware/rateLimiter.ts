import rateLimit from "express-rate-limit";

/**
 * Rate limiter for the URL shortening endpoint.
 *
 * This uses an in-memory store, which works for a single-server setup
 * and is enough to demo/explain the concept.
 *
 * Production note (talking point for interviews):
 * In a horizontally-scaled deployment (multiple server instances behind
 * a load balancer), an in-memory store means each instance tracks its
 * own counts -> a client could get (N x limit) requests across N servers.
 * The fix is to use a shared store like Redis
 * (via `rate-limit-redis`), so all instances share one counter:
 *
 *   import RedisStore from "rate-limit-redis";
 *   store: new RedisStore({ client: redisClient })
 */
export const createUrlLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000, // 1 minute
  max: Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 20, // 20 requests/min/IP
  standardHeaders: true, // return rate limit info in RateLimit-* headers
  legacyHeaders: false,
  message: {
    error: "Too many requests. Please try again after a minute.",
  },
});
