import { v } from "convex/values";

import { components } from "./_generated/api";
import { mutation } from "./_generated/server";
import { sha512Tokens, shortTokens, tokens } from "./shared";
import { mintResult } from "./validators";

export const mint = mutation({
  args: {
    resourceRef: v.optional(v.string()),
    scope: v.optional(v.string()),
    ttlMs: v.optional(v.number()),
  },
  handler: (ctx, a) => tokens.mint(ctx, a),
  returns: mintResult,
});

export const revoke = mutation({
  args: { scope: v.optional(v.string()), token: v.string() },
  handler: (ctx, a) => tokens.revoke(ctx, a.token, a.scope),
  returns: v.boolean(),
});

export const prune = mutation({
  args: { before: v.optional(v.number()) },
  handler: (ctx, a) => tokens.prune(ctx, a.before),
  returns: v.number(),
});

export const mintShort = mutation({
  args: { resourceRef: v.optional(v.string()) },
  handler: (ctx, a) => shortTokens.mint(ctx, a),
  returns: mintResult,
});

export const revokeShort = mutation({
  args: { token: v.string() },
  handler: (ctx, a) => shortTokens.revoke(ctx, a.token),
  returns: v.boolean(),
});

export const pruneDefault = mutation({
  args: {},
  handler: (ctx) => tokens.prune(ctx),
  returns: v.number(),
});

export const mintSha512 = mutation({
  args: { resourceRef: v.optional(v.string()) },
  handler: (ctx, a) => sha512Tokens.mint(ctx, a),
  returns: mintResult,
});

export const mintDirect = mutation({
  args: {
    defaultTtlMs: v.optional(v.number()),
    maxTtlMs: v.optional(v.number()),
    scope: v.optional(v.string()),
    tokenHash: v.string(),
    ttlMs: v.optional(v.number()),
  },
  handler: (ctx, a) =>
    ctx.runMutation(components.tokens.mutations.mint, {
      defaultTtlMs: a.defaultTtlMs ?? 86_400_000,
      maxTtlMs: a.maxTtlMs ?? 2_592_000_000,
      scope: a.scope ?? "global",
      tokenHash: a.tokenHash,
      ttlMs: a.ttlMs ?? 86_400_000,
    }),
  returns: v.string(),
});
