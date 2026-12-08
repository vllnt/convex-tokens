/** Public TypeScript surface for the tokens client. */

import type { HashAlgo } from "../shared.js";

/** Result of minting a token. `token` is the raw secret — shown ONCE, never stored. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
export interface MintResult {
  /** The component-side id of the minted token record (use it with `getMetadata`). */
  id: string;
  /** The raw token. Hand it to the caller now; the component keeps only its hash. */
  token: string;
}

/**
 * Result of validating a raw token.
 *
 * Discriminated union on `valid`:
 * - `{ valid: true, resourceRef? }` — the token is live; `resourceRef` is the
 *   opaque host-owned reference the token was minted with, if any.
 * - `{ valid: false }` — the token is unknown, wrong-scope, revoked, or expired.
 *   The failed branch structurally cannot carry `resourceRef`.
 */
export type ValidateResult =
  { resourceRef?: string; valid: true } | { valid: false };

/**
 * Safe, leak-free metadata for one token — what a management UI may display.
 * NEVER includes `tokenHash`.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
export interface TokenMetadata {
  /** Creation timestamp (ms since epoch). */
  createdAt: number;
  /** Expiry timestamp (ms since epoch). */
  expiresAt: number;
  /** The component-side id of the token record. */
  id: string;
  /** The opaque host-owned reference, if the token carries one. */
  resourceRef?: string;
  /** Whether the token has been revoked. */
  revoked: boolean;
  /** The token's namespace. */
  scope: string;
}

/** Construction options for the {@link Tokens} client. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
export interface TokensOptions {
  /** Namespace applied when a call omits `scope`. Default `"global"`. */
  defaultScope?: string;
  /** Lifetime applied when `mint` omits `ttlMs`, in ms. Default 24h. */
  defaultTtlMs?: number;
  /**
   * Digest algorithm for hashing tokens. Fixed per mount — changing it
   * invalidates every existing hash. Default `"SHA-256"`.
   */
  hashAlgo?: HashAlgo;
  /** Ceiling a requested TTL is clamped to, in ms. Default 30d. */
  maxTtlMs?: number;
  /** Entropy of a generated raw token, in bytes. Default 24. */
  tokenBytes?: number;
}
