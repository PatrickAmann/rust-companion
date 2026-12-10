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
for v in packages/core apps/bot apps/desktop; do
  if [[ $(node -p "require('./$v/package.json').version") != "$version" ]]; then
    echo "build-release.sh: version in $v/package.json differs from $version" >&2
    exit 1
  fi
done
rm -rf packages/core/dist apps/bot/dist # no stale files from earlier builds in the tarball
corepack pnpm build

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
pkg="$stage/$name"
# The tarball is the workspace without sources: packages/core (dist, drizzle, proto) and apps/bot (dist, assets).
mkdir -p "$pkg/deploy" "$pkg/packages/core" "$pkg/apps/bot" "$pkg/dist"
cp -r packages/core/dist packages/core/drizzle packages/core/proto packages/core/package.json "$pkg/packages/core/"
cp -r apps/bot/dist apps/bot/assets apps/bot/package.json "$pkg/apps/bot/"
cp package.json pnpm-workspace.yaml pnpm-lock.yaml LICENSE "$pkg/"
# deploy/install.sh and the systemd unit start dist/main.js in the package root.
echo "import '../apps/bot/dist/main.js';" >"$pkg/dist/main.js"
cp deploy/rust-companion@.service deploy/install.sh deploy/README.md "$pkg/deploy/"
echo "$version" >"$pkg/VERSION"
echo "$node_major" >"$pkg/NODE_MAJOR"

# Production dependencies (incl. native better-sqlite3 for this Node) fresh from the lockfile;
# the @piscord/bot tarball is unpacked into node_modules, vendor/ does not belong into the package.
mkdir "$pkg/apps/bot/vendor"
cp apps/bot/vendor/*.tgz "$pkg/apps/bot/vendor/"
(cd "$pkg" && corepack pnpm install --prod --frozen-lockfile)
rm -rf "$pkg/apps/bot/vendor" "$pkg/pnpm-lock.yaml"
rm -f "$pkg/node_modules/.modules.yaml" # contains a timestamp

# Keep only the prebuild for linux-x64 (glibc) and make sure it still loads.
core="$pkg/packages/core"
sqlite=$(cd "$core/node_modules/better-sqlite3" && pwd -P)
find "$sqlite/prebuilds" -type f ! -name linux-x64.node -delete
(cd "$core" && node -e "new (require('better-sqlite3'))(':memory:').close()")

# Keep only the @napi-rs/canvas binary for linux-x64 (glibc) and make sure it loads.
for dir in "$pkg"/node_modules/.pnpm/@napi-rs+canvas-*; do
  [[ $dir == *@napi-rs+canvas-linux-x64-gnu@* ]] || rm -rf "$dir"
done
find "$pkg/node_modules/.pnpm" -path '*/node_modules/@napi-rs/canvas-*' -type l ! -name canvas-linux-x64-gnu -delete
# Render once from apps/bot/dist/: loads the binary and the font from assets/.
(cd "$pkg/apps/bot" && node --input-type=module -e "
import { createCanvas } from '@napi-rs/canvas';
import { renderMap } from './dist/mapimage.js';
const jpg = await createCanvas(1, 1).encode('jpeg', 80);
const out = await renderMap({ jpg, width: 1, height: 1, oceanMargin: 0, mapSize: 1000, team: [{ name: 'Smoke', x: 500, y: 500, online: true, alive: true }], markers: [] });
if (out[0] !== 0xff) throw new Error('no jpeg');
")

mkdir -p "$out"
# Reproducible archive: sorted entries, fixed owner, commit time as mtime, no gzip timestamp.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$(git log -1 --format=%ct)" -C "$stage" -cf - "$name" | gzip -n >"$out/$tarball"
(cd "$out" && sha256sum "$tarball" >"$tarball.sha256")
echo "$out/$tarball"
