// @vitest-environment node

/**
 * Tests for the optional `./react` front-tooling layer.
 *
 * Runs under Node (per-file pragma above; the global vitest env is
 * edge-runtime). `convex/react` is mocked so `useTokens` is exercised in
 * isolation — we assert it passes straight through to `useQuery` and that its
 * returned METADATA carries no secret/hash field (the no-leak contract).
 * The hook renders once inside a real React component through
 * `react-dom/server`, so no DOM is needed.
 */

import { createElement } from "react";

import { useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import type { TokenMetadata } from "../client/types.js";

import { useTokens } from "./index.js";

vi.mock("convex/react", () => ({ useQuery: vi.fn() }));

const useQueryMock = vi.mocked(useQuery);

type ListRef = FunctionReference<
  "query",
  "public",
  { resourceRef: string; scope?: string },
  TokenMetadata[]
>;

const listRef = "tokens.list" as unknown as ListRef;

/** Renders `hook` once in a component and returns what it returned. */
function renderHook<T>(hook: () => T): { result: { current?: T } } {
  const result: { current?: T } = {};
  function Probe(): undefined {
    result.current = hook();
  }
  renderToStaticMarkup(createElement(Probe));
  return { result };
}

function makeMetadata(): TokenMetadata {
  return {
    createdAt: 1_699_000_000_000,
    expiresAt: 1_700_000_000_000,
    id: "tok_1",
    resourceRef: "user_1",
    revoked: false,
    scope: "global",
  };
}

describe("useTokens", () => {
  test("forwards the host list ref and args to useQuery, returns its data", () => {
    const data = [makeMetadata()];
    useQueryMock.mockReturnValue(data);

    const args = { resourceRef: "user_1", scope: "global" };
    const { result } = renderHook(() => useTokens(listRef, args));

    expect(useQueryMock).toHaveBeenCalledTimes(1);
    expect(useQueryMock).toHaveBeenCalledWith(listRef, args);
    expect(result.current).toBe(data);
  });

  test("returns undefined while the query loads", () => {
    // A reset mock returns undefined, as `useQuery` does while loading.
    useQueryMock.mockReset();

    const { result } = renderHook(() =>
      useTokens(listRef, { resourceRef: "user_1" }),
    );

    expect(result.current).toBeUndefined();
  });

  test("returned metadata exposes no raw token or hash (no-leak contract)", () => {
    const item = makeMetadata();
    useQueryMock.mockReturnValue([item]);

    const { result } = renderHook(() =>
      useTokens(listRef, { resourceRef: "user_1" }),
    );

    const got = result.current?.[0];
    expect(got).toBeDefined();
    const keys = Object.keys(got as object);
    expect(keys).not.toContain("tokenHash");
    expect(keys).not.toContain("hash");
    expect(keys).not.toContain("token");
    expect(keys).not.toContain("rawToken");
    expect(keys).not.toContain("secret");
    expect(keys.sort()).toEqual(
      [
        "createdAt",
        "expiresAt",
        "id",
        "resourceRef",
        "revoked",
        "scope",
      ].sort(),
    );
  });
});
