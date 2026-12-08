import { Tokens } from "../../src/client";

import { components } from "./_generated/api";

/**
 * Host-app wrappers. The host owns auth: resolve identity here, then pass an
 * opaque `resourceRef` (and optional `scope`) into the tokens client.
 */
export const tokens = new Tokens(components.tokens);

/** A second client with non-default options — exercises the client's option branches. */
export const shortTokens = new Tokens(components.tokens, {
  defaultScope: "tenant",
  defaultTtlMs: 1000, // below MIN_TTL_MS → clamps up
  maxTtlMs: 120_000,
  tokenBytes: 16,
});

/** A third client pinned to SHA-512 — exercises the `hashAlgo` config point. */
export const sha512Tokens = new Tokens(components.tokens, {
  defaultScope: "algo",
  hashAlgo: "SHA-512",
});
