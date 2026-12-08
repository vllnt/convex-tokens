import { getFunctionName } from "convex/server";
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
    defaultTtlMs: 86_400_000,
    maxTtlMs: LONG_TTL,
    scope: "global",
    tokenHash,
    ttlMs,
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
    await t.mutation(api.mutations.revoke, {
      scope: "global",
      tokenHash: HASH,
    });
    vi.setSystemTime(Date.now() + 86_400_000 + 1);
    const freshId = await mint(t, freshHash, LONG_TTL);
    await t.mutation(api.mutations.revoke, {
      scope: "global",
      tokenHash: freshHash,
    });
    await t.mutation(internal.mutations.pruneExpired, {});
    expect(await t.query(api.queries.getMetadata, { id: staleId })).toBeNull();
    expect(
      await t.query(api.queries.getMetadata, { id: freshId }),
    ).not.toBeNull();
  });

  test("self-reschedules until a backlog is drained", async () => {
    const t = setup();
    for (const index of Array.from({ length: 257 }).keys()) {
      await mint(t, index.toString(16).padStart(64, "0"));
    }
    vi.setSystemTime(Date.now() + 365 * 86_400_000);
    await t.mutation(internal.mutations.pruneExpired, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(
      await t.query(api.queries.list, { limit: 1000, scope: "global" }),
    ).toHaveLength(0);
  });
});

async function rowCount(t: ReturnType<typeof setup>): Promise<number> {
  const rows = await t.run((ctx) => ctx.db.query("tokens").collect());
  return rows.length;
}

async function insertMany(
  t: ReturnType<typeof setup>,
  count: number,
  expiresAt: number,
): Promise<void> {
  await t.run(async (ctx) => {
    for (const index of Array.from({ length: count }).keys()) {
      await ctx.db.insert("tokens", {
        createdAt: Date.now(),
        expiresAt,
        revoked: false,
        scope: "global",
        tokenHash: index.toString(16).padStart(64, "0"),
      });
    }
  });
}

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
    defaultTtlMs: 86_400_000,
    maxTtlMs: LONG_TTL,
    scope: "global",
    tokenHash: HASH,
    ttlMs: 86_400_000,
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
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(
      0,
    );
  });

  test("mint rejects a second token with the same hash", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, base);
    const code = await codeOf(t.mutation(api.mutations.mint, base));
    expect(code).toBe("DUPLICATE_TOKEN_HASH");
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(
      1,
    );
    // `validate` and `revoke` use `.unique()` and must keep working for that hash.
    expect(
      await t.query(api.queries.validate, { scope: "global", tokenHash: HASH }),
    ).toEqual({ valid: true });
  });

  test("errors never echo the supplied hash", async () => {
    const t = setup();
    const secret = "s3cr3t-raw-token";
    const error = await t
      .mutation(api.mutations.mint, { ...base, tokenHash: secret })
      .catch((error_: unknown) => error_ as Error);
    expect(String(error)).not.toContain(secret);
  });

  test("INVALID_TOKEN_HASH message points at the Tokens client, not an unexported helper", async () => {
    const t = setup();
    const error = await t
      .mutation(api.mutations.mint, { ...base, tokenHash: "tooshort" })
      .catch((error_: unknown) => error_);
    expect(error).toMatchObject({ data: { code: "INVALID_TOKEN_HASH" } });
    const message = (error as { data: { message: string } }).data.message;
    expect(message).toContain("Tokens client");
    expect(message).not.toContain("hashToken");
  });

  test("a maxTtlMs below MIN_TTL_MS caps the lifetime (the ceiling wins, as documented)", async () => {
    const t = setup();
    const id = await t.mutation(api.mutations.mint, {
      ...base,
      maxTtlMs: 30_000,
      ttlMs: 10,
    });
    const meta = await t.query(api.queries.getMetadata, { id });
    assert(meta !== null, "the minted token has no row");
    expect(meta.expiresAt - meta.createdAt).toBe(30_000);
  });

  test("list rejects a NaN, negative or fractional limit; 0 is allowed", async () => {
    const t = setup();
    for (const limit of [Number.NaN, -1, 1.5]) {
      const code = await codeOf(
        t.query(api.queries.list, { limit, scope: "global" }),
      );
      expect(code).toBe("INVALID_LIMIT");
    }
    expect(
      await t.query(api.queries.list, { limit: 0, scope: "global" }),
    ).toEqual([]);
  });

  test("list clamps a limit above the ceiling to LIST_LIMIT_MAX rows", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (const index of Array.from({ length: LIST_LIMIT_MAX + 1 }).keys()) {
        await ctx.db.insert("tokens", {
          createdAt: Date.now(),
          expiresAt: Date.now() + LONG_TTL,
          revoked: false,
          scope: "global",
          tokenHash: index.toString(16).padStart(64, "0"),
        });
      }
    });
    const rows = await t.query(api.queries.list, {
      limit: LIST_LIMIT_MAX * 5,
      scope: "global",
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
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(
      1,
    );
  });
});

describe("tokens component — single-use redemption", () => {
  test("of many concurrent revokes of one token exactly one wins", async () => {
    const t = setup();
    await t.mutation(api.mutations.mint, {
      defaultTtlMs: 86_400_000,
      maxTtlMs: LONG_TTL,
      scope: "global",
      tokenHash: HASH,
      ttlMs: 86_400_000,
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        t.mutation(api.mutations.revoke, { scope: "global", tokenHash: HASH }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe("tokens component — mint length caps", () => {
  const base = {
    defaultTtlMs: 86_400_000,
    maxTtlMs: LONG_TTL,
    scope: "global",
    tokenHash: HASH,
    ttlMs: 86_400_000,
  };
  // Outside the BMP: one emoji is two UTF-16 code units (`"😀".length === 2`).
  const EMOJI = "\u{1F600}";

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
          scope: "s".repeat(257),
          tokenHash: "b".repeat(64),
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
          resourceRef: "r".repeat(257),
          tokenHash: "b".repeat(64),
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
        resourceRef: EMOJI.repeat(128),
        scope: EMOJI.repeat(128),
      }),
    ).resolves.toBeTruthy();
    for (const count of [129, 256]) {
      const value = EMOJI.repeat(count);
      expect(
        await codeOf(
          t.mutation(api.mutations.mint, {
            ...base,
            scope: value,
            tokenHash: "b".repeat(64),
          }),
        ),
      ).toBe("INVALID_SCOPE");
      expect(
        await codeOf(
          t.mutation(api.mutations.mint, {
            ...base,
            resourceRef: value,
            tokenHash: "b".repeat(64),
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
          createdAt: Date.now(),
          expiresAt: Date.now() + ttlMs,
          resourceRef: LONG_REF,
          revoked: false,
          scope: LONG_SCOPE,
          tokenHash,
        }),
    );
  }

  test("validate, list and getMetadata still read a 300-character scope and resourceRef", async () => {
    const t = setup();
    const id = await insertLegacy(t, HASH);
    expect(
      await t.query(api.queries.validate, {
        scope: LONG_SCOPE,
        tokenHash: HASH,
      }),
    ).toEqual({ resourceRef: LONG_REF, valid: true });
    const rows = await t.query(api.queries.list, {
      resourceRef: LONG_REF,
      scope: LONG_SCOPE,
    });
    expect(rows.map((row) => row.id)).toEqual([id]);
    expect(await t.query(api.queries.getMetadata, { id })).toMatchObject({
      resourceRef: LONG_REF,
      revoked: false,
      scope: LONG_SCOPE,
    });
  });

  test("revoke works and leaves the long scope and resourceRef unchanged", async () => {
    const t = setup();
    const id = await insertLegacy(t, HASH);
    expect(
      await t.mutation(api.mutations.revoke, {
        scope: LONG_SCOPE,
        tokenHash: HASH,
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.validate, {
        scope: LONG_SCOPE,
        tokenHash: HASH,
      }),
    ).toEqual({ valid: false });
    expect(await t.query(api.queries.getMetadata, { id })).toMatchObject({
      resourceRef: LONG_REF,
      revoked: true,
      scope: LONG_SCOPE,
    });
  });

  test("prune and pruneExpired delete it once expired", async () => {
    const t = setup();
    const pruned = await insertLegacy(t, HASH, 86_400_000);
    const swept = await insertLegacy(t, "b".repeat(64), 3 * 86_400_000);
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect(await t.mutation(api.mutations.prune, { before: Date.now() })).toBe(
      1,
    );
    expect(await t.query(api.queries.getMetadata, { id: pruned })).toBeNull();
    expect(
      await t.query(api.queries.getMetadata, { id: swept }),
    ).not.toBeNull();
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

  test("the daily cron runs pruneExpired every 24 hours", () => {
    expect(Object.values(crons.crons)).toEqual([
      {
        args: [{}],
        name: getFunctionName(internal.mutations.pruneExpired),
        schedule: { hours: 24, type: "interval" },
      },
    ]);
    expect(Object.keys(crons.crons)).toEqual([
      "tokens: prune expired and stale-revoked",
    ]);
  });

  test("list returns 100 rows by default when more exist", async () => {
    const t = setup();
    await insertMany(t, 101, Date.now() + LONG_TTL);
    expect(await t.query(api.queries.list, { scope: "global" })).toHaveLength(
      100,
    );
    expect(
      await t.query(api.queries.list, { limit: 101, scope: "global" }),
    ).toHaveLength(101);
  });

  test("list orders rows without a resourceRef first, then by resourceRef, oldest first", async () => {
    const t = setup();
    const ids: Record<string, string> = {};
    const references = ["b1", "a1", "none", "a2", "b2"];
    for (const [index, key] of references.entries()) {
      vi.setSystemTime(Date.now() + 1000);
      ids[key] = await t.mutation(api.mutations.mint, {
        scope: "global",
        tokenHash: index.toString(16).padStart(64, "0"),
        ...(key === "none" ? {} : { resourceRef: key.slice(0, 1) }),
        defaultTtlMs: 86_400_000,
        maxTtlMs: LONG_TTL,
        ttlMs: 86_400_000,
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
    for (const [index, ttlMs] of [0, -5].entries()) {
      const id = await mint(t, index.toString(16).padStart(64, "0"), ttlMs);
      const meta = await t.query(api.queries.getMetadata, { id });
      assert(meta !== null, "the minted token has no row");
      expect(meta.expiresAt - meta.createdAt).toBe(MIN_TTL_MS);
    }
  });
});
