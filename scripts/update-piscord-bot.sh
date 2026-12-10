#!/usr/bin/env bash
# Baut @piscord/bot im Piscord-Checkout, kopiert den Tarball nach vendor/ und passt die Abhängigkeit an.
# Aufruf: scripts/update-piscord-bot.sh <pfad-zum-piscord-repo>
set -euo pipefail

piscord=${1:?Aufruf: $0 <pfad-zum-piscord-repo>}
root=$(cd "$(dirname "$0")/.." && pwd)

pnpm -C "$piscord/packages/bot" pack --pack-destination "$piscord/packages/bot" >/dev/null
tgz=$(ls -t "$piscord"/packages/bot/piscord-bot-*.tgz | head -n 1)
name=$(basename "$tgz")

rm -f "$root"/apps/bot/vendor/piscord-bot-*.tgz
cp "$tgz" "$root/apps/bot/vendor/$name"
cd "$root"
# Der Bot nutzt das Paket; der Wurzelordner braucht es für die Tests (vi.mock auf '@piscord/bot').
pnpm -C apps/bot pkg set "dependencies.@piscord/bot=file:vendor/$name"
pnpm pkg set "devDependencies.@piscord/bot=file:apps/bot/vendor/$name"
pnpm install
echo "apps/bot/vendor/$name eingebunden"
