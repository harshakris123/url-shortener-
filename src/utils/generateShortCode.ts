import { nanoid } from "nanoid";

/**
 * Generates a random short code using nanoid.
 *
 * Why nanoid?
 * - URL-safe alphabet (A-Za-z0-9_-) -> ~64 characters per position (base62-ish)
 * - 7 characters gives ~3.5 trillion possible combinations,
 *   which is more than enough to avoid collisions at scale
 *   (collision probability stays negligible until billions of URLs).
 *
 * Alternative approaches worth mentioning in an interview:
 * 1. Counter-based (auto-increment ID -> base62 encode)
 *    - Pros: no collisions, sequential
 *    - Cons: predictable, reveals total URL count, needs a
 *      centralized ID generator (or distributed ID service like Snowflake)
 * 2. Hash-based (MD5/SHA256 of long URL, take first N chars)
 *    - Pros: same input -> same short code (idempotent)
 *    - Cons: collisions possible, need a collision-resolution strategy
 */
export const generateShortCode = (length: number = 7): string => {
  return nanoid(length);
};
