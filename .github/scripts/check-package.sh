#!/usr/bin/env bash
# Checks the npm tarball that `npm pack` built, as a user would get it: it holds only
# the build, package.json, README.md and LICENSE; it installs into an empty project;
# `import` and `require` both load it; and a strict TypeScript consumer type-checks
# against its declarations. Run it from the repository root, whose package.json gives
# the @prisma/client, typescript and @types/node versions the consumer installs. The
# consumer project is left in RUNNER_TEMP (or TMPDIR), which the runner discards.
#
# Usage: check-package.sh <tarball>
#
# Exit codes: 0 the package is good; 1 a check failed; 2 the arguments are wrong.
set -euo pipefail

if (($# != 1)) || [[ ! -f $1 ]]; then
  echo "usage: check-package.sh <tarball>" >&2
  exit 2
fi
tarball=$(realpath "$1")
scripts=$(dirname "$(realpath "$0")")

fail() {
  echo "::error title=Package check failed::$1"
  exit 1
}

files=$(tar -tzf "${tarball}")
unexpected=$(grep -vxE 'package/(package\.json|README\.md|LICENSE|dist/[a-z-]+\.(js|d\.ts))' \
  <<<"${files}" || true)
if [[ -n ${unexpected} ]]; then
  fail "The tarball holds files users do not need: ${unexpected//$'\n'/, }"
fi
for required in package/package.json package/dist/index.js package/dist/index.d.ts; do
  if ! grep -qx "${required}" <<<"${files}"; then
    fail "The tarball has no ${required#package/}."
  fi
done
echo "The tarball holds $(grep -c . <<<"${files}") files, all expected."

dev_version() {
  jq -er --arg name "$1" '.devDependencies[$name]' package.json
}
prisma=$(dev_version @prisma/client)
typescript=$(dev_version typescript)
types_node=$(dev_version @types/node)

consumer=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/permit-prisma-consumer.XXXXXX")
cp -R "${scripts}/consumer/." "${consumer}/"
(
  cd "${consumer}"
  npm install --ignore-scripts --no-audit --no-fund --save-exact \
    "${tarball}" "@prisma/client@${prisma}" "typescript@${typescript}" \
    "@types/node@${types_node}"
  node esm.mjs
  node cjs.cjs
  echo "import and require both load the package."
  npx --no-install tsc -p tsconfig.json
  echo "A strict TypeScript consumer type-checks against the package's declarations."
)
