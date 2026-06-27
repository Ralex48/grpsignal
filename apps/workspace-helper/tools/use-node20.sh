#!/bin/sh
set -eu

find_nvmrc() {
  dir=$(pwd)
  while [ "$dir" != "/" ]; do
    if [ -f "$dir/.nvmrc" ]; then
      printf "%s\n" "$dir/.nvmrc"
      return 0
    fi
    dir=$(dirname "$dir")
  done
  return 1
}

nvmrc_path=$(find_nvmrc || true)
requested_version="${GROUPSIGNAL_NODE_VERSION:-}"
if [ -z "$requested_version" ] && [ -n "$nvmrc_path" ]; then
  requested_version=$(sed -n '1{s/[[:space:]]//g;p;q;}' "$nvmrc_path")
fi
if [ -z "$requested_version" ]; then
  requested_version="20.20.2"
fi

node_version="${requested_version#v}"
nvm_node_bin="$HOME/.nvm/versions/node/v$node_version/bin"
if [ -x "$nvm_node_bin/node" ]; then
  PATH="$nvm_node_bin:$PATH"
  export PATH
fi

actual_version=$(node -p "process.versions.node" 2>/dev/null || printf "0.0.0")
actual_major=${actual_version%%.*}
case "$actual_major" in
  ""|*[!0-9]*) actual_major=0 ;;
esac

if [ "$actual_major" -lt 20 ]; then
  printf "%s\n" "Workspace Helper requires Node >=20." >&2
  printf "%s\n" "Requested Node: v$node_version" >&2
  printf "%s\n" "Found Node: ${actual_version:-none} at $(command -v node 2>/dev/null || printf "not found")" >&2
  printf "%s\n" "Run: nvm install $node_version && nvm use $node_version" >&2
  printf "%s\n" "If /usr/local/bin/node is still v14, keep nvm's bin path before /usr/local/bin or remove the old system Node." >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  exit 0
fi

exec "$@"
