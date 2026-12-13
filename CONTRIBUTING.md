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

| Command                | What it does                                                                |
| ---------------------- | --------------------------------------------------------------------------- |
| `npm run lint`         | oxlint, at zero warnings                                                    |
| `npm run format:check` | oxfmt (`npm run format` rewrites the files)                                 |
| `npm run typecheck`    | TypeScript, strict                                                          |
| `npm test`             | the unit tests (vitest); `npx vitest run --coverage` gates coverage         |
| `npm run build`        | compiles `src/` to `dist/`                                                  |
| `prek run --all-files` | every hook: the above, plus actionlint, zizmor, gitleaks, shellcheck, typos |

CI (`.github/workflows/ci.yml`) runs all of them on every pull request, the tests on Node.js
22.13.0, 24 and 26 and on the lowest supported Prisma (6.0.0), and checks the packed package as a
user would install it (`.github/scripts/check-package.sh`). Its `CI` job is the check the `main`
branch requires.

Source files import each other through `#src/` (package.json `imports`), never by relative path.
Tests sit next to the code they test, as `*.test.ts`.

## Releasing

1. Open a pull request that sets the new `version` in `package.json` (and `package-lock.json`,
   with `npm version <version> --no-git-tag-version`), and merge it.
2. On GitHub, draft a release on `main` with a new tag `v<version>`, for example `v0.1.0`. A
   version with a prerelease part (`v0.1.0-rc.1`) is published under the npm dist-tag `next`.
3. Publish the release. `.github/workflows/release.yml` checks that the tag matches
   `package.json` and the commit is on `main`, runs CI again, builds and checks the package, and
   then waits for an R&D maintainer to approve the `npm` environment. On approval it publishes
   the checked tarball to npm through trusted publishing, with provenance.
