# Installing rust-companion on a Piscord host

rust-companion runs as one systemd service per Piscord instance, `rust-companion@<instance>`, next to `piscord@<instance>`. By default it only connects outward to Piscord (on the same host e.g. `ws://127.0.0.1:<port>/ws`). Optionally it also serves a small HTTP API for the desktop app (the "companion server", see [Companion server API](#companion-server-api-optional)); it can then also run without Piscord.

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

   Expected: `piscord: connected`. Write `!rust status` in a channel the bot can see; it answers with version, uptime and connection state. After the first successful start, delete `RC_BOT_CODE` from the env file (no restart needed). An invalid bot code from the env file ends the service with exit code 1 (message in the journal); systemd retries every 5 s until a valid code is in the env file (create a new one with `bot add`).

   With the companion server API (`RC_API_LISTEN`, see below) you can skip `RC_BOT_CODE`: an operator enters the bot code in the desktop app instead (settings "Companion-Server", section "Piscord", since RCP-0059), and turns the Piscord connection on and off there. See [Piscord from the app](#piscord-from-the-app-since-rcp-0059).

## Update

Run the installer again (`install.sh` or `install.sh --version <x.y.z>`). It replaces `/opt/rust-companion/`, rewrites the unit, runs `systemctl daemon-reload` and restarts every running `rust-companion@*` instance. Env files and data directories are not changed. A drop-in from a manual installation (`/etc/systemd/system/rust-companion@*.service.d/*.conf`) that sets its own `ExecStart` keeps overriding the unit; the installer prints a note for each such file but never deletes it, so remove it yourself to use the installer's Node.

## Configuration

| Variable               | Meaning                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RC_PISCORD_URL`       | WebSocket URL of the Piscord instance; without it the service runs without chat (needs the API)                                                                        |
| `RC_DATA_DIR`          | data directory with `bot.key` and `rust-companion.sqlite` (required)                                                                                                   |
| `RC_BOT_CODE`          | bot code for the first start only (with the API an operator can enter it in the app instead, RCP-0059)                                                                 |
| `RC_BM_TOKEN`          | Battlemetrics API token; enables the Battlemetrics module (optional)                                                                                                   |
| `RC_API_LISTEN`        | `<host>:<port>` for the companion server API, e.g. `127.0.0.1:8787` (optional, default: no listen)                                                                     |
| `RC_API_PUBLIC_URL`    | public address of the API behind the reverse proxy, e.g. `https://companion.example.org` (only with `RC_API_LISTEN`; enables sign-in with Steam)                       |
| `RC_API_JOIN_CODE`     | no longer used since RCP-0060 (admission via the in-game team); if still set, the service logs a notice at start (without the value) and ignores it                    |
| `RC_STEAM_KEY`         | Steam Web API key of the operator, 20 to 64 letters and digits (secret; optional, only with `RC_API_LISTEN`): resolves SteamIDs and profile URLs for all members       |
| `RC_API_TEAM_KEY_FILE` | absolute path of the team key file instead of `<RC_DATA_DIR>/team.key` (optional, only with sign-in with Steam; the directory must exist)                              |
| `RC_API_CODE_KEY_FILE` | absolute path of the door code key file instead of `<RC_DATA_DIR>/codes.key` (optional, only with sign-in with Steam; the directory must exist)                        |
| `RC_API_OPERATORS`     | comma-separated SteamID64 of operators (optional, only with `RC_API_LISTEN`): they may set up the server from the app and are admitted on sign-in (RCP-0057, RCP-0060) |

At least one of `RC_PISCORD_URL` and `RC_API_LISTEN` is required; with neither, the service exits with code 2 (it would have nothing to do).

`RC_BM_TOKEN` is a Battlemetrics API token (create it under "Developers" in your Battlemetrics account; no RCON or organization permissions needed). Without it the module is off and the bot behaves as before. Keep it in the env file only; the bot never logs it.

Installer variables (mainly for tests): `RC_INSTALL_ROOT` (prefix for all target paths; no user creation or `chown`), `RC_SYSTEMCTL`, `RC_NODE`, `RC_RELEASE_URL` (base URL instead of the GitHub releases page; `latest` is resolved by following `<base>/latest` to `<base>/tag/v<version>`, files come from `<base>/download/v<version>/<file>`).

## Secrets and backups

Back up and protect these files (directory mode `0700`):

- `<RC_DATA_DIR>/bot.key`: the bot's identity in Piscord. Losing it means creating the bot anew (a new bot code, from the env file or from the app). A bot code entered in the app creates a new identity and replaces this file once Piscord accepts the code; a temporary `bot.key.new` exists only while the code is redeemed. The Piscord on/off switch is stored in the database (`rust_state`).
- `<RC_DATA_DIR>/rust-companion.sqlite`: contains the Rust+ tokens and push credentials of linked accounts and the server player tokens. Stop the service before copying the file, or use `sqlite3 <file> ".backup <target>"` while it runs.
- `/etc/rust-companion/<instance>.env`: contains the bot code until it is removed. A leftover `RC_API_JOIN_CODE` is no longer used (RCP-0060); remove it.
- `<RC_DATA_DIR>/team.key` (only with sign-in with Steam, or the file in `RC_API_TEAM_KEY_FILE`): key for the hashed team reports. Losing it makes all stored team reports useless until the apps report again (within 15 minutes). By default it lies next to the database: the hashing only protects the SteamIDs of other team members if the database leaks **alone** (e.g. a copied backup of `rust-companion.sqlite`); whoever gets the whole data directory can test known SteamIDs against it. To keep the key apart, put it elsewhere with `RC_API_TEAM_KEY_FILE` (readable for the service user only) and back it up separately.
- `<RC_DATA_DIR>/codes.key` (only with sign-in with Steam, or the file in `RC_API_CODE_KEY_FILE`): 32-byte key (mode `0600`) for the shared door codes (RCP-0055). **Back it up together with the database**: without it the stored codes cannot be read. The service creates it only while no code is stored; if it is missing while codes exist, or has the wrong size, the service keeps running, logs `api: Türcodes: Schlüsseldatei … fehlt …` and answers code requests with `503 codes_unavailable` until you restore the file. It never creates a new key over existing codes. The encryption protects the codes if the database leaks **alone**; it does not protect against the operator, nor against someone who gets the whole data directory (database and key). To keep the key apart, put it elsewhere with `RC_API_CODE_KEY_FILE` and back it up separately.

## Linking Rust+ accounts (since RCP-0057: in the desktop app, by an operator)

Rust+ accounts are linked to the service from the desktop app, by an **operator** (see [Setting up the server from the app](#setting-up-the-server-from-the-app-since-rcp-0057)): settings "Companion-Server", section "Piscord" ("Server einrichten" with services older than RCP-0059), "Rust+-Account für die Anzeige". The account is only needed for what Piscord displays (team, alarms, devices, map of the active server). The operator signs in with Facepunch in a separate window of the app; the app passes the one-time login code to the service once (in the body of a request, never in an address) and stores nothing. The service redeems it, registers push, reads the history and takes over servers and devices, as `!rust link` did before. A link is valid for 14 days. `!rust accounts` still lists links in Piscord.

`!rust link`, `!rust unlink`, `!rust server use` and `!rust main` (and a login code sent by DM) now answer with a fixed sentence pointing to the app and change nothing. Links made earlier with `!rust link` stay valid and appear in the app; their members still get the reminder DM 3 days before expiry and the "expired" DM, which now say that an operator renews the link in the app. Links made in the app get no DMs; the operator's app shows a notice 7 days before expiry and offers to renew. Tokens and push credentials are stored in `rust-companion.sqlite` (back it up like `bot.key`).

## Assigning channels

The bot does not create channels. Create channels in Piscord (e.g. `rust-info`, `rust-alarme`, `rust-events`, `rust-geraete`, `rust-team`); for private channels add the bot to the access list, otherwise it cannot see them. Channels named `rust-<role>` are used automatically. Alternatively an admin or moderator writes `!rust setup <role> [<role> ...]` in the desired channel (roles `info`, `alarme`, `events`, `geraete`, `team`); `!rust setup` without a role shows the assignment. The bot reports missing roles once at start in the first text channel.

## Piscord only displays (since RCP-0056)

The bot never changes anything in the game: it sends no `setEntityValue` and no `sendTeamMessage` over Rust+. Switching, renaming and removing devices happen in the desktop app.

- The device cards in the `geraete` channel are display only, without buttons (cards from older versions lose their buttons at the next update of the card). `!rust geraete` still lists the devices; `!rust geraet <n> name …` and `!rust geraet <n> entfernen`, and a click on a button of an old card, answer with a fixed sentence and change nothing.
- The team chat bridge only goes from the game to the `team` channel. Messages written in the `team` channel no longer go into the game and get no answer.
- The bot no longer answers `!time` in the in-game team chat; `!time` in Piscord (channel and DM) still works. In the game the desktop app answers `!time` and `!timer` (setting "Befehle im Teamchat beantworten", on by default), as long as the app of a team member runs.
- Since RCP-0057 linking accounts, choosing the active server and the main account happen in the desktop app by an operator (since RCP-0059 the active server follows the main account by itself); Piscord keeps `!rust accounts`, `!rust server`, `!rust status` (display), `!rust setup` (channel assignment) and the test alarm.

## Companion server API (optional)

With `RC_API_LISTEN` the service serves a JSON API for the desktop app: the tracked players (the same list as `!rust tracked`), their online/offline history, and tracking, untracking and regrouping. Without the variable nothing listens, exactly as before. The service records the history of tracked players on every successful Battlemetrics poll (each server once a minute, needs `RC_BM_TOKEN`), whether or not the API is on; it keeps 90 days.

- Listen on loopback only (`127.0.0.1:<port>` or `[::1]:<port>`) and put a reverse proxy in front that does TLS. The service speaks plain HTTP and never redirects; there is no CORS (the app calls it from its main process, not from a browser).
- Every request needs `Authorization: Bearer <device token>` (except the sign-in with Steam, when it is on). Missing, wrong and revoked tokens get the same `401`.
- Limits: requests with a valid device token: 60 per minute per token (burst 60), additionally 10 changes per minute per token. Requests without a valid token: 120 per minute per client address (burst 120); only these count against and are slowed by the per-address limit, so a client without a token cannot lock out devices with a valid token, even behind a reverse proxy where every request comes from the proxy's address. `429` with `Retry-After` above the limits. Request body at most 4 KiB (`application/json` only), headers 8 KiB, 5 s for the headers and 10 s to receive the whole request, connections idle for 30 s close (longer than the 15 s a Battlemetrics request may take while tracking), at most 64 connections. A response to a request whose body was not read closes the connection.
- The API never returns Rust+ tokens, player tokens, push credentials, the Battlemetrics token or SteamIDs. Changes are logged with the name of the device token (`api: <name>: getrackt <BM player ID> …`), never with the token. Rejected requests are only counted in the log (at most one line per minute), without addresses.
- If the port is in use, the service logs `api: Lauschen auf … fehlgeschlagen (EADDRINUSE), beende` and exits with 1 (systemd retries).

Endpoints (all under `/api/v1`, JSON): `GET /info`, `GET /tracker`, `GET /tracker/<bmPlayerId>/history?from=<ms>`, `POST /tracker` (`{"ref": "<BM ID, BM URL or name>", "group": "<optional>"}`; a plain number is always a Battlemetrics player ID), `DELETE /tracker/<bmPlayerId>`, `PATCH /tracker/<bmPlayerId>` (`{"group": "<name or empty>"}`). The exact response shapes are in `docs/specs/RCP-0051-companion-server-tracker.md`. With sign-in with Steam (below) also `GET /auth` and `POST /auth/token` (no device token needed, like the pages under `/auth/` outside `/api/v1`), `GET /me`, `DELETE /me/devices/<id>`, `GET /team?relay=<id>` and `PUT /team`; shapes in `docs/specs/RCP-0052-companion-server-login-team.md`.

### Tracked players per team (since RCP-0053)

There is one tracker list, kept by the companion server. Every entry belongs to a member (Steam account) and a Rust server; members see their own entries and those of their current team members (mutual team reports, see sign-in below). The desktop app tracks, untracks, regroups, renames and removes groups, searches and sets the Battlemetrics server of a Rust server, and resolves SteamIDs and Steam profile URLs (with `RC_STEAM_KEY`). The service polls every Battlemetrics server that has entries, at most once a minute each and at most 30 servers, spread over the minute; one `RC_BM_TOKEN` serves everyone. The SteamID a member enters for resolving goes to the service and Steam only; it is neither stored nor logged. Searches are limited to 10 per minute per member.

**What changes in Piscord:** Piscord only displays. `!rust track`, `!rust untrack` and `!rust bm` now answer with a fixed sentence that this happens in the app. `!rust tracked`, `!rust players`, login/logout messages in the `events` channel, the "Spieler online" card and the raid alarm lines show what the Steam account of the main Rust+ account sees on the active server: its own entries and those of its team members (marked `von <name>`). Without `RC_API_LISTEN` nothing can be tracked any more; `!rust tracked` says so when there are no entries. Device tokens from `token add` act as the main account on the active server. The main account counts as an admitted member without further checks.

**Access rules (review follow-up):** a member's history, "last login" and "this week" start at their own (or a visible team member's) earliest entry for that player. Only Rust servers where an owner of entries has a valid team report are polled; each member may have entries on at most 3 Rust servers. Changing or removing entries of team members needs both team reports to be at most 24 hours old (otherwise those entries stay untouched and the answer says so); a team member who was kicked and whose removal another member already reported loses access. An existing Battlemetrics mapping can only be changed by a member who is in a team with every owner of entries on that server; otherwise you set it:

```sh
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> RC_BM_TOKEN=<token> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js bm list
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> RC_BM_TOKEN=<token> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js bm set <relay ID|aktiv> <BM server ID>
```

`user list` shows per member the Rust servers with entries (column `Tracker`) and whether the account was admitted as main account; `user block` frees the member's servers. Only a validly linked main account is admitted that way; when another account becomes main, the former one loses that admission (its devices are revoked, the next sign-in needs a new admission via the team, RCP-0060). Battlemetrics requests per member: 20 per minute (tracking by ID, mapping, own online list); Steam resolves: 200 per member and day.

**Upgrade note:** the existing tracker list (from before this version) is taken over by the main Rust+ account and the active server as soon as both are known (log line `bm: <n> Einträge der bisherigen Liste übernommen …`). Until then the entries are invisible but kept. Make sure the main account (`!rust main`) and the active server (`!rust server use`) are the ones the list belongs to before updating.

Endpoints added by RCP-0053 (shapes in `docs/specs/RCP-0053-companion-server-tracker-je-team.md`): `relay` on all tracker endpoints, `PATCH`/`DELETE /tracker/groups/<key>`, `POST /tracker/resolve`, `GET`/`PUT /servers/<relay>/bm`, `GET /servers/<relay>/bm/search`, `GET /servers/<relay>/players`. New network target with `RC_STEAM_KEY`: `api.steampowered.com` (one or two requests per resolve, no redirects).

### Shared map markers and zones (since RCP-0054)

Members signed in with Steam can share markers, circles and rectangles of the map with their team. Each entry belongs to a member, a Rust server and a wipe (the app reports the wipe key from its Rust+ server info); members see their own entries and those of their current team members, and need a valid team report for that server. Changing or deleting entries of team members needs both team reports to be at most 24 hours old; own entries can always be changed. Limits: 200 entries per member, server and wipe, at most 3 Rust servers and 600 entries per member in total, 60 changes in a row and then one per second per member. Entries of an earlier wipe of their owner are no longer delivered and deleted 30 days after the owner moved on; entries of a member who did not open the map of that server for 90 days are deleted. `user block` hides the member's entries from everyone (they are kept; `user unblock` shows them again). Names and notes of entries never appear in the log; the service stores no player positions and no map images.

Endpoints (shapes in `docs/specs/RCP-0054-companion-server-marker.md`): `GET /map/items?relay=<id>&wipe=<key>[&rev=<rev>]`, `POST /map/items`, `PATCH`/`DELETE /map/items/<id>?relay=<id>&wipe=<key>`. Only devices of members signed in with Steam; nothing to configure. The update adds two tables (migration runs at start).

### Shared bases and door codes (since RCP-0055)

Members signed in with Steam can share bases (name, note, linked shared marker) and door codes with their team; in the app both are private by default. Team members see shared bases with the **labels** of their codes only. A code value is only sent on an explicit request for exactly one code (`GET /bases/<id>/codes/<code-id>`), and only if both team reports (owner and requester) are at most 24 hours old (the owner only needs a valid report of their own); a removed member can therefore fetch codes for at most 24 hours after the owner's last report. Each such request is recorded (who, when, which code, never the value; the last 20 per code) and logged with numbers only; the app shows "last viewed by". Limits: 20 bases per member, server and wipe, 60 bases and 3 Rust servers per member, 12 codes per base, codes of 4 to 8 digits, 30 code requests per member and 10 per code and member in a row, then one every 20 resp. 60 seconds (requests of others never lock out the owner). The owner of a base sees every request for its codes, also by former team members (without name).

What the operator can read: names and notes of shared bases and the labels of codes are stored in plain text; code values are stored encrypted with AES-256-GCM (`codes.key`, see backups). Whoever runs the service has database and key and can therefore read shared codes; the members are told so before they share a code. Codes and notes never appear in the log. Deleted codes and notes are overwritten (`secure_delete`) and the WAL is truncated afterwards.

The app reports the wipe key of its confirmed Rust+ connection. A member's stored key only moves forward (a complete key with a later wipe time; older or incomplete keys change nothing). The service deletes that member's codes of earlier wipes only after the same new key was reported twice via the bases, at least 60 seconds apart (reports via the map never delete codes); bases of earlier wipes follow after 30 days. If `codes.key` does not open the stored codes (replaced key), the service logs it at start and refuses to read or create codes. `user block` deletes the member's shared codes and hides their bases; members can delete all their shared bases and codes from the app (`DELETE /api/v1/me/bases`). Signing out or unlinking Rust+ in the app does not touch shared bases.

Endpoints (shapes in `docs/specs/RCP-0055-companion-server-basen-codes.md`): `GET /bases?relay=<id>&wipe=<key>`, `POST /bases`, `PATCH`/`DELETE /bases/<id>`, `POST /bases/<id>/codes`, `GET`/`PATCH`/`DELETE /bases/<id>/codes/<code-id>` (all with `relay` and `wipe`), `DELETE /me/bases`. The update adds three tables and a column (migration runs at start) and creates `codes.key` on the first start.

Linking Rust+ accounts happens in the desktop app by an operator (RCP-0057, see below); the active Rust server follows the main account (RCP-0059) or is chosen there by hand; the Battlemetrics server is assigned automatically by name or from the app. Until an account is linked, `GET /api/v1/info` lists what is missing (`missing`: `rustServer`, `battlemetrics`, `bmServer`).

### Setting up the server from the app (since RCP-0057)

Operators are Steam accounts you make operators on the host. Only they may link and unlink Rust+ accounts, choose the main account and the active Rust server (`/api/v1/setup...`; everyone else gets `403 not_operator`). Device tokens from `token add` count as operators too. There are no other roles.

```sh
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js user operator 7656119xxxxxxxxxx
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js user operator 7656119xxxxxxxxxx off
```

`user operator <SteamID>` works also for an account that never signed in (it is then admitted as operator). `off` only removes the role; the admission stays (use `user block` to lock someone out). `user list` shows the role (column `Rolle`). For the first start you can instead list operators in the env file: `RC_API_OPERATORS=7656119xxxxxxxxxx[,7656119yyyyyyyyyy]` makes these accounts operators when they sign in with Steam (they are admitted without the team check) and, at each start, those that already signed in. While the list is set, no first user becomes operator by themselves (RCP-0060, see "Sign-in with Steam"). The variable only adds the role, it never removes it. A malformed list stops the service with exit code 2. Operators never lose their admission when the main account changes.

Setting up a server **without Piscord** from scratch:

1. Install as described, with `RC_API_LISTEN`, `RC_API_PUBLIC_URL` and (recommended) `RC_API_OPERATORS=<your SteamID64>` in the env file, without `RC_PISCORD_URL` (and `RC_BM_TOKEN` if you want Battlemetrics). Set up the reverse proxy.
2. In the desktop app: settings "Companion-Server", enter the address, "Mit Steam anmelden". Without `RC_API_OPERATORS` the first account that signs in becomes operator (RCP-0060); right after that the app offers "Rust+-Account für Piscord koppeln" (one click opens the Facepunch window).
3. Section "Piscord" ("Server einrichten" before RCP-0059), "Rust+-Account koppeln": read the notice, open the Facepunch window and sign in with the Steam account the service should use (normally your own; another account, e.g. a second account for the server, only with "Anderen Account koppeln").
4. In the game, pair that account with your Rust server ("Pair with Server"); the server appears in the list and becomes active. Later the active server follows the main account by itself (RCP-0059, below); choose another by hand with "Aktiv setzen". With several linked accounts the app offers "Als Haupt-Account"; the main account's team counts as the team of the service.

The link request carries a one-time Facepunch login code in its body; the service never logs it and answers without it. Limits: one link at a time and 5 links per hour per operator. The service checks that the signed-in Steam account is the operator's own unless the app sends the explicit confirmation. Unlinking deletes the token and player tokens of that account and unregisters its push at Facepunch. Endpoints and shapes: `docs/specs/RCP-0057-companion-server-einrichtung.md`. The update adds a column to `api_users` and `servers` (migration runs at start).

### Piscord from the app (since RCP-0059)

Section "Piscord" in the desktop app (operators only; same rules as above, `403 not_operator` for everyone else):

- **Piscord address stays on the host.** Set `RC_PISCORD_URL` in the env file and restart the service. Without it the section only says so; switch and bot code are disabled.
- **On/off.** Off: the service disconnects from Piscord without a restart, sends nothing to channels and skips the chat-only tasks (info, team, events, devices, map image, game time); API, tracker, team reports and the Rust+ connection keep running. The switch is stored in the database and survives restarts. An existing installation with `RC_PISCORD_URL` and no stored switch counts as on (as before).
- **Bot code.** Create a bot in Piscord (Settings -> Bots or `bot add`, valid 24 h, single use) and enter its code once in the app. The service redeems it with a **new identity** (Piscord accepts a code only from an identity it does not know yet) and, once accepted, replaces `bot.key` and reconnects with it. The code goes to the service once in a request body; neither the app nor the service stores or logs it. A rejected code changes nothing and the service keeps running (`400 bot_code_invalid`); at most 5 codes per operator and hour. Remove the old bot member in Piscord yourself if you replaced it.
- **Failures with the API.** With `RC_API_LISTEN`, a failing Piscord connection (bot removed, banned, no identity yet) no longer stops the service: it keeps running and the app shows the state. Only an invalid `RC_BOT_CODE` from the env file at start still exits with code 1. Without the API every final Piscord failure exits with 1, as before.
- **Active server follows the main account.** When the app of the member whose SteamID is the main account's reports a different Rust server (team report, needs sign-in with Steam) and the main account is linked there (player token), the service switches to that server, at most once per minute. The app shows a hint when the main account plays on a server it is not paired with. Operators can turn this off ("Automatisch: folgt dem Haupt-Account"); then only the choice by hand counts. A choice by hand also starts the one-minute pause.

Endpoints and shapes: `docs/specs/RCP-0059-piscord-anbindung-ueber-die-app.md` (`GET /api/v1/setup` with `piscordLink` and `autoServer`, `PUT /api/v1/setup/piscord`, `PUT /api/v1/setup/auto`). No migration.

### Device tokens

Tokens are managed on the host with the same program, against the data directory, without Piscord and without starting the service. Run it as the service user so the database files keep their owner (the command refuses to run as another user than the owner of the data directory):

```sh
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js token add laptop
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js token list
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js token revoke laptop
```

Use the `node` from the unit's `ExecStart`. `token add <name>` prints the token once on stdout (notes go to stderr); only its SHA-256 hash is stored (table `api_tokens`), so a lost token cannot be shown again: revoke it and add a new one. Names have 1 to 32 characters from letters, digits, `.`, `_` and `-`. `token list` shows name, creation time, last use and status, never the token. A running service sees new and revoked tokens with its next request, no restart needed. Exit codes: 0 ok, 1 error (e.g. name exists, unknown name), 2 wrong usage or missing `RC_DATA_DIR`.

### Reverse proxy

Example for Caddy (TLS certificates automatic):

```
companion.example.org {
	reverse_proxy 127.0.0.1:8787
}
```

Example for nginx (certificates from your usual setup). Sign-in with Steam needs `/auth/` as well as `/api/`:

```nginx
server {
    listen 443 ssl;
    server_name companion.example.org;
    ssl_certificate     /etc/letsencrypt/live/companion.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/companion.example.org/privkey.pem;

    location /api/ {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        client_max_body_size 20k;
    }
    location /auth/ {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        client_max_body_size 1k;
    }
}
```

Then add `RC_API_LISTEN=127.0.0.1:8787` to `/etc/rust-companion/<instance>.env` and restart the instance. Each instance needs its own port. In the desktop app, enter `https://companion.example.org` and a device token (or sign in with Steam, see below).

**Under a sub-path** (several instances on one host name): the proxy must strip the prefix, the service always sees `/api/...` and `/auth/...`. Set `RC_API_PUBLIC_URL` to the address including the prefix, and enter the same address in the app.

```
companion.example.org {
	handle_path /rc/* {
		reverse_proxy 127.0.0.1:8787
	}
}
```

```nginx
    location /rc/ {
        proxy_pass http://127.0.0.1:8787/;   # trailing slash: nginx strips /rc
        proxy_set_header Host $host;
        client_max_body_size 20k;
    }
```

with `RC_API_PUBLIC_URL=https://companion.example.org/rc`. A proxy that passes `/rc/...` through unchanged does not work (the service answers `401`/`404`).

### Running without Piscord

Leave out `RC_PISCORD_URL` and set `RC_API_LISTEN` (or keep the address and switch Piscord off in the app, RCP-0059). The service then has no chat: no channels, no commands, no messages, and it skips everything that only produces chat output (info, team, events, devices, map image and game time). It keeps checking the Rust+ links, keeps the relay connection of the active server and polls Battlemetrics. It never sends, edits or deletes chat messages and leaves the stored channel assignments and message references untouched, so the cards in Piscord continue where they were when Piscord is configured again (link-expiry reminders are not marked as sent while running without Piscord). `RC_BOT_CODE` and `bot.key` are not needed. Accounts and the Battlemetrics server mapping that were set up while the service was connected to Piscord stay in the database and keep working.

### Sign-in with Steam (optional)

With `RC_API_PUBLIC_URL` (in addition to `RC_API_LISTEN`) members sign in from the desktop app with their Steam account instead of getting a device token from you. There is no join code any more (RCP-0060); admission works via the in-game team:

1. A blocked account is refused.
2. An account that is already admitted signs in (admission is permanent; what it sees is still governed by the mutual team reports).
3. **As long as there is no operator** (no account with the operator role, blocked ones included) **and `RC_API_OPERATORS` is not set, the first account that signs in is admitted and becomes operator.**
4. Accounts listed in `RC_API_OPERATORS` and the main account of the service are admitted as before.
5. An account is admitted if its SteamID is in the current team of the service's Rust+ account (at most 2 minutes old) or in a team report not older than 24 hours from an admitted, unblocked member (any Rust server).
6. Everyone else gets `403 no_access` ("Kein Zugang"): no member is created, no device token is issued. They can sign in again once someone of the team has invited them in the game (and that member's app has reported the team).

**Who reaches the address of a fresh server first becomes its operator.** Set `RC_API_OPERATORS=<your SteamID64>` before you publish the address, or sign in yourself right after starting the service; check with `user list`. A leftover `RC_API_JOIN_CODE` in the env file is ignored; the service logs `api: RC_API_JOIN_CODE ist gesetzt, wird aber nicht mehr verwendet …` once at start (never the value). Accounts admitted earlier with the join code stay admitted. **Updating an existing server that has members but no operator:** after the update the next account that signs in for the first time becomes operator (existing members do not). Make yourself operator before updating (`user operator <SteamID>` or `RC_API_OPERATORS`).

```sh
RC_API_LISTEN=127.0.0.1:8787
RC_API_PUBLIC_URL=https://companion.example.org
RC_API_OPERATORS=7656119xxxxxxxxxx
```

- `RC_API_PUBLIC_URL` is the address the reverse proxy serves the API under, exactly as members enter it in the app (`https://` only; `http://` only for `127.0.0.1`/`localhost`). Steam sends members back to `<RC_API_PUBLIC_URL>/auth/steam/return`, so the proxy must forward `/auth/` (see the examples above). The service builds every address it hands out from this variable, never from the request.
- Without `RC_API_PUBLIC_URL` sign-in stays off and the API behaves as without it (with a leftover `RC_API_JOIN_CODE` the log says `api: Anmeldung per Steam aus (RC_API_PUBLIC_URL fehlt)`). A malformed address stops the service with exit code 2.
- New network target: `https://steamcommunity.com/openid/login` (one request per sign-in, to confirm Steam's answer).
- Limits: at most 2000 sign-ins in progress (10 minutes each; when full, the oldest unconfirmed one is dropped, never one Steam already confirmed), 20 devices per Steam account. A refused sign-in (`no_access`) ends that sign-in; there is no lock per Steam account, refusals are only counted in the log. Starting a sign-in counts against the per-address limit for requests without a token; the further steps of a sign-in already started (Steam's return, the final page, fetching the token) only count against a small limit of that sign-in (30 requests), so others cannot block a sign-in in progress.
- The sign-in sets a cookie binding it to the browser that started it: `__Host-rc_login` (`Path=/`, `Secure`, no `Domain`) for `https://`, `rc_login` for `http://127.0.0.1`/`localhost`. Several cookies of that name in one request are rejected.
- On start the service logs `api: Anmeldung per Steam an, öffentliche Adresse <address>` and creates `team.key` in the data directory or at `RC_API_TEAM_KEY_FILE` (mode `0600`).

Managing members (run as the service user, like `token`):

```sh
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js user list
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js user block 7656119xxxxxxxxxx
sudo -u rust-companion env RC_DATA_DIR=/var/lib/rust-companion/<instance> \
  /usr/local/bin/node /opt/rust-companion/dist/main.js user unblock 7656119xxxxxxxxxx
```

`user list` shows SteamID, admission time, how the account was admitted (column `zugelassen über`: `Team`, `erster Nutzer`, `Betreiber`, `Haupt-Account`, `Beitrittscode (früher)`, `früherer Haupt-Account (Zulassung nötig)`; RCP-0060), last seen, status, role (`Betreiber`/`Nutzer`, RCP-0057) and the device names. `user block` blocks the account and revokes all its devices at once; it cannot sign in again. `user unblock` lifts the block; the account stays admitted and signs in again, its old devices stay revoked. Members can sign out devices themselves from the app. `token list`/`token revoke` only cover tokens created with `token add`. Exit codes as for `token`.

What the service stores about members (table names in `rust-companion.sqlite`):

- `api_users`: the Steam account (SteamID64 confirmed by Steam), admitted at and how, last seen, blocked at, operator role.
- `api_tokens`: per device its name (chosen by the app), the SHA-256 of the token, created, last used, revoked.
- `api_team_reports`: per member and Rust server only the latest team report from the app: the server name, the time, the member's own in-game name, and the SteamIDs of the reported team members **only as HMAC-SHA-256** with `team.key` (no names of other members, no positions). It is used to find out who is in a team with whom: two members count as a team on a Rust server only if each one's latest report contains the other and both are younger than 30 days. A member's SteamID is only returned to the member and to members they are in such a team with.
- `api_bases`, `api_base_codes`, `api_base_code_views` (RCP-0055): shared bases with name and note, door codes with label and the value **only encrypted** (`codes.key`), and who requested which code when (no values).
- Not stored, never logged: tokens, Steam's sign-in answer, the SteamIDs of refused sign-ins. The log names members only by internal number (`Nutzer #3`, `Gerät #7`).

Devices of Steam accounts can use the tracker list (`/api/v1/tracker...`) only while the member is in a team with the Rust+ account of the service (its main account, on its active server); otherwise `403 no_team`, and `GET /api/v1/info` shows them neither the active Rust server nor the Battlemetrics server. This is the main account linked in the app (or earlier via `!rust link`); the service reads its team every 15 seconds (also without Piscord while sign-in is on). Device tokens from `token add` keep full access as before.
