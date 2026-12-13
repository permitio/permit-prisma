#!/usr/bin/env bash
# Checks that a GitHub release may be published to npm: its tag is v<version> for the
# version package.json declares at the tagged commit, and the tagged commit is on
# main, so only code a pull request merged is released. Run it from the repository
# root, in a clone with main's history (actions/checkout with fetch-depth: 0).
#
# Usage: check-release.sh <tag> <commit>
#
# Prints `version=<version>` and `npm_tag=<latest|next>` for GITHUB_OUTPUT: a version
# with a prerelease part (1.2.0-rc.1) is published under the `next` dist-tag.
#
# Exit codes: 0 the release may go out; 1 it may not; 2 the arguments are wrong.
set -euo pipefail

if (($# != 2)); then
  echo "usage: check-release.sh <tag> <commit>" >&2
  exit 2
fi
tag=$1
commit=$2

fail() {
  echo "::error title=Release check failed::$1"
  exit 1
}

semver='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'
if [[ ! ${tag} =~ ${semver} ]]; then
  fail "The tag '${tag}' is not v<major>.<minor>.<patch>[-<prerelease>]."
fi
if [[ ! ${commit} =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error title=Release check failed::'${commit}' is not a commit id."
  exit 2
fi

version=$(jq -r .version package.json)
if [[ ${tag} != "v${version}" ]]; then
  fail "The tag is ${tag}, but package.json at ${commit:0:12} declares ${version}. Tag v${version}, or merge a pull request that sets the version first."
fi

if ! git merge-base --is-ancestor "${commit}" origin/main; then
  fail "${commit:0:12} is not on main. Release only commits that a pull request merged."
fi

npm_tag=latest
if [[ ${version} == *-* ]]; then
  npm_tag=next
fi
echo "Releasing ${version} from ${commit:0:12} under the npm dist-tag ${npm_tag}." >&2
echo "version=${version}"
echo "npm_tag=${npm_tag}"
