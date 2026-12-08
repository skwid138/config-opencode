#!/bin/zsh -f
emulate -L zsh
setopt errexit nounset pipefail

SCRIPT_PATH="${0:A}"

usage() {
  cat <<'EOF'
Usage: launch.zsh <prepare|refresh|new|resume|cancel> --lane reliability [options]

Operations:
  prepare   Create isolated runtime roots and deploy reviewed profile files.
  refresh   Copy reviewed profile files into the isolated runtime.
  new       Start an owner-approved assignment in the reliability worktree.
  resume    Resume only a validated, previously bound native session.
  cancel    Send a bounded interrupt to the active launcher process.

Required selection:
  --lane reliability
  --worktree PATH
  --assignment PATH

Use --help for this usage summary. Model execution requires separate owner
authentication and validation, which this setup phase does not perform.
EOF
}

if (( $# == 1 )) && [[ "$1" == ("--help"|"-h") ]]; then
  usage
  exit 0
fi

NODE_BIN="$(whence -p node 2>/dev/null || true)"
if [[ -z "$NODE_BIN" ]]; then
  print -u2 -- "Node.js is required; no dependencies will be installed automatically"
  exit 3
fi
NODE_BIN="${NODE_BIN:A}"
PROFILE_ROOT="${SCRIPT_PATH:h}"
SAFE_PATH="${NODE_BIN:h}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

if [[ -z "${HOME:-}" ]]; then
  print -u2 -- "HOME must be set"
  exit 2
fi

exec /usr/bin/env -i \
  HOME="$HOME" \
  USER="${USER:-}" \
  PATH="$SAFE_PATH" \
  AUTONOMOUS_PROFILE_ROOT="$PROFILE_ROOT" \
  "$NODE_BIN" "$PROFILE_ROOT/lib/launcher.mjs" "$@"
