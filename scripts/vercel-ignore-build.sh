#!/bin/sh
# Decides whether Vercel builds a project. Both vercel.json files run it as
# their "ignoreCommand". Vercel skips the build when this exits 0 and builds
# when it exits 1, so it only ever exits with one of those two.
#
# Usage: sh scripts/vercel-ignore-build.sh <git pathspec>...
# The pathspecs name the files the project is built from.
#
# It compares against the last successful deployment on this branch
# (VERCEL_GIT_PREVIOUS_SHA), not just the commit before this one. So:
# - a new project's first deployment always builds,
# - a change whose deployment failed is built again with the next commit,
# - "Redeploy" in the dashboard always builds.
# When in doubt, it builds: a wasted build costs a minute, a skipped one
# leaves the site out of date.

previous="$VERCEL_GIT_PREVIOUS_SHA"

if [ -z "$previous" ]; then
  echo "No successful deployment on this branch yet, so building."
  exit 1
fi

# Vercel clones only the last 10 commits, so the last deployed one may be
# missing from the clone.
if ! git cat-file -e "$previous^{commit}" 2>/dev/null; then
  echo "Last deployed commit $previous is not in the clone, so building."
  exit 1
fi

if [ "$(git rev-parse "$previous^{commit}")" = "$(git rev-parse HEAD)" ]; then
  echo "Redeploying the same commit, so building."
  exit 1
fi

if git diff --quiet "$previous" HEAD -- "$@"; then
  echo "Nothing this project uses changed since $previous, so skipping."
  exit 0
fi

echo "Files this project uses changed since $previous, so building."
exit 1
