<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `example/convex/_generated/ai/guidelines.md` first** for
important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `npx convex ai-files install`.
<!-- convex-ai-end -->

`example/convex/_generated/ai/` is gitignored, so a fresh clone has no `guidelines.md`. Convex
CLI `npx convex ai-files install` downloads it (no login or deployment needed), but it also writes
`CLAUDE.md`, `.claude/`, `.agents/` and `skills-lock.json` (the last three are gitignored, so
`git status` does not show them) and refreshes the Convex block in this file. `pnpm check:agents`
rejects `CLAUDE.md` and `.claude/`. Afterwards delete those four by name and discard the change to
this file, or skip the command and follow the Convex docs at https://docs.convex.dev instead.

# @vllnt/convex-tokens

TypeScript Convex component for expiring, revocable secret tokens stored only as SHA-256 or SHA-512
hashes: mint once, validate, revoke, scope, prune. Follows
the vllnt Component Standard (see the `oss-packages` hub `AGENTS.md`).

## Agent instructions

`AGENTS.md` is the sole agent-instruction source for this repository. Do not add
`CLAUDE.md` or `.claude` content.

## Architecture

```
src/
├── shared.ts              # constants + hashToken / generateToken / clampTtl (pure, Web Crypto)
├── test.ts                # convex-test register() helper
├── client/
│   ├── index.ts           # Tokens client class (consumer-facing API)
│   └── types.ts           # public TypeScript interfaces
├── react/
│   └── index.tsx          # optional ./react entry — useTokens hook (metadata only, no-leak)
└── component/
    ├── mutations.ts        # all mutations (mint, revoke, prune, pruneExpired)
    ├── queries.ts          # all queries (validate, list, getMetadata)
    ├── validators.ts       # shared validators
    ├── schema.ts           # sandboxed tokens table
    ├── crons.ts            # daily pruneExpired sweep
    └── convex.config.ts    # defineComponent("tokens")
```

## Ownership boundary

| Owns | Party |
|------|-------|
| Raw token generation + hashing (Web Crypto, SHA-256/SHA-512) | **Client** (`src/client/`) |
| Hash storage, lifecycle (revoked, expiresAt), expiry clock, TTL clamp | **Component** (`src/component/`) |
| Resource meaning, auth/authz, who may mint/validate/revoke | **Host app** |
| Identity of the subject (`resourceRef` is an opaque string) | **Host app** |
| React surface gating (who may call `list`) | **Host app** (re-exports the query under its auth) |

The component never sees the raw token, never authenticates, and never reads host tables.

## Key design decisions

- **Mint-once, hash-at-rest.** The raw token is generated and hashed client-side with Web Crypto
  before any Convex call; the component stores only the digest. A compromised database yields no
  usable token.
- **Server-sourced time.** `mint` computes `expiresAt` from the component's own `Date.now()` using
  the caller-supplied `ttlMs` (clamped into `[MIN_TTL_MS, maxTtlMs]`). `validate` also reads
  `Date.now()` internally. There is no client-supplied timestamp — expiry cannot be forged or
  extended by a client.
- **Server-side hash guard.** `mint` rejects any `tokenHash` shorter than 64 or longer than 128
  characters, or containing non-lowercase-hex characters, with
  `ConvexError({ code: "INVALID_TOKEN_HASH" })`. This hardens the component trust boundary against
  a misconfigured or adversarial direct caller.
- **Input validation.** `mint` rejects empty `scope`/`resourceRef`, a `scope` or `resourceRef`
  over 256 UTF-16 code units (`MAX_REF_LENGTH`, JS `string.length`; `INVALID_SCOPE` /
  `INVALID_RESOURCE_REF`), a `tokenHash` over 128 (`MAX_HASH_LENGTH`; `INVALID_TOKEN_HASH`),
  `maxTtlMs` not > 0 (NaN would mint a never-expiring token) and duplicate hashes; `list` rejects
  bad `limit`; `prune` rejects NaN `before`; `generateToken` rejects `bytes` < 1. Only `mint` checks
  lengths, so rows stored earlier with longer values stay readable. Error codes are tabled in
  `docs/API.md`.
- **`revoke` is a transition contract, not idempotent success.** Returns `true` only if this call
  moved the token from active → revoked; returns `false` if already revoked, wrong scope, or
  unknown. Callers distinguish "successfully revoked now" from "was already revoked".
- **`validate` returns a discriminated union.** `{ valid: true, resourceRef? }` or
  `{ valid: false }`. The failed branch structurally cannot carry `resourceRef` — narrowing on
  `result.valid` is the only safe access pattern.
- **`list` hard-caps at 1000 rows** (`LIST_LIMIT_MAX`). Integers above the ceiling are silently
  clamped; NaN, `Infinity`, fractions and negatives throw `INVALID_LIMIT`. Management surface
  never returns `tokenHash`.
- **No-leak React surface.** The `./react` entry exposes only token metadata (id, scope,
  resourceRef, revoked, expiresAt, createdAt). No hook returns a raw token or hash. Minting is
  always a host-wrapped mutation — the raw value is returned exactly once server-side and is
  intentionally absent from all reactive hooks.

## Conventions

- Mutations in `mutations.ts`, queries in `queries.ts` (enforced by `convexNode` from `@vllnt/eslint-config/convex-node`).
- Explicit `args` + `returns` on every Convex function.
- Host data via typed generics / host-supplied validator keyed by an opaque ref — never `v.any()` dumps.
- 100% test coverage is BLOCKING (`vitest.config.mts` thresholds).
- Runtime deps: only official `@convex-dev/*` + `@vllnt/*`.
- README, `llms.txt` and `docs/` follow the shared docs contract in
  `scripts/check-documentation.mjs`, run by `pnpm test:package` on the installed tarball. Every
  README `ts`/`tsx` example type-checks against the packed package; the Testing example also runs
  under Vitest.

## Docs sync

| Changed | Update in same commit |
|---------|----------------------|
| Public API (client methods, args, returns, error codes) | README API and Errors and fixes tables, `docs/API.md`, `llms.txt` (curated, edit by hand) |
| Config options / defaults | README Limits and gotchas, `docs/API.md` |
| Schema / tables / indexes | `docs/API.md` Schema |
| `convex@` peer dep version | `llms.txt` context line, README Compatibility |
| New capability / `./react` hook | README API table and Common tasks, `llms.txt` |
| Version bump | `CHANGELOG.md`, version badges |

Run `pnpm generate:llms` (it validates the `llms.txt` links) after any change above. `pnpm lint`
also runs `pnpm check:package` (shipped docs and their links in the tarball). Grep the old value before committing to confirm
zero stale references.

## Generated code

- Every `**/_generated/**` file is owned exclusively by Convex CLI codegen.
- Never create, edit, lint, or format generated files manually.
- Run `pnpm codegen` to regenerate them and commit the generated output unchanged.

## Foundation

This package follows @vllnt/typescript and @vllnt/eslint-config strictly. Never
turn off a tsconfig flag, add a local rule override or ignore, or use an inline
eslint config to get green. A disable comment is for one line, names the rule
and gives a reason (`// eslint-disable-next-line <rule> -- <why>`). If a rule is
wrong, fix it in @vllnt/eslint-config. `pnpm lint` and `pnpm typecheck` pass
with zero warnings.
