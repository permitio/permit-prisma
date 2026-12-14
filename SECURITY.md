# Security policy

## Reporting a security issue

Report security issues in `@permitio/permit-prisma` privately, through GitHub's private
reporting: open <https://github.com/permitio/permit-prisma/security/advisories/new> (the
**Security** tab of this repository, then **Report a vulnerability**). Please don't open a public
issue, pull request or discussion for it.

Include what you can of:

- the `@permitio/permit-prisma` version, and your Node.js, Prisma and `permitio` versions;
- the extension options that matter (leave out the API key and other secrets);
- the steps that show the issue, and what they lead to.

The maintainers follow up in the report, and may ask you there for more detail. When a reported
issue is confirmed, its fix is released, and a GitHub security advisory for it is published with
the release that has the fix. Please keep the issue private until then.

## Supported versions

The package is at 0.x: fixes, security fixes included, go to the latest release only.

| Version        | Supported |
| -------------- | --------- |
| latest 0.x     | Yes       |
| older releases | No        |

It runs on Node.js 22.13 or later with Prisma 6 or 7.

## Scope

This policy covers the `@permitio/permit-prisma` package, the code in this repository. Report an
issue in one of these in its own repository instead:

- the Node.js SDK (`permitio`), which this package calls:
  <https://github.com/permitio/permit-node/security/advisories/new>;
- the PDP: <https://github.com/permitio/PDP/security/advisories/new>.

For an issue in the Permit cloud service, or when you are not sure where the issue is, report it
here.

## Verifying a release

Releases are published to npm by this repository's `.github/workflows/release.yml`, through npm
[trusted publishing][trusted], which uses no npm token, and carry an npm
[provenance attestation][provenance] that names the repository and the workflow that published
them. To check the installed packages of a project:

```sh
npm audit signatures
```

Releases up to 0.0.2 were published with an npm token and have no provenance.

## Dependency advisories

The runtime dependencies (`permitio` and `winston`) are ranges, so your installer picks their
releases. CI audits this repository's lockfile with `npm audit` and osv-scanner on every pull
request that changes it and every week, and dependency review fails a pull request that adds a
dependency version with a HIGH or CRITICAL advisory. To clear an advisory in a dependency before
the next release, install the dependency's fixed release yourself, if the ranges allow it; when
they block it, open a regular issue.

## Using the extension securely

- The Permit API key goes to the Permit API and to the PDP with every request. Keep it in a
  secret store or the environment, not in source code. Reach a PDP on another host over HTTPS.
- The extension logs nothing but sync failures unless `debug` is on. With `debug` on it logs every
  check it sends, with user keys, resource keys and attributes, and the permissions it fetches for
  data filtering. It never logs the API key.
- A permission check that fails (the PDP unreachable, for example) denies the query: the extension
  throws `PermitError`, or the lookup's own error for data filtering.
- With automatic checks on, a query with no user fails with `PermitError`. Scope the user per
  request, with a `prisma.$forUser(user)` client or inside `prisma.$permit.withUser(user, ...)`.
  0.0.x's `setUser()` set one user for every request on the client and is removed.
- With resource or attribute sync on, a `create`, `update` or `delete` is checked before it
  runs. Up to 0.0.x the instance was checked again after the write, so a denial there left the
  write in place.
- Field masking (`fieldMasking`) fails closed: with no user, or when the permission lookup
  fails, it masks every masked field. It does not stop filtering or sorting on a masked field,
  and raw queries bypass the extension (README.md, Field Masking).

[trusted]: https://docs.npmjs.com/trusted-publishers
[provenance]: https://docs.npmjs.com/generating-provenance-statements
