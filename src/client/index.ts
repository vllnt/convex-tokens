import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
} from "convex/server";

import {
  DEFAULT_HASH_ALGO,
  DEFAULT_MAX_TTL_MS,
  DEFAULT_SCOPE,
  DEFAULT_TOKEN_BYTES,
  DEFAULT_TTL_MS,
  generateToken,
  type HashAlgo,
  hashToken,
} from "../shared.js";

import type {
  MintResult,
  TokenMetadata,
  TokensOptions,
  ValidateResult,
} from "./types.js";

/**
 * The token component's function references, as exposed on the host via
 * `components.tokens`. The component computes `expiresAt` itself from `ttlMs` —
 * the client never sends a timestamp — and reads the current time server-side in
 * `validate`, so neither expiry nor validity can be spoofed by a client clock.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
export interface TokensComponent {
  mutations: {
    mint: FunctionReference<
      "mutation",
      "internal",
      {
        defaultTtlMs: number;
        maxTtlMs: number;
        resourceRef?: string;
        scope: string;
        tokenHash: string;
        ttlMs: number;
      },
      string
    >;
    prune: FunctionReference<
      "mutation",
      "internal",
      { before: number },
      number
    >;
    revoke: FunctionReference<
      "mutation",
      "internal",
      { scope: string; tokenHash: string },
      boolean
    >;
  };
  queries: {
    getMetadata: FunctionReference<
      "query",
      "internal",
      { id: string },
      null | TokenMetadata
    >;
    list: FunctionReference<
      "query",
      "internal",
      { limit?: number; resourceRef?: string; scope: string },
      TokenMetadata[]
    >;
    validate: FunctionReference<
      "query",
      "internal",
      { scope: string; tokenHash: string },
      ValidateResult
    >;
  };
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
interface RunQueryCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name ships in dist/client/index.d.ts; this change renames nothing there
  runQuery<Q extends FunctionReference<"query", "internal">>(
    reference: Q,
    args: FunctionArgs<Q>,
  ): Promise<FunctionReturnType<Q>>;
}

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
interface RunMutationCtx {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name ships in dist/client/index.d.ts; this change renames nothing there
  runMutation<M extends FunctionReference<"mutation", "internal">>(
    reference: M,
    args: FunctionArgs<M>,
  ): Promise<FunctionReturnType<M>>;
}

/** Options for {@link Tokens.mint}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
export interface MintOptions {
  /** Opaque host-owned reference to carry on the token. */
  resourceRef?: string;
  /** Namespace for the token. Defaults to the client's `defaultScope`. */
  scope?: string;
  /**
   * Requested lifetime in ms. The component clamps it into
   * `[MIN_TTL_MS, maxTtlMs]` server-side; a non-finite value falls back to
   * `defaultTtlMs`. The client never computes the expiry timestamp.
   */
  ttlMs?: number;
}

/** Options for {@link Tokens.list}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the emitted .d.ts; changing it waits for the next major
export interface ListOptions {
  /**
   * Max rows to return: a non-negative integer, default 100. Integers above
   * 1000 are clamped to 1000; anything else throws `INVALID_LIMIT`.
   */
  limit?: number;
  /** Restrict to a single opaque host reference. */
  resourceRef?: string;
  /** Namespace to list within. Defaults to the client's `defaultScope`. */
  scope?: string;
}

/**
 * Consumer-facing client for the hashed-secret token registry. The host owns
 * meaning and auth; it passes an opaque `resourceRef` and an optional `scope`.
 * The raw token is generated and hashed here — the component only ever sees the
 * hash, never the secret. Time is sourced server-side: the client never supplies
 * `now` or an `expiresAt`.
 *
 * @see https://oss.vllnt.com/packages/convex-tokens
 */
export class Tokens {
  private readonly defaultScope: string;
  private readonly defaultTtlMs: number;
  private readonly maxTtlMs: number;
  private readonly tokenBytes: number;
  private readonly hashAlgo: HashAlgo;

  /**
   * @param component - The mounted component, `components.tokens` (or the name
   *   passed to `app.use`).
   * @param options - Client defaults; see {@link TokensOptions}.
   */
  constructor(
    private readonly component: TokensComponent,
    options: TokensOptions = {},
  ) {
    this.defaultScope = options.defaultScope ?? DEFAULT_SCOPE;
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
    this.maxTtlMs = options.maxTtlMs ?? DEFAULT_MAX_TTL_MS;
    this.tokenBytes = options.tokenBytes ?? DEFAULT_TOKEN_BYTES;
    this.hashAlgo = options.hashAlgo ?? DEFAULT_HASH_ALGO;
  }

  private scopeOf(scope: string | undefined): string {
    return scope ?? this.defaultScope;
  }

  // eslint-disable-next-line write-good-comments/write-good-comments -- this TSDoc ships in the published .d.ts, whose text this change keeps as is
  /**
   * Mint a new token. Returns the raw secret ONCE (it is never recoverable
   * afterwards) alongside the component-side id. The requested `ttlMs` is sent
   * to the component, which clamps it and computes `expiresAt` from its own
   * clock.
   */
  // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name ships in dist/client/index.d.ts; this change renames nothing there
  async mint(ctx: RunMutationCtx, opts: MintOptions = {}): Promise<MintResult> {
    const raw = generateToken(this.tokenBytes);
    const tokenHash = await hashToken(raw, this.hashAlgo);
    const id = await ctx.runMutation(this.component.mutations.mint, {
      defaultTtlMs: this.defaultTtlMs,
      maxTtlMs: this.maxTtlMs,
      ...(opts.resourceRef === undefined
        ? {}
        : { resourceRef: opts.resourceRef }),
      scope: this.scopeOf(opts.scope),
      tokenHash,
      ttlMs: opts.ttlMs ?? this.defaultTtlMs,
    });
    // eslint-disable-next-line perfectionist/sort-objects -- key order of the published mint result is runtime behavior (Object.keys, JSON), kept as on main
    return { token: raw, id };
  }

  // eslint-disable-next-line write-good-comments/write-good-comments -- this TSDoc ships in the published .d.ts, whose text this change keeps as is
  /**
   * Validate `rawToken`. Hashes the secret and checks scope, revocation, and
   * expiry. Expiry is evaluated against the component's server clock — there is
   * no client-supplied time to override it. Only a call from a mutation is
   * always fresh: a subscribed query that wraps it is not re-run when the token
   * expires, and a query result can be served from cache for a short time.
   */
  async validate(
    ctx: RunQueryCtx,
    rawToken: string,
    scope?: string,
  ): Promise<ValidateResult> {
    const tokenHash = await hashToken(rawToken, this.hashAlgo);
    return ctx.runQuery(this.component.queries.validate, {
      scope: this.scopeOf(scope),
      tokenHash,
    });
  }

  // eslint-disable-next-line write-good-comments/write-good-comments -- this TSDoc ships in the published .d.ts, whose text this change keeps as is
  /**
   * Revoke `rawToken`. Returns `true` only if this call moved the token from
   * active to revoked; `false` if it is unknown, in another scope or already
   * revoked. It does not check expiry.
   */
  async revoke(
    ctx: RunMutationCtx,
    rawToken: string,
    scope?: string,
  ): Promise<boolean> {
    const tokenHash = await hashToken(rawToken, this.hashAlgo);
    return ctx.runMutation(this.component.mutations.revoke, {
      scope: this.scopeOf(scope),
      tokenHash,
    });
  }

  /**
   * List token METADATA (never the hash) for a management surface, filtered by
   * scope and optional `resourceRef`. Safe to expose to a future admin UI.
   */
  // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name ships in dist/client/index.d.ts; this change renames nothing there
  list(ctx: RunQueryCtx, opts: ListOptions = {}): Promise<TokenMetadata[]> {
    return ctx.runQuery(this.component.queries.list, {
      ...(opts.limit === undefined ? {} : { limit: opts.limit }),
      ...(opts.resourceRef === undefined
        ? {}
        : { resourceRef: opts.resourceRef }),
      scope: this.scopeOf(opts.scope),
    });
  }

  /**
   * Fetch the safe METADATA of one token by its component id (the `id` from
   * {@link Tokens.mint}). Returns `null` if it no longer exists. Never returns
   * the hash.
   */
  getMetadata(ctx: RunQueryCtx, id: string): Promise<null | TokenMetadata> {
    return ctx.runQuery(this.component.queries.getMetadata, { id });
  }

  /**
   * Delete up to 256 tokens whose `expiresAt` is before `before` (default now),
   * revoked or not. Returns the number deleted by this call; call again until it
   * returns 0.
   */
  prune(ctx: RunMutationCtx, before?: number): Promise<number> {
    return ctx.runMutation(this.component.mutations.prune, {
      before: before ?? Date.now(),
    });
  }
}

export {
  type MintResult,
  type TokenMetadata,
  type TokensOptions,
  type ValidateResult,
} from "./types.js";
