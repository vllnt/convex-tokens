import { ConvexError, v } from "convex/values";

import { LIST_LIMIT_MAX } from "../shared.js";

import type { Doc } from "./_generated/dataModel.js";
import { query } from "./_generated/server.js";
import { tokenMetadata, validateResult } from "./validators.js";

type TokenRow = Doc<"tokens">;

/** `resourceRef` as an optional key: present only when the row has one. */
function refOf(row: TokenRow): { resourceRef?: string } {
  return row.resourceRef === undefined ? {} : { resourceRef: row.resourceRef };
}

/** Project a row to its safe metadata, never `tokenHash`. */
function toMetadata(row: TokenRow) {
  return {
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    id: row._id,
    ...refOf(row),
    revoked: row.revoked,
    scope: row.scope,
  };
}

/**
 * Check a token by its hash. Reads the current time from `Date.now()` INSIDE
 * the handler — there is no client-supplied `now`, so an expired token cannot be
 * revived by passing a stale timestamp. Returns `{ valid: false }` for unknown,
 * wrong-scope, revoked, or expired tokens.
 */
export const validate = query({
  args: { scope: v.string(), tokenHash: v.string() },
  handler: async (ctx, args) => {
    const now = Date.now();
    const row = await ctx.db
      .query("tokens")
      .withIndex("by_hash", (q) => q.eq("tokenHash", args.tokenHash))
      .unique();
    if (row?.scope !== args.scope || row.revoked || row.expiresAt <= now) {
      return { valid: false };
    }
    return { ...refOf(row), valid: true as const };
  },
  returns: validateResult,
});

/**
 * List token METADATA for a management surface, projecting only non-secret
 * lifecycle fields — NEVER `tokenHash`. Filters by `scope` and optional
 * `resourceRef` via the `by_scope_resource` index (a bounded lookup, not a
 * table scan). Returns up to `limit` (default 100, ceiling {@link LIST_LIMIT_MAX})
 * rows. An integer `limit` above the ceiling is clamped without error; `limit: 0`
 * returns an empty array; NaN, `Infinity`, fractions and negative values throw
 * `INVALID_LIMIT`.
 */
export const list = query({
  args: {
    limit: v.optional(v.number()),
    resourceRef: v.optional(v.string()),
    scope: v.string(),
  },
  handler: async (ctx, args) => {
    const requested = args.limit ?? 100;
    if (!Number.isInteger(requested) || requested < 0) {
      throw new ConvexError({
        code: "INVALID_LIMIT",
        message: "limit must be a non-negative integer.",
      });
    }
    const limit = Math.min(requested, LIST_LIMIT_MAX);
    const rows = await ctx.db
      .query("tokens")
      .withIndex("by_scope_resource", (q) =>
        args.resourceRef === undefined
          ? q.eq("scope", args.scope)
          : q.eq("scope", args.scope).eq("resourceRef", args.resourceRef),
      )
      .take(limit);
    return rows.map((row) => toMetadata(row));
  },
  returns: v.array(tokenMetadata),
});

/**
 * Fetch the safe METADATA of a single token by its component id — no
 * `tokenHash`. Returns `null` if no such row.
 */
export const getMetadata = query({
  args: { id: v.id("tokens") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get("tokens", args.id);
    if (row === null) {
      return null;
    }
    return toMetadata(row);
  },
  returns: v.union(tokenMetadata, v.null()),
});
