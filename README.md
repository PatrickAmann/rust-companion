# rust-companion

Rust+-Companion-Bot für [Piscord](https://piscord.de): Team-Infos, In-Game-Events, Smart Devices und Serverdaten aus Rust direkt in Piscord-Kanälen. Inspiriert von [RustPlusPlus](https://github.com/alexemanuelol/rustplusplus), ohne Pflicht-Abhängigkeit von Battlemetrics.

Status: Gerüst (Dienst mit `!rust status`). Siehe `docs/PLAN.md` und `docs/RESEARCH-datenquellen.md`.

## Entwicklung und Betrieb

Node >= 22, pnpm. `pnpm install`, `pnpm build`, `pnpm test`. Der Dienst liest `RC_PISCORD_URL`, `RC_DATA_DIR` und (nur beim ersten Start) `RC_BOT_CODE`; Installation als systemd-Dienst aus dem Release-Tarball (ohne pnpm/git/Build auf dem Host): Anleitung in [`deploy/README.md`](deploy/README.md) (englisch), Releases unter <https://github.com/PatrickAmann/rust-companion/releases>. Das Repo ist ein pnpm-Workspace: `packages/core` (Kern) und `apps/bot` (Bot für Piscord); alle Befehle laufen im Wurzelordner. `@piscord/bot` liegt als Tarball in `apps/bot/vendor/` (aktualisieren mit `scripts/update-piscord-bot.sh`). Befehle und Layout: `CLAUDE.md`.

## Lizenz

[MIT](LICENSE). Ausgenommen sind Dateien mit eigenem Lizenzvermerk: `packages/core/proto/rustplus.proto` stammt aus rustplus.js (MIT, `packages/core/proto/LICENSE-rustplus`), `apps/bot/vendor/piscord-bot-*.tgz` gehört zu Piscord und fällt nicht unter diese Lizenz.
