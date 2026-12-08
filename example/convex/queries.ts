import { v } from "convex/values";

import { query } from "./_generated/server";
import { sha512Tokens, shortTokens, tokens } from "./shared";
import { metadataOut, validateOut } from "./validators";

export const validate = query({
  args: { scope: v.optional(v.string()), token: v.string() },
  handler: (ctx, a) => tokens.validate(ctx, a.token, a.scope),
  returns: validateOut,
});

export const list = query({
  args: {
    limit: v.optional(v.number()),
    resourceRef: v.optional(v.string()),
    scope: v.optional(v.string()),
  },
  handler: (ctx, a) => tokens.list(ctx, a),
  returns: v.array(metadataOut),
});

export const getMetadata = query({
  args: { id: v.string() },
  handler: (ctx, a) => tokens.getMetadata(ctx, a.id),
  returns: v.union(metadataOut, v.null()),
});

/** Tenant-scoped, short-TTL variants — exercise the second client's options. */

export const validateShort = query({
  args: { token: v.string() },
  handler: (ctx, a) => shortTokens.validate(ctx, a.token),
  returns: validateOut,
});

/** SHA-512 variants — mint and validate must round-trip under the alternate algo. */

export const validateSha512 = query({
  args: { token: v.string() },
  handler: (ctx, a) => sha512Tokens.validate(ctx, a.token),
  returns: validateOut,
});

/**
 * Test harness: call the component's `mint` mutation DIRECTLY with a caller-
 * supplied `tokenHash` string — bypassing the client's `hashToken` helper.
 *
 * This is intentionally NOT a pattern hosts should use in production; it exists
 * only to exercise the server-side hash guard (Fix 1 in the security review).
 */
