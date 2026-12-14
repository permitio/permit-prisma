# Contributing

## Setup

You need Node.js 22.13 or later; `.nvmrc` names the version CI uses (`nvm use`). Then:

```sh
npm ci
prek install   # runs .pre-commit-config.yaml's hooks on every commit
```

`.npmrc` sets the install rules: no install scripts, exact versions for new dependencies, and no
version published less than 7 days ago (install a newer security fix with
`--min-release-age=0`).

## Checks before you commit

| Command                    | What it does                                                                |
| -------------------------- | --------------------------------------------------------------------------- |
| `npm run lint`             | oxlint, at zero warnings                                                    |
| `npm run format:check`     | oxfmt (`npm run format` rewrites the files)                                 |
| `npm run typecheck`        | TypeScript, strict                                                          |
| `npm test`                 | the unit tests (vitest); `npx vitest run --coverage` gates coverage         |
| `npm run test:integration` | field masking against PostgreSQL (see below)                                |
| `npm run build`            | compiles `src/` to `dist/`                                                  |
| `prek run --all-files`     | every hook: the above, plus actionlint, zizmor, gitleaks, shellcheck, typos |

CI (`.github/workflows/ci.yml`) runs all of them on every pull request, the tests on Node.js
22.13.0, 24 and 26 and on the lowest supported Prisma (6.0.0), and checks the packed package as a
user would install it (`.github/scripts/check-package.sh`). Its `CI` job is the check the `main`
branch requires.

Source files import each other through `#src/` (package.json `imports`), never by relative path.
Unit tests sit next to the code they test, as `*.test.ts`.

## Integration tests

`test/integration/` runs field masking through the built package against PostgreSQL, with a
stub PDP. `npm run test:integration` generates the Prisma Client, pushes the schema to
`DATABASE_URL`, builds, type-checks the tests and runs them. Locally, with a throwaway
PostgreSQL container (remove it with Docker when you are done):

```sh
docker run -d --name permit-prisma-it-postgres -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:18
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/postgres npm run test:integration
```

CI's Integration job runs them on every pull request.

## Examples

`example/` is a separate npm project (Prisma 7, PostgreSQL) with runnable examples; its
README.md says how to run them against a Permit environment. The root linters and formatter
cover it, and CI's Examples job type-checks it against the built package.

## Releasing

1. Open a pull request that sets the new `version` in `package.json` (and `package-lock.json`,
   with `npm version <version> --no-git-tag-version`), and merge it.
2. On GitHub, draft a release on `main` with a new tag `v<version>`, for example `v0.1.0`. A
   version with a prerelease part (`v0.1.0-rc.1`) is published under the npm dist-tag `next`.
3. Publish the release. `.github/workflows/release.yml` checks that the tag matches
   `package.json` and the commit is on `main`, runs CI again, builds and checks the package, and
   then waits for the `npm` environment's required reviewer to approve. On approval it publishes
   the checked tarball to npm through trusted publishing, with provenance.
