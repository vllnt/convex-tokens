/** Shared constants + pure utilities used by both `client/` and `component/`. */

import { ConvexError } from "convex/values";

export const COMPONENT_NAME = "tokens";

/** Default namespace when the host does not scope a token. */
export const DEFAULT_SCOPE = "global";

/** Default token lifetime: 24 hours. */
export const DEFAULT_TTL_MS = 86_400_000;

/**
 * Floor for a clamped TTL: 1 minute. It applies unless the mount's `maxTtlMs`
 * is lower, in which case the ceiling wins and the token lives `maxTtlMs`.
 */
export const MIN_TTL_MS = 60_000;

/** Default ceiling for a clamped TTL: 30 days. */
export const DEFAULT_MAX_TTL_MS = 2_592_000_000;

/** Default entropy for a generated raw token, in bytes (48 hex chars). */
export const DEFAULT_TOKEN_BYTES = 24;

/** Default retention for a revoked token before the prune sweep drops it: 24 hours. */
export const DEFAULT_REVOKED_RETENTION_MS = 86_400_000;

/** Max rows a single prune mutation deletes before self-rescheduling. */
export const PRUNE_BATCH = 256;

/** Hard ceiling on the `limit` argument of `list` queries. */
export const LIST_LIMIT_MAX = 1000;

/**
 * Supported digest algorithms for {@link hashToken}. Fixed per mount — changing
 * it invalidates every existing hash, so a deployment picks one and keeps it.
 */
export type HashAlgo = "SHA-256" | "SHA-512";

/** Default digest algorithm. */
export const DEFAULT_HASH_ALGO: HashAlgo = "SHA-256";

/** Opaque host-supplied resource reference. Never assume its shape or source. */
export type ResourceRef = string;

/**
 * Hex digest of `raw` under `algo` (default SHA-256). The component stores only
 * this hash — the raw token is hashed by the client and never travels to or
 * rests in the component. Uses Web Crypto (`crypto.subtle`), a global in the
 * Convex runtime, edge-runtime and Node.js 20 or later.
 *
 * @param raw - The raw secret token to hash.
 * @param algo - Digest algorithm; fixed per mount. Default `"SHA-256"`.
 * @returns The lowercase hex digest.
 */
export async function hashToken(
  raw: string,
  algo: HashAlgo = DEFAULT_HASH_ALGO,
): Promise<string> {
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest(algo, bytes);
  return toHex(new Uint8Array(digest));
}

/** Lowercase hex, two characters per byte. */
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** Most bytes one `crypto.getRandomValues` call may fill (Web Crypto limit). */
const MAX_RANDOM_BYTES_PER_CALL = 65_536;

/**
 * Generate a cryptographically random raw token as a hex string of `bytes`
 * bytes (`2 * bytes` hex chars). Uses `crypto.getRandomValues` (a global).
 *
 * @param bytes - Entropy in bytes. Default {@link DEFAULT_TOKEN_BYTES}.
 * @returns The hex-encoded random token.
 * @throws ConvexError `INVALID_TOKEN_BYTES` when `bytes` is not an integer >= 1.
 */
export function generateToken(bytes = DEFAULT_TOKEN_BYTES): string {
  // `new Uint8Array(NaN)` and `(0)` are empty: that would mint the empty token.
  if (!Number.isInteger(bytes) || bytes < 1) {
    throw new ConvexError({
      code: "INVALID_TOKEN_BYTES",
      message: "tokenBytes must be an integer >= 1.",
    });
  }
  // Web Crypto fills at most 65 536 bytes per call (QuotaExceededError above).
  const chunks = Array.from(
    { length: Math.ceil(bytes / MAX_RANDOM_BYTES_PER_CALL) },
    (_, index) =>
      crypto.getRandomValues(
        new Uint8Array(
          Math.min(
            MAX_RANDOM_BYTES_PER_CALL,
            bytes - index * MAX_RANDOM_BYTES_PER_CALL,
          ),
        ),
      ),
  );
  return chunks.map((chunk) => toHex(chunk)).join("");
}

/** The limits {@link clampTtl} applies. */
export type TtlBounds = {
  /** Used when `ttlMs` is not finite. */
  fallbackMs: number;
  /** Upper bound. */
  maxMs: number;
  /** Lower bound (also the ultimate finite fallback). */
  minMs: number;
};

/**
 * Clamp `ttlMs` into `[minMs, maxMs]`. A non-finite `ttlMs` (NaN / Infinity)
 * falls back to `fallbackMs`; a non-finite `fallbackMs` falls back to `minMs`.
 * The result is finite whenever `maxMs > 0` (`mint` rejects any other
 * `maxTtlMs`), so a malformed request can never produce a non-finite
 * `expiresAt`. The result is >= `minMs` unless `maxMs` is lower: the ceiling wins.
 *
 * @param ttlMs - Requested lifetime in ms.
 * @param bounds - `minMs`, `maxMs` and `fallbackMs`; see {@link TtlBounds}.
 * @returns The clamped, finite TTL.
 */
export function clampTtl(ttlMs: number, bounds: TtlBounds): number {
  const { fallbackMs, maxMs, minMs } = bounds;
  const fallback = Number.isFinite(fallbackMs) ? fallbackMs : minMs;
  const ttl = Number.isFinite(ttlMs) ? ttlMs : fallback;
  return Math.min(maxMs, Math.max(minMs, ttl));
}
