# rust-companion auf dem Piscord-Host installieren

Ein Dienst `rust-companion@<instanz>` je Piscord-Instanz, neben `piscord@<instanz>`. Er verbindet sich nur ausgehend zu Piscord (auf demselben Host z. B. `ws://127.0.0.1:<port>/ws`). Voraussetzung: Node >= 22 unter `/usr/bin/node` (sonst `ExecStart` in der Unit anpassen).

## 1. Benutzer und Programm

```sh
sudo useradd --system --home-dir /var/lib/rust-companion --create-home --shell /usr/sbin/nologin rust-companion

# Quellen nach /opt/rust-companion, dann bauen (pnpm über corepack)
sudo git clone <repo-url> /opt/rust-companion
cd /opt/rust-companion
sudo corepack pnpm install --frozen-lockfile
sudo corepack pnpm build
sudo chown -R root:root /opt/rust-companion
```

`@piscord/bot` kommt aus `vendor/piscord-bot-<Version>.tgz`; das Piscord-Repo wird nicht gebraucht.

## 2. Bot in Piscord anlegen

Bot-Code erzeugen (24 h gültig, einmalig):

```sh
piscordctl cli <instanz> bot add rust-companion
```

oder in der Piscord-App unter Einstellungen -> Bots.

## 3. Konfiguration

`/etc/rust-companion/<instanz>.env` (nur für root lesbar, `chmod 600`):

```sh
RC_PISCORD_URL=ws://127.0.0.1:3000/ws
RC_DATA_DIR=/var/lib/rust-companion/<instanz>
# nur für den ersten Start; danach die Zeile entfernen
RC_BOT_CODE=<bot-code>
```

`RC_DATA_DIR` wird mit Rechten `0700` angelegt und enthält `bot.key` (Identität des Bots, sichern!) und `rust-companion.sqlite`. Fehlt eine Pflichtvariable, beendet sich der Dienst mit Exit-Code 2.

## 4. Dienst aktivieren

```sh
sudo install -m 644 /opt/rust-companion/deploy/rust-companion@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rust-companion@<instanz>
```

Nach dem ersten erfolgreichen Start `RC_BOT_CODE` aus der env-Datei löschen (kein Neustart nötig).

## 5. Prüfen

```sh
journalctl -u rust-companion@<instanz> -f
```

Erwartet: `piscord: connected`. In einem Kanal, den der Bot sieht, `!rust status` schreiben: Der Bot antwortet mit Version, Laufzeit und Verbindungsstatus. Ein ungültiger Bot-Code beendet den Dienst mit Exit-Code 1 (Meldung im Journal); systemd startet ihn alle 5 s neu, bis ein gültiger Code in der env-Datei steht (neuen Code mit `bot add` erzeugen). Konfigurationsfehler (Exit-Code 2) werden nicht neu gestartet.

## Update

```sh
cd /opt/rust-companion && sudo git pull && sudo corepack pnpm install --frozen-lockfile && sudo corepack pnpm build
sudo systemctl restart rust-companion@<instanz>
```

## 6. Rust+-Accounts koppeln

Mitglieder koppeln ihren Rust+-Account selbst: `!rust link` in einem Kanal, den der Bot sieht. Der Bot schickt per DM den Facepunch-Login-Link; die Adresse von `app.playrust.com` mit `#code=…` zurück in die DM einfügen. `!rust unlink` entfernt die Kopplung, `!rust accounts` listet sie. Die Kopplung gilt 14 Tage; 3 Tage vor Ablauf erinnert der Bot per DM. Token und Push-Zugangsdaten liegen in `rust-companion.sqlite` (Ordner mit Rechten 0700; sichern wie `bot.key`).

## 7. Kanäle zuordnen

Der Bot legt keine Kanäle an. Lege in Piscord Kanäle an (z. B. `rust-info`, `rust-alarme`, `rust-events`, `rust-geraete`, `rust-team`); bei privaten Kanälen den Bot in die Zugangsliste aufnehmen, sonst sieht er sie nicht. Kanäle mit dem Namen `rust-<rolle>` nutzt der Bot von selbst. Alternativ schreibt ein Admin oder Moderator im gewünschten Kanal `!rust setup <rolle> [<rolle> …]` (Rollen `info`, `alarme`, `events`, `geraete`, `team`); `!rust setup` ohne Rolle zeigt die Zuordnung. Fehlende Rollen meldet der Bot beim Start einmal im ersten Textkanal.
