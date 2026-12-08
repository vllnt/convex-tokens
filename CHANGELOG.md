# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Internal: code meets @vllnt/eslint-config 2.4.0 and @vllnt/typescript with no
  loosening; no API change.

## [0.2.1] - 2026-12-02

### Changed

- Internal: the privacy check gives the same result on macOS as on Linux
  (unsupported pattern forms are refused instead of silently missing); scripts
  run on macOS bash 3.2; CI fails red on an invalid private-pattern secret line.

### Fixed

- Docs: README Limits and gotchas, `docs/API.md` and the `validate` TSDoc say
  that a `validate` result can go stale: a subscribed host query that wraps
  `validate` is not re-run when time passes, so it can show an expired token as
  valid, and only a call from a mutation is always fresh. No runtime change.

## [0.2.0] - 2026-11-28

### Added

- The npm package ships `docs/API.md`, `CHANGELOG.md` and `llms.txt`, so coding
  agents can read docs that match the installed version from
  `node_modules/@vllnt/convex-tokens/`. `llms.txt` links shipped files
  relatively.

### Changed

- **Breaking:** `mint` rejects an empty `scope` (`INVALID_SCOPE`) and an empty
  `resourceRef` (`INVALID_RESOURCE_REF`); 0.1.0 accepted both. A client built
  with `defaultScope: ""` now throws on every mint that omits `scope`.
  Migration: pass a non-empty `scope` and either a non-empty `resourceRef` or
  none, and set `defaultScope` to a non-empty string. Tokens already minted with
  scope `""` keep it: `validate` and `revoke` still find them only when called
  with scope `""`, so pass that until they expire, or reissue them.
- **Breaking:** `mint` rejects a `tokenHash` longer than 128 characters
  (`INVALID_TOKEN_HASH`; a SHA-512 hex digest is exactly 128) and a `scope` or
  `resourceRef` longer than 256 UTF-16 code units, i.e. JavaScript string
  length (`INVALID_SCOPE` / `INVALID_RESOURCE_REF`); 0.1.0 accepted them. The
  caps add no error code: `INVALID_TOKEN_HASH` existed in 0.1.0, and the
  `scope` and `resourceRef` caps reuse the codes of the empty-value checks
  above. The `INVALID_TOKEN_HASH` message now says "64 to 128 characters
  (SHA-256 or SHA-512)". `Tokens.mint` always sends a valid hash. A
  client whose `defaultScope` is longer than 256 units throws `INVALID_SCOPE`
  on every mint that omits `scope`, while `validate`, `revoke` and `list` with
  that scope still find its old rows. Migration: keep scopes and `defaultScope`
  short, and hash a long resource id (for example to a 64-character SHA-256 hex
  string) before passing it as `resourceRef`. Rows stored earlier with a longer
  `scope` or `resourceRef` stay readable and revocable: `validate`, `list`,
  `getMetadata`, `revoke`, `prune` and the daily `pruneExpired` sweep still
  find them, no function rewrites `scope` or `resourceRef` (`revoke` only sets
  `revoked`), so such a row keeps its value until it expires and is pruned.
  Only new mints are capped.
- **Breaking:** `engines.node` is now `>=20` (was `>=18`). The lowest supported
  peer, convex 1.45, requires Node.js 20, and convex 1.49 or later require
  Node.js 22, so no supported setup ran on Node.js 18. Migration: run on
  Node.js 20 or later. The peer ranges are unchanged: `convex@^1.45.0`, and the
  optional `react@>=18`.
- Inputs that 0.1.0 accepted but that produced broken tokens or results now
  throw a `ConvexError` (see Fixed and Security): `maxTtlMs` NaN, zero or
  negative (`INVALID_TTL`), a duplicate `tokenHash` (`DUPLICATE_TOKEN_HASH`), a
  NaN `prune` `before` (`INVALID_BEFORE`) and a `tokenBytes` of `0`, NaN or a
  fraction (`INVALID_TOKEN_BYTES`). Migration: pass a `maxTtlMs` above 0, an
  integer `tokenBytes` of at least 1 and a numeric `before`, and mint through
  `Tokens.mint` with `tokenBytes` at 24 (the default) or more, so random tokens
  do not collide.
- Inputs that 0.1.0 already rejected with an uncoded `TypeError` or `RangeError`
  now throw a coded `ConvexError`: a NaN, negative or fractional `list` `limit`
  (`INVALID_LIMIT`) and a negative or infinite `tokenBytes`
  (`INVALID_TOKEN_BYTES`). `limit: Infinity`, which 0.1.0 treated as 1000, is
  now rejected with `INVALID_LIMIT`. Migration: pass an integer `limit` from 0,
  or omit it for 100.
- `^0.1.0` ranges do not pick up 0.2.0; update the range to `^0.2.0` to get
  these fixes.
- Docs: the README follows the section layout shared by the @vllnt packages,
  with tables of every export and every error code; `docs/API.md` has one
  heading per export and method, lists the entry points and documents the error
  codes, the single-use pattern (`revoke` returns `true` for exactly one
  concurrent caller), `/test` usage in the consuming app, and the `list` order
  (tokens without a `resourceRef` first, then by `resourceRef`, each group
  oldest first). `llms.txt`, the TSDoc and the `package.json` description and
  keywords match, and the `package.json` `homepage` points to the package's
  documentation page instead of the GitHub README.
- Internal: CI and publishing set up pnpm through Corepack, publish a canary on
  every push to `main` and test the packed package; there is no update bot.

### Fixed

- `mint` rejects a `tokenHash` that already exists (`DUPLICATE_TOKEN_HASH`; a
  duplicate made `validate` and `revoke` throw for it).
- `list` rejects a NaN, negative or fractional `limit` (`INVALID_LIMIT`);
  `prune` rejects a NaN `before` (`INVALID_BEFORE`).
- `tokenBytes` below 1 or not an integer is rejected (`INVALID_TOKEN_BYTES`);
  `0` or `NaN` previously minted the empty token.
- A `tokenBytes` above 65 536 mints a token instead of throwing an uncoded
  `TypeError` or `QuotaExceededError` from `crypto.getRandomValues`, which
  fills at most 65 536 bytes per call; the token is now filled in chunks.
- `@vllnt/convex-tokens/test` now type-checks under `moduleResolution: nodenext`
  (explicit `.js` relative imports, Vite client types referenced).
- The published tarball no longer includes test files.
- `register` from `@vllnt/convex-tokens/test` accepts the host app's own schema;
  `register(convexTest(hostSchema, modules))` failed to type-check (TS2345) for
  any host schema other than the component's.
- The `INVALID_TOKEN_HASH` message points at the `Tokens` client, which
  generates and hashes the token, instead of a client hashing method that does
  not exist.
- Docs that did not match the code: the `mint` and `MIN_TTL_MS` comments now
  state that the 60 000 ms floor applies unless `maxTtlMs` is lower, in which
  case the ceiling wins (they claimed the floor always held); the `prune` and
  `revoke` comments state that `prune` deletes at most 256 rows per call and
  that `revoke` returns `true` only for the call that revoked the token; and
  `docs/API.md` no longer says every `list` limit above 1000 is clamped
  (`Infinity` and fractions throw `INVALID_LIMIT`).

### Security

- `mint` rejects a `maxTtlMs` that is NaN, zero or negative with
  `ConvexError({ code: "INVALID_TTL" })`; a NaN ceiling produced a NaN
  `expiresAt`, i.e. a token that never expired.

## [0.1.0] - 2026-09-01

### Added

- First release of `@vllnt/convex-tokens` — a hashed-secret token primitive.
- `Tokens` client: `mint` (mint-once, raw returned a single time), `validate`,
  `revoke`, `prune`, and the safe management reads `list` and `getMetadata`
  (token metadata only — never `tokenHash`).
- Hash-at-rest: only the digest of a token is stored; the raw secret is
  generated and hashed client-side with Web Crypto and never reaches the
  component. Digest algorithm is configurable per mount (`hashAlgo`: `"SHA-256"`
  default or `"SHA-512"`).
- Server-sourced time: the component computes `expiresAt` from a requested
  `ttlMs` and reads `Date.now()` inside `validate` — the client never sends a
  timestamp, so expiry cannot be forged. A non-finite `ttlMs` falls back to the
  default, so no non-expiring token can be minted.
- TTL clamped **server-side** into `[MIN_TTL_MS, maxTtlMs]`, scoping via an
  opaque `scope`, and an opaque host-owned `resourceRef` carried on each token.
- A built-in daily cron prunes expired tokens and revoked tokens past a
  retention window, in bounded self-rescheduling batches.
- Configurable client options: `defaultScope`, `defaultTtlMs`, `maxTtlMs`,
  `tokenBytes`, `hashAlgo`.

### Changed

- Treat Convex `_generated` output as CLI-owned, exclude it from formatting, and
  expose a dedicated codegen script.
- Refresh all direct dependencies to their latest compatible releases for canary
  validation.
- Require `convex@^1.45.0` and update `convex-test` to `^0.0.56`.

### Security

- Expiry is enforced from the component's own clock; there is no client-supplied
  `now` or `expiresAt` to bypass it.
- The management surface (`list`, `getMetadata`) never exposes `tokenHash`.
- **Server-side hash guard on `mint`**: the component now rejects a `tokenHash`
  argument that is not a plausible hex digest (minimum 64 characters, lowercase
  hex only — SHA-256 minimum). A misconfigured or adversarial direct caller
  cannot persist a raw token or garbage string as the stored digest. Throws
  `ConvexError({ code: "INVALID_TOKEN_HASH" })`.
- **Discriminated union on `validate` return**: `{ valid: false }` structurally
  cannot carry `resourceRef` — the failed branch has no such key at the type
  level. `ValidateResult` is now a discriminated union on `valid`.
- **`revoke` semantics clarified (transition contract)**: `revoke` returns
  `true` only if this call transitioned a token from active to revoked. A second
  call on the same token returns `false` (already revoked). This distinguishes
  "successfully revoked" from "token was already revoked".
- **`list` ceiling**: the `limit` argument is clamped to a hard ceiling of 1000
  rows. Values above the ceiling are silently clamped; `limit: 0` returns an
  empty array.
