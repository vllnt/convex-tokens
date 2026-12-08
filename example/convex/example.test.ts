import { ConvexError } from "convex/values";
import { convexTest } from "convex-test";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { Tokens } from "../../src/client";
import { register } from "../../src/test";

import { api, components } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t);
  return t;
}

describe("tokens — mint / validate", () => {
  test("mint then validate is valid, carrying resourceRef (happy path)", async () => {
    const t = setup();
    const { id, token } = await t.mutation(api.mutations.mint, {
      resourceRef: "user_1",
    });
    expect(token).toMatch(/^[0-9a-f]+$/);
    expect(id).toBeTruthy();
    expect(await t.query(api.queries.validate, { token })).toEqual({
      resourceRef: "user_1",
      valid: true,
    });
  });

  test("mint without a resourceRef validates with no ref", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {});
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: true,
    });
  });

  test("an unknown / wrong token is invalid", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, { resourceRef: "u" });
    expect(await t.query(api.queries.validate, { token: "deadbeef" })).toEqual({
      valid: false,
    });
  });

  test("validating under the wrong scope is invalid (adversarial)", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "g1",
      scope: "siteA",
    });
    expect(
      await t.query(api.queries.validate, { scope: "siteA", token }),
    ).toEqual({ resourceRef: "g1", valid: true });
    expect(
      await t.query(api.queries.validate, { scope: "siteB", token }),
    ).toEqual({ valid: false });
  });
});

describe("tokens — server-sourced expiry (SECURITY)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("an expired token fails through the real client.validate — no `now` override exists", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "u",
      ttlMs: 60_000, // clamps to MIN_TTL_MS = 60s
    });
    // still valid at mint time
    expect(await t.query(api.queries.validate, { token })).toEqual({
      resourceRef: "u",
      valid: true,
    });
    // advance the server clock past expiry — validate reads Date.now() itself
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
  });

  test("a NaN ttlMs falls back to a finite default expiry (cannot mint a non-expiring token)", async () => {
    const t = setup();
    const { id, token } = await t.mutation(api.mutations.mint, {
      resourceRef: "n",
      ttlMs: Number.NaN,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the token has no row");
    // expiresAt is finite and the default TTL (24h) ahead of mint
    expect(Number.isFinite(meta.expiresAt)).toBe(true);
    expect(meta.expiresAt - meta.createdAt).toBe(86_400_000);
    // and it still validates now, then expires once the clock passes it
    expect(await t.query(api.queries.validate, { token })).toEqual({
      resourceRef: "n",
      valid: true,
    });
    vi.setSystemTime(meta.expiresAt + 1);
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
  });

  test("an Infinity ttlMs is also clamped to a finite default expiry", async () => {
    const t = setup();
    const { id } = await t.mutation(api.mutations.mint, {
      ttlMs: Number.POSITIVE_INFINITY,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the token has no row");
    expect(meta.expiresAt - meta.createdAt).toBe(86_400_000);
  });

  test("a huge ttlMs is clamped down to maxTtlMs (30d)", async () => {
    const t = setup();
    const { id } = await t.mutation(api.mutations.mint, {
      ttlMs: 10 * 365 * 86_400_000,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the token has no row");
    expect(meta.expiresAt - meta.createdAt).toBe(2_592_000_000);
  });
});

describe("tokens — revoke", () => {
  test("revoking a minted token makes it invalid; revoke returns true", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "x",
    });
    expect(await t.mutation(api.mutations.revoke, { token })).toBe(true);
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
  });

  test("revoking an unknown token returns false", async () => {
    const t = setup();
    expect(await t.mutation(api.mutations.revoke, { token: "nope" })).toBe(
      false,
    );
  });

  test("revoking under the wrong scope returns false (adversarial)", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "g",
      scope: "siteA",
    });
    expect(
      await t.mutation(api.mutations.revoke, { scope: "siteB", token }),
    ).toBe(false);
  });
});

describe("tokens — list / getMetadata (safe management surface)", () => {
  test("list returns metadata WITHOUT tokenHash", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, { resourceRef: "a" });
    await t.mutation(api.mutations.mint, { resourceRef: "b" });
    const rows = await t.query(api.queries.list, {});
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).not.toHaveProperty("tokenHash");
      expect(Object.keys(row).sort()).toEqual([
        "createdAt",
        "expiresAt",
        "id",
        "resourceRef",
        "revoked",
        "scope",
      ]);
      expect(row.revoked).toBe(false);
    }
  });

  test("list filters by resourceRef and reflects revocation", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "a",
    });
    await t.mutation(api.mutations.mint, { resourceRef: "b" });
    const onlyA = await t.query(api.queries.list, { resourceRef: "a" });
    expect(onlyA).toHaveLength(1);
    expect(onlyA[0]?.resourceRef).toBe("a");
    await t.mutation(api.mutations.revoke, { token });
    const afterRevoke = await t.query(api.queries.list, { resourceRef: "a" });
    expect(afterRevoke[0]?.revoked).toBe(true);
  });

  test("list honours an explicit limit", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, { resourceRef: "a" });
    await t.mutation(api.mutations.mint, { resourceRef: "a" });
    expect(
      await t.query(api.queries.list, { limit: 1, resourceRef: "a" }),
    ).toHaveLength(1);
  });

  test("getMetadata returns one row without tokenHash, null for unknown id", async () => {
    const t = setup();
    const { id } = await t.mutation(api.mutations.mint, { resourceRef: "z" });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the token has no row");
    expect(meta).not.toHaveProperty("tokenHash");
    expect(meta.resourceRef).toBe("z");
    // a syntactically valid but absent id → null
    await t.mutation(api.mutations.prune, {
      before: Date.now() + 365 * 86_400_000,
    });
    expect(await t.query(api.queries.getMetadata, { id })).toBeNull();
  });
});

describe("tokens — prune", () => {
  test("prune deletes expired tokens and returns the count", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, { resourceRef: "a" });
    await t.mutation(api.mutations.mint, { resourceRef: "b" });
    // nothing expired yet (TTL >= 60s) → default prune (before = now) removes 0
    expect(await t.mutation(api.mutations.pruneDefault, {})).toBe(0);
    // prune with a far-future cutoff removes everything
    const future = Date.now() + 365 * 86_400_000;
    expect(await t.mutation(api.mutations.prune, { before: future })).toBe(2);
    // all gone
    expect(await t.mutation(api.mutations.prune, { before: future })).toBe(0);
  });
});

describe("tokens — client options (short TTL clamp, custom scope, tokenBytes)", () => {
  test("a clamped-up TTL still validates; custom scope is isolated", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mintShort, {
      resourceRef: "k1",
    });
    // tokenBytes:16 → 32 hex chars
    expect(token).toHaveLength(32);
    // shortTokens default scope is "tenant"
    expect(await t.query(api.queries.validateShort, { token })).toEqual({
      resourceRef: "k1",
      valid: true,
    });
    // wrong (global) scope misses
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
    // revoke through the short client
    expect(await t.mutation(api.mutations.revokeShort, { token })).toBe(true);
    expect(await t.query(api.queries.validateShort, { token })).toEqual({
      valid: false,
    });
  });
});

describe("tokens — hashAlgo config (SHA-512)", () => {
  test("SHA-512 mint round-trips through SHA-512 validate", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mintSha512, {
      resourceRef: "h",
    });
    expect(await t.query(api.queries.validateSha512, { token })).toEqual({
      resourceRef: "h",
      valid: true,
    });
  });

  test("a SHA-256 client cannot validate a SHA-512-hashed token (algo is pinned per mount)", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mintSha512, {
      resourceRef: "h",
    });
    // default `tokens` client hashes with SHA-256 → different hash → miss
    expect(
      await t.query(api.queries.validate, { scope: "algo", token }),
    ).toEqual({
      valid: false,
    });
  });
});

describe("tokens — security: no-leak on validate return shape (HIGH)", () => {
  test("validate {valid:true} result never carries tokenHash", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "u1",
    });
    const result = await t.query(api.queries.validate, { token });
    expect(result.valid).toBe(true);
    expect(result).not.toHaveProperty("tokenHash");
    expect(result).not.toHaveProperty("hash");
    expect(result).not.toHaveProperty("rawToken");
  });

  test("validate {valid:false} result never carries tokenHash or resourceRef", async () => {
    const t = setup();
    const result = await t.query(api.queries.validate, {
      token: "unknowntoken",
    });
    expect(result.valid).toBe(false);
    expect(result).not.toHaveProperty("tokenHash");
    expect(result).not.toHaveProperty("hash");
    expect(result).not.toHaveProperty("rawToken");
    expect(Object.keys(result)).not.toContain("resourceRef");
  });

  test("validate on revoked token {valid:false} has no resourceRef key", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "u2",
    });
    await t.mutation(api.mutations.revoke, { token });
    const result = await t.query(api.queries.validate, { token });
    expect(result.valid).toBe(false);
    expect(Object.keys(result)).not.toContain("resourceRef");
    expect(result).not.toHaveProperty("tokenHash");
  });

  test("validate on expired token {valid:false} has no resourceRef key", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "u3",
      ttlMs: 60_000,
    });
    vi.setSystemTime(Date.now() + 10 * 60_000);
    const result = await t.query(api.queries.validate, { token });
    expect(result.valid).toBe(false);
    expect(Object.keys(result)).not.toContain("resourceRef");
    vi.useRealTimers();
  });

  test("validate wrong-scope {valid:false} has no resourceRef key", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "u4",
      scope: "siteA",
    });
    const result = await t.query(api.queries.validate, {
      scope: "siteB",
      token,
    });
    expect(result.valid).toBe(false);
    expect(Object.keys(result)).not.toContain("resourceRef");
  });
});

describe("tokens — TTL exact boundary (MED)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("token is valid at expiresAt - 1 ms", async () => {
    const t = setup();
    const { id, token } = await t.mutation(api.mutations.mint, {
      resourceRef: "edge",
      ttlMs: 60_000,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the token has no row");
    vi.setSystemTime(meta.expiresAt - 1);
    expect(await t.query(api.queries.validate, { token })).toEqual({
      resourceRef: "edge",
      valid: true,
    });
  });

  test("token is invalid at exactly expiresAt (handler uses <= now)", async () => {
    const t = setup();
    const { id, token } = await t.mutation(api.mutations.mint, {
      resourceRef: "edge2",
      ttlMs: 60_000,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the token has no row");
    vi.setSystemTime(meta.expiresAt);
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
  });
});

describe("tokens — mint direct hash guard (MED)", () => {
  test("too-short tokenHash is rejected with INVALID_TOKEN_HASH", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.mintDirect, { tokenHash: "tooshort" }),
    ).rejects.toThrow("INVALID_TOKEN_HASH");
  });

  test("non-hex tokenHash (correct length but wrong chars) is rejected", async () => {
    const t = setup();
    const nonHex = "X".repeat(64);
    await expect(
      t.mutation(api.mutations.mintDirect, { tokenHash: nonHex }),
    ).rejects.toThrow("INVALID_TOKEN_HASH");
  });

  test("exactly 64 lowercase hex chars passes the guard", async () => {
    const t = setup();
    const validHash = "a".repeat(64);
    const id = await t.mutation(api.mutations.mintDirect, {
      tokenHash: validHash,
    });
    expect(id).toBeTruthy();
  });

  test("uppercase hex is rejected (must be lowercase)", async () => {
    const t = setup();
    const upperHex = "A".repeat(64);
    await expect(
      t.mutation(api.mutations.mintDirect, { tokenHash: upperHex }),
    ).rejects.toThrow("INVALID_TOKEN_HASH");
  });
});

describe("tokens — revoke-twice contract (MED)", () => {
  test("first revoke returns true (transition); second revoke returns false (already revoked)", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "rr",
    });
    expect(await t.mutation(api.mutations.revoke, { token })).toBe(true);
    expect(await t.mutation(api.mutations.revoke, { token })).toBe(false);
  });

  test("revoke-twice: token stays invalid after second call", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, {
      resourceRef: "rr2",
    });
    await t.mutation(api.mutations.revoke, { token });
    await t.mutation(api.mutations.revoke, { token });
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
  });
});

describe("tokens — list ceiling and zero-limit (MED)", () => {
  test("limit above ceiling (1000) is clamped to 1000", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, { resourceRef: "a" });
    await t.mutation(api.mutations.mint, { resourceRef: "b" });
    const rows = await t.query(api.queries.list, { limit: 5000 });
    expect(rows.length).toBeLessThanOrEqual(1000);
    expect(rows.length).toBe(2);
  });

  test("limit:0 returns empty array", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, { resourceRef: "a" });
    const rows = await t.query(api.queries.list, { limit: 0 });
    expect(rows).toEqual([]);
  });
});

describe("tokens — behavior the README documents", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a host catching a component ConvexError reads data.code", async () => {
    const t = setup();
    const data = await t.run(async (ctx) => {
      try {
        await ctx.runMutation(components.tokens.mutations.mint, {
          defaultTtlMs: 60_000,
          maxTtlMs: 120_000,
          scope: "",
          tokenHash: "a".repeat(64),
          ttlMs: 60_000,
        });
        return null;
      } catch (error) {
        return error instanceof ConvexError ? (error.data as unknown) : null;
      }
    });
    expect(data).toMatchObject({ code: "INVALID_SCOPE" });
  });

  test("list includes revoked and expired-but-unpruned tokens", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const t = setup();
    const revoked = await t.mutation(api.mutations.mint, { resourceRef: "u" });
    await t.mutation(api.mutations.revoke, { token: revoked.token });
    const expired = await t.mutation(api.mutations.mint, {
      resourceRef: "u",
      ttlMs: 60_000,
    });
    vi.setSystemTime(new Date("2026-01-01T00:02:00.000Z"));
    expect(
      await t.query(api.queries.validate, { token: expired.token }),
    ).toEqual({ valid: false });
    const rows = await t.query(api.queries.list, { resourceRef: "u" });
    expect(rows.map((row) => row.id)).toEqual([revoked.id, expired.id]);
  });

  test("revoke does not check expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, { ttlMs: 60_000 });
    vi.setSystemTime(new Date("2026-01-01T00:02:00.000Z"));
    expect(await t.mutation(api.mutations.revoke, { token })).toBe(true);
  });

  test("prune with a future before deletes a token that is still valid", async () => {
    const t = setup();
    const { token } = await t.mutation(api.mutations.mint, { ttlMs: 60_000 });
    expect(
      await t.mutation(api.mutations.prune, { before: Date.now() + 120_000 }),
    ).toBe(1);
    expect(await t.query(api.queries.validate, { token })).toEqual({
      valid: false,
    });
  });
});

describe("tokens — client mint length caps", () => {
  test("a Tokens client with a 257-character defaultScope throws INVALID_SCOPE", async () => {
    const t = setup();
    const data = await t.run(async (ctx) => {
      const client = new Tokens(components.tokens, {
        defaultScope: "s".repeat(257),
      });
      try {
        await client.mint(ctx);
        return null;
      } catch (error) {
        return error instanceof ConvexError ? (error.data as unknown) : null;
      }
    });
    expect(data).toMatchObject({ code: "INVALID_SCOPE" });
    const atLimit = new Tokens(components.tokens, {
      defaultScope: "s".repeat(256),
    });
    const { id } = await t.run(async (ctx) => await atLimit.mint(ctx));
    expect(id).toBeTruthy();
  });
});

describe("tokens — client mint failure codes", () => {
  test("bad client options throw their code and store nothing", async () => {
    const t = setup();
    const cases: [ConstructorParameters<typeof Tokens>[1], string][] = [
      [{ tokenBytes: 0 }, "INVALID_TOKEN_BYTES"],
      [{ maxTtlMs: 0 }, "INVALID_TTL"],
      [{ defaultScope: "" }, "INVALID_SCOPE"],
    ];
    for (const [options, code] of cases) {
      const data = await t.run(async (ctx) => {
        try {
          await new Tokens(components.tokens, options).mint(ctx);
          return null;
        } catch (error) {
          return error instanceof ConvexError ? (error.data as unknown) : null;
        }
      });
      expect(data).toMatchObject({ code });
    }
    expect(await t.query(api.queries.list, { limit: 1000 })).toEqual([]);
  });
});

test("mint returns token before id (key order is runtime behavior)", async () => {
  const t = setup();
  const keys = await t.run(async (ctx) =>
    Object.keys(await new Tokens(components.tokens).mint(ctx)),
  );
  expect(keys).toEqual(["token", "id"]);
});
