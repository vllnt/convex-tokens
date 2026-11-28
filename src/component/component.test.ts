import { getFunctionName } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LIST_LIMIT_MAX, MIN_TTL_MS, PRUNE_BATCH } from "../shared.js";
import { api, internal } from "./_generated/api.js";
import crons from "./crons.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");
const HASH = "a".repeat(64);
const LONG_TTL = 2_592_000_000;

function setup() {
  return convexTest(schema, modules);
}

async function mint(
  t: ReturnType<typeof setup>,
  tokenHash: string,
  ttlMs = 86_400_000,
) {
  return await t.mutation(api.mutations.mint, {
    tokenHash,
    scope: "global",
    ttlMs,
    defaultTtlMs: 86_400_000,
    maxTtlMs: LONG_TTL,
  });
}

describe("tokens component — cron sweep", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("deletes expired tokens", async () => {
    const t = setup();
    const id = await mint(t, HASH);
    vi.setSystemTime(Date.now() + 365 * 86_400_000);
    await t.mutation(internal.mutations.pruneExpired, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.queries.getMetadata, { id })).toBeNull();
  });

  test("drops stale revoked tokens but keeps fresh revoked tokens", async () => {
    const t = setup();
    const freshHash = `b${"a".repeat(63)}`;
    const staleId = await mint(t, HASH, LONG_TTL);
    await t.mutation(api.mutations.revoke, { tokenHash: HASH, scope: "global" });
    vi.setSystemTime(Date.now() + 86_400_000 + 1);
    const freshId = await mint(t, freshHash, LONG_TTL);
    await t.mutation(api.mutations.revoke, {
      tokenHash: freshHash,
      scope: "global",
    });
    await t.mutation(internal.mutations.pruneExpired, {});
    expect(await t.query(api.queries.getMetadata, { id: staleId })).toBeNull();
    expect(await t.query(api.queries.getMetadata, { id: freshId })).not.toBeNull();
  });

  test("self-reschedules until a backlog is drained", async () => {
    const t = setup();
    for (let i = 0; i < 257; i++) {
      await mint(t, i.toString(16).padStart(64, "0"));
    }
    vi.setSystemTime(Date.now() + 365 * 86_400_000);
    await t.mutation(internal.mutations.pruneExpired, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.query(api.queries.list, { scope: "global", limit: 1000 }),
    ).toHaveLength(0);
  });
});

async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { code?: unknown } }).data?.code;
  }
  return undefined;
}

describe("tokens component — input validation", () => {
  const base = {
    tokenHash: HASH,
    scope: "global",
    ttlMs: 86_400_000,
    defaultTtlMs: 86_400_000,
    maxTtlMs: LONG_TTL,
  };

  test("mint rejects an empty scope", async () => {
    const t = setup();
    const code = await codeOf(
      t.mutation(api.mutations.mint, { ...base, scope: "" }),
    );
    expect(code).toBe("INVALID_SCOPE");
  });

  test("mint rejects an empty resourceRef but accepts an omitted one", async () => {
    const t = setup();
    const code = await codeOf(
      t.mutation(api.mutations.mint, { ...base, resourceRef: "" }),
    );
    expect(code).toBe("INVALID_RESOURCE_REF");
    await expect(t.mutation(api.mutations.mint, base)).resolves.toBeTruthy();
  });

  test("mint rejects a NaN, zero or negative maxTtlMs (a NaN expiry would never lapse)", async () => {
    const t = setup();
    for (const maxTtlMs of [Number.NaN, 0, -1]) {
      const code = await codeOf(
        t.mutation(api.mutations.mint, { ...base, maxTtlMs }),
      );
      expect(code).toBe("INVALID_TTL");
    }
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(0);
  });

  test("mint rejects a second token with the same hash", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, base);
    const code = await codeOf(t.mutation(api.mutations.mint, base));
    expect(code).toBe("DUPLICATE_TOKEN_HASH");
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(1);
    // validate/revoke use `.unique()` and must keep working for that hash.
    expect(
      await t.query(api.queries.validate, { tokenHash: HASH, scope: "global" }),
    ).toEqual({ valid: true });
  });

  test("errors never echo the supplied hash", async () => {
    const t = setup();
    const secret = "s3cr3t-raw-token";
    const error = await t
      .mutation(api.mutations.mint, { ...base, tokenHash: secret })
      .catch((e: unknown) => e as Error);
    expect(String(error)).not.toContain(secret);
  });

  test("INVALID_TOKEN_HASH message points at the Tokens client, not an unexported helper", async () => {
    const t = setup();
    const error = await t
      .mutation(api.mutations.mint, { ...base, tokenHash: "tooshort" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ data: { code: "INVALID_TOKEN_HASH" } });
    const message = (error as { data: { message: string } }).data.message;
    expect(message).toContain("Tokens client");
    expect(message).not.toContain("hashToken");
  });

  test("a maxTtlMs below MIN_TTL_MS caps the lifetime (the ceiling wins, as documented)", async () => {
    const t = setup();
    const id = await t.mutation(api.mutations.mint, {
      ...base,
      ttlMs: 10,
      maxTtlMs: 30_000,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    expect(meta).not.toBeNull();
    expect(meta!.expiresAt - meta!.createdAt).toBe(30_000);
  });

  test("list rejects a NaN, negative or fractional limit; 0 is allowed", async () => {
    const t = setup();
    for (const limit of [Number.NaN, -1, 1.5]) {
      const code = await codeOf(
        t.query(api.queries.list, { scope: "global", limit }),
      );
      expect(code).toBe("INVALID_LIMIT");
    }
    expect(await t.query(api.queries.list, { scope: "global", limit: 0 })).toEqual(
      [],
    );
  });

  test("list clamps a limit above the ceiling to LIST_LIMIT_MAX rows", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i <= LIST_LIMIT_MAX; i++) {
        await ctx.db.insert("tokens", {
          tokenHash: i.toString(16).padStart(64, "0"),
          scope: "global",
          revoked: false,
          expiresAt: Date.now() + LONG_TTL,
          createdAt: Date.now(),
        });
      }
    });
    const rows = await t.query(api.queries.list, {
      scope: "global",
      limit: LIST_LIMIT_MAX * 5,
    });
    expect(rows).toHaveLength(LIST_LIMIT_MAX);
  });

  test("prune rejects a NaN `before`", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, base);
    const code = await codeOf(
      t.mutation(api.mutations.prune, { before: Number.NaN }),
    );
    expect(code).toBe("INVALID_BEFORE");
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(1);
  });
});

describe("tokens component — single-use redemption", () => {
  test("of many concurrent revokes of one token exactly one wins", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, {
      tokenHash: HASH,
      scope: "global",
      ttlMs: 86_400_000,
      defaultTtlMs: 86_400_000,
      maxTtlMs: LONG_TTL,
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        t.mutation(api.mutations.revoke, { tokenHash: HASH, scope: "global" }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe("tokens component — mint length caps", () => {
  const base = {
    tokenHash: HASH,
    scope: "global",
    ttlMs: 86_400_000,
    defaultTtlMs: 86_400_000,
    maxTtlMs: LONG_TTL,
  };
  // Outside the BMP: one emoji is two UTF-16 code units (`"😀".length === 2`).
  const EMOJI = "\u{1F600}";

  async function rowCount(t: ReturnType<typeof setup>) {
    return (await t.run((ctx) => ctx.db.query("tokens").collect())).length;
  }

  test("tokenHash: exactly 128 hex chars (SHA-512) passes, 129 throws INVALID_TOKEN_HASH", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.mint, { ...base, tokenHash: "b".repeat(128) }),
    ).resolves.toBeTruthy();
    expect(
      await codeOf(
        t.mutation(api.mutations.mint, { ...base, tokenHash: "c".repeat(129) }),
      ),
    ).toBe("INVALID_TOKEN_HASH");
    expect(await rowCount(t)).toBe(1);
  });

  test("scope: exactly 256 passes, 257 throws INVALID_SCOPE", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.mint, { ...base, scope: "s".repeat(256) }),
    ).resolves.toBeTruthy();
    expect(
      await codeOf(
        t.mutation(api.mutations.mint, {
          ...base,
          tokenHash: "b".repeat(64),
          scope: "s".repeat(257),
        }),
      ),
    ).toBe("INVALID_SCOPE");
    expect(await rowCount(t)).toBe(1);
  });

  test("resourceRef: exactly 256 passes, 257 throws INVALID_RESOURCE_REF", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.mint, { ...base, resourceRef: "r".repeat(256) }),
    ).resolves.toBeTruthy();
    expect(
      await codeOf(
        t.mutation(api.mutations.mint, {
          ...base,
          tokenHash: "b".repeat(64),
          resourceRef: "r".repeat(257),
        }),
      ),
    ).toBe("INVALID_RESOURCE_REF");
    expect(await rowCount(t)).toBe(1);
  });

  test("length counts UTF-16 code units: 128 emoji (256 units) pass, 129 or 256 emoji throw", async () => {
    const t = setup();
    expect(EMOJI.repeat(128)).toHaveLength(256);
    await expect(
      t.mutation(api.mutations.mint, {
        ...base,
        scope: EMOJI.repeat(128),
        resourceRef: EMOJI.repeat(128),
      }),
    ).resolves.toBeTruthy();
    for (const count of [129, 256]) {
      const value = EMOJI.repeat(count);
      expect(
        await codeOf(
          t.mutation(api.mutations.mint, {
            ...base,
            tokenHash: "b".repeat(64),
            scope: value,
          }),
        ),
      ).toBe("INVALID_SCOPE");
      expect(
        await codeOf(
          t.mutation(api.mutations.mint, {
            ...base,
            tokenHash: "b".repeat(64),
            resourceRef: value,
          }),
        ),
      ).toBe("INVALID_RESOURCE_REF");
    }
    expect(await rowCount(t)).toBe(1);
  });
});

describe("tokens component — rows stored before the length caps", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const LONG_SCOPE = "s".repeat(300);
  const LONG_REF = "r".repeat(300);

  /** Insert a row the way an older version could have stored it. */
  async function insertLegacy(
    t: ReturnType<typeof setup>,
    tokenHash: string,
    ttlMs = 86_400_000,
  ) {
    return await t.run(
      async (ctx) =>
        await ctx.db.insert("tokens", {
          tokenHash,
          scope: LONG_SCOPE,
          resourceRef: LONG_REF,
          revoked: false,
          expiresAt: Date.now() + ttlMs,
          createdAt: Date.now(),
        }),
    );
  }

  test("validate, list and getMetadata still read a 300-character scope and resourceRef", async () => {
    const t = setup();
    const id = await insertLegacy(t, HASH);
    expect(
      await t.query(api.queries.validate, { tokenHash: HASH, scope: LONG_SCOPE }),
    ).toEqual({ valid: true, resourceRef: LONG_REF });
    const rows = await t.query(api.queries.list, {
      scope: LONG_SCOPE,
      resourceRef: LONG_REF,
    });
    expect(rows.map((row) => row.id)).toEqual([id]);
    expect(await t.query(api.queries.getMetadata, { id })).toMatchObject({
      scope: LONG_SCOPE,
      resourceRef: LONG_REF,
      revoked: false,
    });
  });

  test("revoke works and leaves the long scope and resourceRef unchanged", async () => {
    const t = setup();
    const id = await insertLegacy(t, HASH);
    expect(
      await t.mutation(api.mutations.revoke, { tokenHash: HASH, scope: LONG_SCOPE }),
    ).toBe(true);
    expect(
      await t.query(api.queries.validate, { tokenHash: HASH, scope: LONG_SCOPE }),
    ).toEqual({ valid: false });
    expect(await t.query(api.queries.getMetadata, { id })).toMatchObject({
      scope: LONG_SCOPE,
      resourceRef: LONG_REF,
      revoked: true,
    });
  });

  test("prune and pruneExpired delete it once expired", async () => {
    const t = setup();
    const pruned = await insertLegacy(t, HASH, 86_400_000);
    const swept = await insertLegacy(t, "b".repeat(64), 3 * 86_400_000);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect(await t.mutation(api.mutations.prune, { before: Date.now() })).toBe(1);
    expect(await t.query(api.queries.getMetadata, { id: pruned })).toBeNull();
    expect(await t.query(api.queries.getMetadata, { id: swept })).not.toBeNull();
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    await t.mutation(internal.mutations.pruneExpired, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(api.queries.getMetadata, { id: swept })).toBeNull();
  });
});

describe("tokens component — documented limits and ordering", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function insertMany(
    t: ReturnType<typeof setup>,
    count: number,
    expiresAt: number,
  ) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("tokens", {
          tokenHash: i.toString(16).padStart(64, "0"),
          scope: "global",
          revoked: false,
          expiresAt,
          createdAt: Date.now(),
        });
      }
    });
  }

  test("the daily cron runs pruneExpired every 24 hours", () => {
    expect(Object.values(crons.crons)).toEqual([
      {
        name: getFunctionName(internal.mutations.pruneExpired),
        args: [{}],
        schedule: { type: "interval", hours: 24 },
      },
    ]);
    expect(Object.keys(crons.crons)).toEqual([
      "tokens: prune expired and stale-revoked",
    ]);
  });

  test("list returns 100 rows by default when more exist", async () => {
    const t = setup();
    await insertMany(t, 101, Date.now() + LONG_TTL);
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(100);
    expect(
      await t.query(api.queries.list, { scope: "global", limit: 101 }),
    ).toHaveLength(101);
  });

  test("list orders rows without a resourceRef first, then by resourceRef, oldest first", async () => {
    const t = setup();
    const ids: Record<string, string> = {};
    const refs = ["b1", "a1", "none", "a2", "b2"];
    for (const [i, key] of refs.entries()) {
      vi.setSystemTime(Date.now() + 1_000);
      ids[key] = await t.mutation(api.mutations.mint, {
        tokenHash: i.toString(16).padStart(64, "0"),
        scope: "global",
        ...(key === "none" ? {} : { resourceRef: key.slice(0, 1) }),
        ttlMs: 86_400_000,
        defaultTtlMs: 86_400_000,
        maxTtlMs: LONG_TTL,
      });
    }
    const rows = await t.query(api.queries.list, { scope: "global" });
    expect(rows.map((row) => row.id)).toEqual(
      ["none", "a1", "a2", "b1", "b2"].map((key) => ids[key]),
    );
  });

  test("prune deletes at most PRUNE_BATCH rows per call", async () => {
    const t = setup();
    await insertMany(t, PRUNE_BATCH + 44, Date.now() - 1);
    const before = Date.now();
    expect(await t.mutation(api.mutations.prune, { before })).toBe(PRUNE_BATCH);
    expect(await t.mutation(api.mutations.prune, { before })).toBe(44);
    expect(await t.mutation(api.mutations.prune, { before })).toBe(0);
  });

  test("a ttlMs of 0 or below is raised to the 60 000 ms floor without an error", async () => {
    const t = setup();
    for (const [i, ttlMs] of [0, -5].entries()) {
      const id = await mint(t, i.toString(16).padStart(64, "0"), ttlMs);
      const meta = await t.query(api.queries.getMetadata, { id });
      expect(meta!.expiresAt - meta!.createdAt).toBe(MIN_TTL_MS);
    }
  });
});
