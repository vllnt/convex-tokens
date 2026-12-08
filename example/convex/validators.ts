import { v } from "convex/values";

export const mintResult = v.object({ id: v.string(), token: v.string() });
export const validateOut = v.union(
  v.object({ resourceRef: v.optional(v.string()), valid: v.literal(true) }),
  v.object({ valid: v.literal(false) }),
);
export const metadataOut = v.object({
  createdAt: v.number(),
  expiresAt: v.number(),
  id: v.string(),
  resourceRef: v.optional(v.string()),
  revoked: v.boolean(),
  scope: v.string(),
});
