# Installing rust-companion on a Piscord host

rust-companion runs as one systemd service per Piscord instance, `rust-companion@<instance>`, next to `piscord@<instance>`. It only connects outward to Piscord (on the same host e.g. `ws://127.0.0.1:<port>/ws`).

It is shipped as a release tarball on [GitHub Releases](https://github.com/PatrickAmann/rust-companion/releases). The host needs no pnpm, git or build tools.

## Requirements

- Linux x64 with systemd, installation as root.
- `curl` or `wget` (only needed to download releases; not needed for a local tarball; only `curl` restricts redirects to https, `wget` does not), `tar`, `sha256sum` (coreutils).
- **Node.js in the major version the release was built with (currently 22).** Node is not part of the tarball and is not shared with Piscord: the service uses the `node` found on the host's `PATH` when you run the installer. The tarball contains a native module (`better-sqlite3`) bound to that major version; the installer refuses to install if `node` is missing or has a different major version. The map image feature adds `@napi-rs/canvas` (MIT, prebuilt Skia binary for linux-x64 glibc only, about 35 MB unpacked, tarball about 29 MB) and the bundled font `apps/bot/assets/fonts/DejaVuSans-Bold.ttf`. Inside the tarball the code lives in `packages/core` and `apps/bot`; `dist/main.js` in the package root only loads `apps/bot/dist/main.js`, so the service path is unchanged.

Debian 13 ships Node 20 through apt, which is too old: use one of the options below.

### Installing Node 22 on Debian/Ubuntu

Option A, NodeSource (system package, updated through apt):

```sh
sudo apt-get install -y ca-certificates curl gnupg
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -p process.versions.node   # 22.x.y
```

Option B, official binaries from <https://nodejs.org/dist/latest-v22.x/> (pick `node-v22.*-linux-x64.tar.xz` and verify it against `SHASUMS256.txt` on the same page):

```sh
sudo mkdir -p /opt/node22
sudo tar -xJf node-v22.*-linux-x64.tar.xz -C /opt/node22 --strip-components=1
sudo ln -sf /opt/node22/bin/node /usr/local/bin/node
```

The installer writes the absolute path of the `node` it checked into the unit (`ExecStart`). To use a different binary, run it with `RC_NODE=/path/to/node`. Under `sudo`, `secure_path` applies: Node must be in `/usr/local/bin` or `/usr/bin`, otherwise set `RC_NODE`. The path may only contain letters, digits and `/ . _ + -`. Node must not live under `/home`, `/root` or `/run/user` (the unit sets `ProtectHome=true`) or under `/tmp` or `/var/tmp` (`PrivateTmp=true`); the service would fail with 203/EXEC, and the user `rust-companion` must be allowed to execute it; the installer checks the version as that user. After upgrading Node to a new major version, install a matching rust-companion release; within a major version, Node updates need no reinstall.

## What gets installed where

| Path                                          | Content                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------- |
| `/opt/rust-companion/`                        | program and production dependencies (root-owned, replaced completely on update) |
| `/etc/systemd/system/rust-companion@.service` | systemd template unit, `ExecStart` points to the host's Node                    |
| system user `rust-companion`                  | runs the service, no login shell                                                |
| `/etc/rust-companion/` (0700, root)           | one `<instance>.env` per instance, never touched by the installer               |
| `/var/lib/rust-companion/<instance>` (0700)   | data directory per instance (`RC_DATA_DIR`), never touched by the installer     |

## First installation

Download and run the installer from the latest release (as root):

```sh
curl -fsSLO https://github.com/PatrickAmann/rust-companion/releases/latest/download/install.sh
sudo bash install.sh
```

It downloads the newest tarball plus its `.sha256` file, verifies the checksum, checks Node, installs everything above and restarts running `rust-companion@*` instances. Other ways to call it:

```sh
sudo bash install.sh --version 0.1.0                       # a specific version
sudo bash install.sh rust-companion-0.1.0-linux-x64.tar.gz # a local file; a .sha256 next to it is verified
```

On any error (checksum mismatch, failed download, missing or wrong Node) the installer prints a message to stderr, exits with 1 and leaves the existing installation untouched. If the installation succeeded but restarting an instance failed, the remaining instances are still restarted and the installer exits with 1 listing the failed ones. Wrong arguments exit with 2.

Then, for each Piscord instance `<instance>`:

1. Create the bot in Piscord and get a bot code (valid 24 h, single use):

   ```sh
   piscordctl cli <instance> bot add rust-companion
   ```

   or in the Piscord app under Settings -> Bots.

2. Create `/etc/rust-companion/<instance>.env` (root only, `chmod 600`):

   ```sh
   RC_PISCORD_URL=ws://127.0.0.1:3000/ws
   RC_DATA_DIR=/var/lib/rust-companion/<instance>
   # first start only; remove the line afterwards
   RC_BOT_CODE=<bot-code>
   ```

   The installer creates `/var/lib/rust-companion`; the service creates `<instance>` inside it (mode `0700`). If a required variable is missing, the service exits with code 2 and is not restarted.

3. Enable and start the service:

   ```sh
   sudo systemctl enable --now rust-companion@<instance>
   ```

4. Check it:

   ```sh
   journalctl -u rust-companion@<instance> -f
   ```

   Expected: `piscord: connected`. Write `!rust status` in a channel the bot can see; it answers with version, uptime and connection state. After the first successful start, delete `RC_BOT_CODE` from the env file (no restart needed). An invalid bot code ends the service with exit code 1 (message in the journal); systemd retries every 5 s until a valid code is in the env file (create a new one with `bot add`).

## Update

Run the installer again (`install.sh` or `install.sh --version <x.y.z>`). It replaces `/opt/rust-companion/`, rewrites the unit, runs `systemctl daemon-reload` and restarts every running `rust-companion@*` instance. Env files and data directories are not changed. A drop-in from a manual installation (`/etc/systemd/system/rust-companion@*.service.d/*.conf`) that sets its own `ExecStart` keeps overriding the unit; the installer prints a note for each such file but never deletes it, so remove it yourself to use the installer's Node.

## Configuration

| Variable         | Meaning                                                              |
| ---------------- | -------------------------------------------------------------------- |
| `RC_PISCORD_URL` | WebSocket URL of the Piscord instance (required)                     |
| `RC_DATA_DIR`    | data directory with `bot.key` and `rust-companion.sqlite` (required) |
| `RC_BOT_CODE`    | bot code for the first start only                                    |
| `RC_BM_TOKEN`    | Battlemetrics API token; enables the Battlemetrics module (optional) |

`RC_BM_TOKEN` is a Battlemetrics API token (create it under "Developers" in your Battlemetrics account; no RCON or organization permissions needed). Without it the module is off and the bot behaves as before. Keep it in the env file only; the bot never logs it.

Installer variables (mainly for tests): `RC_INSTALL_ROOT` (prefix for all target paths; no user creation or `chown`), `RC_SYSTEMCTL`, `RC_NODE`, `RC_RELEASE_URL` (base URL instead of the GitHub releases page; `latest` is resolved by following `<base>/latest` to `<base>/tag/v<version>`, files come from `<base>/download/v<version>/<file>`).

## Secrets and backups

Back up and protect these files (directory mode `0700`):

- `<RC_DATA_DIR>/bot.key`: the bot's identity in Piscord. Losing it means creating the bot anew.
- `<RC_DATA_DIR>/rust-companion.sqlite`: contains the Rust+ tokens and push credentials of linked accounts and the server player tokens. Stop the service before copying the file, or use `sqlite3 <file> ".backup <target>"` while it runs.
- `/etc/rust-companion/<instance>.env`: contains the bot code until it is removed.

## Linking Rust+ accounts

Members link their Rust+ account themselves: `!rust link` in a channel the bot can see. The bot sends the Facepunch login link by DM; paste the address of `app.playrust.com` with `#code=...` back into the DM. `!rust unlink` removes the link, `!rust accounts` lists links. A link is valid for 14 days; the bot reminds by DM 3 days before it expires. Tokens and push credentials are stored in `rust-companion.sqlite` (back it up like `bot.key`).

## Assigning channels

The bot does not create channels. Create channels in Piscord (e.g. `rust-info`, `rust-alarme`, `rust-events`, `rust-geraete`, `rust-team`); for private channels add the bot to the access list, otherwise it cannot see them. Channels named `rust-<role>` are used automatically. Alternatively an admin or moderator writes `!rust setup <role> [<role> ...]` in the desired channel (roles `info`, `alarme`, `events`, `geraete`, `team`); `!rust setup` without a role shows the assignment. The bot reports missing roles once at start in the first text channel.
