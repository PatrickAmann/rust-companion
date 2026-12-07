#!/usr/bin/env bash
# Builds the release tarball rust-companion-<version>-linux-x64.tar.gz plus .sha256.
# Usage: scripts/build-release.sh [<output-dir>]   (default: release/)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "${1:-$root/release}"
out=$(cd "${1:-$root/release}" && pwd)
cd "$root"

version=$(node -p "require('./package.json').version")
node_major=$(node -p "process.versions.node.split('.')[0]")
name="rust-companion-$version"
tarball="$name-linux-x64.tar.gz"

if [[ -n $(git status --porcelain) ]]; then
  echo "build-release.sh: warning: working tree has uncommitted changes; the tarball is not reproducible from a commit" >&2
fi

corepack pnpm install --frozen-lockfile
rm -rf dist # no stale files from earlier builds in the tarball
corepack pnpm build

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
pkg="$stage/$name"
mkdir -p "$pkg/deploy"
cp -r dist drizzle proto assets "$pkg/"
cp package.json pnpm-lock.yaml LICENSE "$pkg/"
cp deploy/rust-companion@.service deploy/install.sh deploy/README.md "$pkg/deploy/"
echo "$version" >"$pkg/VERSION"
echo "$node_major" >"$pkg/NODE_MAJOR"

# Production dependencies (incl. native better-sqlite3 for this Node) fresh from the lockfile;
# the @piscord/bot tarball is unpacked into node_modules, vendor/ does not belong into the package.
mkdir "$pkg/vendor"
cp vendor/*.tgz "$pkg/vendor/"
(cd "$pkg" && corepack pnpm install --prod --frozen-lockfile)
rm -rf "$pkg/vendor" "$pkg/pnpm-lock.yaml"
rm -f "$pkg/node_modules/.modules.yaml" # contains a timestamp

# Keep only the prebuild for linux-x64 (glibc) and make sure it still loads.
sqlite="$pkg/node_modules/better-sqlite3"
find "$sqlite/prebuilds" -type f ! -name linux-x64.node -delete
(cd "$pkg" && node -e "new (require('better-sqlite3'))(':memory:').close()")

# Keep only the @napi-rs/canvas binary for linux-x64 (glibc) and make sure it loads.
for dir in "$pkg"/node_modules/.pnpm/@napi-rs+canvas-*; do
  [[ $dir == *@napi-rs+canvas-linux-x64-gnu@* ]] || rm -rf "$dir"
done
find "$pkg/node_modules/@napi-rs/canvas/node_modules/@napi-rs" -mindepth 1 -maxdepth 1 ! -name 'canvas-linux-x64-gnu' -exec rm -rf {} + 2>/dev/null || true
(cd "$pkg" && node -e "require('@napi-rs/canvas').createCanvas(1, 1)")

mkdir -p "$out"
# Reproducible archive: sorted entries, fixed owner, commit time as mtime, no gzip timestamp.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$(git log -1 --format=%ct)" -C "$stage" -cf - "$name" | gzip -n >"$out/$tarball"
(cd "$out" && sha256sum "$tarball" >"$tarball.sha256")
echo "$out/$tarball"
