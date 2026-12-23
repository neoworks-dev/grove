#!/bin/sh
# What git runs after a commit or merge (`task install:hook`): rebuilds the nightly in the
# background when the commit is on main. A failed build leaves the nightly as it was and says so.
[ "$(git symbolic-ref --short -q HEAD)" = main ] || exit 0

root=$(git rev-parse --show-toplevel)
# Git hands its hooks variables that would point the build's own git calls at the wrong place.
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_PREFIX
cd "$root" || exit 0
mkdir -p .builds
log=$root/.builds/nightly.log

setsid -f sh -c '
  nice -n 19 bun scripts/install.ts nightly >"$1" 2>&1 ||
    notify-send "Grove Nightly did not build" "See $1"
' sh "$log" </dev/null >/dev/null 2>&1
