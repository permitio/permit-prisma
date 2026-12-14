# CLAUDE.md

`@permitio/permit-prisma`: a Prisma Client extension that checks queries with Permit.io. ESM,
Node.js 22.13+, Prisma 6 or 7 (peer dependency). README.md is the user guide; CONTRIBUTING.md
has setup, checks and the release process.

## Commands

- `npm ci` (install scripts are off in `.npmrc`)
- `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test`, `npm run build`
- `prek run --all-files` runs every hook CI runs

## Rules

- Zero warnings from oxlint, oxfmt, tsc and vitest. Fix a warning rather than silence it; an
  exemption in `.oxlintrc.json` names the files and says why.
- Imports between source files go through `#src/<file>.js`, never a relative path.
- Dependencies: dev tools at exact versions, runtime dependencies as ranges with a floor, every
  version at least 7 days old (security fixes excepted).
- Every behaviour change comes with a test that fails without it.
- A query's user comes only from a `$forUser` client or an enclosing `withUser`; both reach
  `handleOperation` in `src/extension.ts`. Never keep a user in shared state.
- `example/` is its own npm project (Prisma 7); the root linters cover it, and CI type-checks it.
- `npm run test:integration` needs PostgreSQL at `DATABASE_URL` (CONTRIBUTING.md).
- Never publish to npm by hand: releases go through `.github/workflows/release.yml`.
