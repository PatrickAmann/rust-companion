#!/usr/bin/env bash
# Baut den Release-Tarball rust-companion-<version>-linux-x64.tar.gz samt .sha256.
# Aufruf: scripts/build-release.sh [<ausgabeordner>]   (Standard: release/)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "${1:-$root/release}"
out=$(cd "${1:-$root/release}" && pwd)
cd "$root"

version=$(node -p "require('./package.json').version")
node_major=$(node -p "process.versions.node.split('.')[0]")
name="rust-companion-$version"
tarball="$name-linux-x64.tar.gz"

corepack pnpm install --frozen-lockfile
corepack pnpm build

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
pkg="$stage/$name"
mkdir -p "$pkg/deploy"
cp -r dist drizzle proto "$pkg/"
cp package.json pnpm-lock.yaml LICENSE "$pkg/"
cp deploy/rust-companion@.service deploy/install.sh deploy/README.md "$pkg/deploy/"
echo "$version" >"$pkg/VERSION"
echo "$node_major" >"$pkg/NODE_MAJOR"

# Produktions-Abhängigkeiten (inkl. natives better-sqlite3 für dieses Node) frisch aus dem Lockfile;
# der @piscord/bot-Tarball wird dabei in node_modules entpackt, vendor/ gehört nicht ins Paket.
mkdir "$pkg/vendor"
cp vendor/*.tgz "$pkg/vendor/"
(cd "$pkg" && corepack pnpm install --prod --frozen-lockfile)
rm -rf "$pkg/vendor" "$pkg/pnpm-lock.yaml"

mkdir -p "$out"
tar --owner=0 --group=0 --numeric-owner -C "$stage" -czf "$out/$tarball" "$name"
(cd "$out" && sha256sum "$tarball" >"$tarball.sha256")
echo "$out/$tarball"
