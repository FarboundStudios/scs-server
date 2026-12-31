<p align="center"><img src="assets/heavymp-banner.svg" alt="HeavyMP" width="360"></p>

# HeavyMP Server

Self-hosted multiplayer server for Euro Truck Simulator 2. This source edition
includes the **HVMP Server Manager**, the game relay, community scripts, addon
distribution and the discovery adapter for a launcher. Version 1.1.4 supports
ETS2 1.62.4.2 and works with the
[HeavyMP Launcher](https://github.com/FarboundStudios/launcher).

**1.1.1** adds `npm run update` (see [Updating](#updating)) and documents how to
find which server a player is on.

**1.1.0** adds independent server instances, portable server packs, optional mod
slots, server pages for the launcher and a Linux/Docker deployment guide. Use
launcher 1.0.5 or newer with it. **1.0.2** fixed freight job trailers (lowbeds,
tankers, curtain siders and other `def/vehicle/trailer/` trailers), which need
launcher 1.0.3 or newer.

See the [changelog](CHANGELOG.md) for the current development changes.

## Run a server

Use Node.js 22.13 or newer with npm. From the project directory:

```sh
cp .env.example .env
npm ci
```

On Windows, use `Copy-Item .env.example .env` for the first command. Then
[declare the owner](#manager-accounts-and-roles) in `data/manager-access.json`
and start the server:

```sh
npm start
```

Open `http://127.0.0.1:30007/manager/`, sign in with Steam and click **Start**.
Use the exact address set in `MANAGER_PUBLIC_URL`. The Manager and the game
share the same port. After a full process restart the game stays stopped until
an operator starts it.

See the [Docker guide](docs/docker.md) to run the Manager on Linux in a
container. In **Instances**, use **Import server pack** to create a stopped
instance directly from a full `.hvmpbackup` file. To export one, open
**Server packs** on the source instance.

## Updating

From version 1.1.1, an installation made from a release zip updates itself. Stop
the server, then run:

```sh
npm run update -- --check   # only tell whether a new version exists
npm run update              # download and install it
```

The command downloads the latest release of this repository, checks its SHA-256
checksum and replaces the files that changed. `.env`, `data/`, `addons/`, logs
and your own scripts are left as they are. Replaced files, including built-in
scripts you edited, are saved in `data/updates/`. Files dropped by a newer
version are not deleted. It runs `npm ci` when dependencies change, and does not
restart the server. Owners can also use **Update now** in the Server Manager:
it installs the same release, restarts the Manager and starts the servers that were
running. For a Git checkout use `git pull`; in Docker, rebuild the
image.

## Manager accounts and roles

No account can sign in by default. Administrators sign in through Steam, and
the Manager checks its local lists.

**Owners** are declared in `data/manager-access.json` (in `DATA_DIR`), with
their SteamID64 (17 digits, up to 100 accounts). Create the file, then restart
the server:

```json
{"schema":1,"admins":["76561198000000001"]}
```

Alternatively, set `MANAGER_ADMIN_STEAM_IDS` in the environment, as a comma
separated list. Use one method only: when the variable is defined, **even
empty**, the file is ignored. It is commented out in `.env.example`.

**Other staff** are added by an owner on the **Access** page of the Manager.
They are saved in `data/manager-users.json`; no restart is needed. Owners
cannot be changed or removed from that page.

| Role | Access | Start / stop |
| --- | --- | --- |
| Owner | Everything, including **Access** | Yes |
| Administrator | Everything except **Access** | Yes |
| Operator | Overview, players, map, performance, console, logs | Yes |
| Moderator | Overview, players, map, performance, chat, moderation | No |
| Viewer | Overview, players, map, performance | No |

These roles apply to the Manager only. In-game staff is configured with client
fingerprints (see below).

## Hosting

On a Node hosting panel, choose Node.js 22 or later, set the installation
command to `npm ci` and the start command to `npm start`. Bind `HOST=0.0.0.0`
when the hosting proxy runs outside the Node container. Use the internal port
assigned by the host and set `MANAGER_PUBLIC_URL` to your public HTTPS origin.

For an internet-facing instance, configure the server name and ID, the
`PUBLIC_HOST`, `PUBLIC_PORT` and the site's HTTPS origin in
`MANAGER_PUBLIC_URL`. Forward the same origin to the Node server with a TLS
reverse proxy that supports WebSocket upgrades. For example, a basic Caddy
site on the same machine can use:

```caddyfile
server.example.org {
    reverse_proxy 127.0.0.1:30007
}
```

**The HeavyMP Launcher needs HTTPS to join a server.** A plain
`http://localhost` address is only listed and monitored. For a public server,
set for example, then restart:

```dotenv
MANAGER_PUBLIC_URL=https://server.example.org
PUBLIC_HOST=server.example.org
PUBLIC_PORT=443
```

After sign-in, the Manager reads the display name and avatar from Steam
Community. If the hosting provider cannot reach the public profile,
the Manager logs the failure and uses the saved display details if available.
To set a fallback, create `data/manager-profiles.json` and restart the Manager.
Use the following format, with your SteamID64 and display name. You can add an
`avatar` field with a Steam avatar URL.

```json
{"schema":1,"profiles":{"76561198000000001":{"name":"My Steam nickname"}}}
```

Players connect directly to this instance through a compatible client. Chat,
VTC, missions and phone numbers use local storage.

A compatible client keeps a private key and signs every connection with it. The
signature is only valid for that connection and that server address, and the key
never leaves the player's computer. To get its public fingerprint with the
included client, configure `client/config.json` from
`client/config.example.json`, then run `npm run client:fingerprint`. Use that
fingerprint in `STAFF_IDENTITIES` or in `missionCreators` for Mission Creator.
Keep the private identity file. Persistent game moderation applies to a
client identity, whatever name the player uses. Players who create a different
identity have a new one.

Clients up to 1.1.4 send a private token instead, and any server they join could
use it in their name. When one of those players returns with an updated client,
the server links the old fingerprint to the new key: staff access, bans,
missions and VTCs stay, and the token alone is refused from then on. To finish
the change:

1. Ask your staff to update first, and put their new fingerprints in
   `STAFF_IDENTITIES`. A new fingerprint never works with a token.
2. Set `PUBLIC_HOST` or `MANAGER_PUBLIC_URL` to the address players use. Staff
   who join through another public address get no staff powers.
3. Once your players have updated, set `REQUIRE_SIGNED_IDENTITIES=true`. Tokens
   are refused, and no more old fingerprints are linked.

### Require a Steam account

Set `STEAM_REQUIRED=true`, or **Require a Steam account** in the Manager, to make
bans and mutes also follow the player's Steam account. The server needs the
address players use in `MANAGER_PUBLIC_URL` or `PUBLIC_HOST`.

- Players sign in with Steam in their browser the first time they join, and
  again every 30 days. A launcher without support for this cannot join.
- The server asks Steam itself to confirm each sign-in. It needs no API key and
  never sees a password. If Steam does not answer, players who signed in during
  the last 30 days can still join.
- A ban from **Players** covers the client fingerprint and the Steam account. In
  **Moderation** you can also type a SteamID64.
- Only the Manager shows SteamIDs. Other players never see them.
- Missions are saved for the Steam account. Those a player started before you
  turned this on are kept, and come back if you turn it off.

This proves which Steam account a player owns, not that the account owns the
game: a banned player can still come back with another Steam account. Delete
`data/steam-pass.key` and restart to make everybody sign in again.

### Who can join

By default, anybody with the address can join. Two optional settings change that,
under **Settings → Server access** or in `.env`:

- `SERVER_PASSWORD`: players must give this password (6 to 64 characters, without
  spaces, quotes, `#` or `\`). Choose one that is hard to guess.
- `ALLOWED_PLAYERS`: up to 200 client fingerprints, separated by commas. For a
  connected player, copy it from **Players → Moderate**. A player refused because
  they are not on the list sees their fingerprint and can send it to you. These
  players get no staff powers.
  When `PUBLIC_HOST` or `MANAGER_PUBLIC_URL` is set, a place on the list only
  works through that address.

A player needs **one** of the two: a place on the list, or the password.

| Password | List | Who can join |
| --- | --- | --- |
| Not set | Empty | Everybody |
| Set | Empty | Players with the password |
| Set | Filled | Listed players without the password, others with it |
| Not set | Filled | Listed players only |

Staff in `STAFF_IDENTITIES` never need either, and `STAFF_ONLY=true` still keeps
everybody else out. Bans apply to listed players too. Restart the game server to
apply a change.

When the server receives many wrong passwords, it limits new attempts for a
while. This does not affect staff, listed players, or players who already gave
the right password since the last start.

The password is not included in backup packs: set it again after importing a
server. Clients older than this feature cannot send a password and are told to
update, unless they are listed or staff.

With the included client, set `password` in `client/config.json`.

## Launcher discovery

A launcher adds this instance using the Manager's public HTTPS address. The
API describes one instance and stays available while the game is stopped.
See [the discovery API and integration example](docs/discovery.md).
To find which server a player is connected to (tools, bots, your own API), see
[where is a player connected?](docs/player-location.md).
To run the server from a hosting panel or a bot on the same machine (players,
deliveries, announcements, kicks, bans and mutes), see
[the operator API](docs/operator-api.md).

Players using Steam’s `-homedir` option or a relocated HeavyMP cache need a
launcher release that includes the compatible ETS2 bridge. If a player sees a
custom-folder bridge error after the launcher connects, update the Windows
launcher from its release channel. The player can keep their Steam options and
join the same server without a Server Manager restart.

```sh
npm run discover -- http://127.0.0.1:30007
```

The existing `/health`, `/servers`, `/players`, `/content/manifest`,
addon downloads and game WebSocket retain their existing contracts. A stopped
game still returns HTTP 503 through the game routes. The public discovery
endpoint reports stopped instances with HTTP 200.

## Addons, scripts and operations

- Owners can enable **Allow optional player mods** under **Settings → Server access** and restart the game process. Compatible launchers can then load player-selected packages declared `mp_mod_optional: true` without adding them to the shared manifest.
- In **Addons**, owners can add optional slots by local archive or folder name, or by Steam Workshop item ID. Drag slots and shared archives into the global order, with highest priority at the bottom. **Mark optional** keeps an uploaded archive in the library and changes its enabled row to a player-owned slot. Missing or incompatible copies are skipped. Start the game process to publish the saved order.
- Place `.scs` and `.zip` addons in `addons/`. The game process verifies and
  indexes them on Start. Add-ons can be up to 8 GiB each and 32 GiB combined. The launcher automatically downloads and verifies enabled add-ons before starting ETS2. For a standalone map, set `MAP_MODULE` to its MBD
  stem and use a matching ETS2 profile. If non-collision zones are enabled,
  use a catalogue for that exact map.
- The phone ships with local numbers and messaging. Operators can optionally
  run their own shared phone hub. Its directory and credentials belong to
  the participating instances.
- Add scripts under `scripts/<name>/` and manage them in **Scripts**. The
  built-in chat, phone, mission example and hello module are included.
- Turn on **Keep finished jobs** in **Settings → World & collisions** (or set
  `JOB_REPORTS=true`) to save every job players finish, with the kilometres
  driven, and read them on the **Jobs** page. It is off by default. See
  [finished jobs](docs/job-reports.md).
- `TIME_WEATHER_COMMANDS` and `FIX_COMMAND` choose who may use the `/time`,
  `/weather` and `/fix` chat commands: `all` (default), `staff` (in-game staff
  from `STAFF_IDENTITIES`) or `off`.
- Use the Manager for the console, player list, live map, settings, backups,
  schedules, logs and moderation. The operator CLI is also available via
  `npm run console -- help`.
- The primary Manager's **Instances** page lets an owner create, start, stop,
  and restart independent game servers. Each instance has its own name,
  port, settings, add-ons, custom scripts, logs and game data under
  `data/instances/`. Create each with a unique ID and local port, then use
  **Manage** or the server's sidebar entry to open its settings and load order.
  The Instances overview shows CPU, RAM, tick time and players by server.
  The selected instance name, ID and port are visible while making edits.
  In that instance's **Settings**, upload a server profile picture. The
  HeavyMP Launcher shows the picture in its server list, including while
  the game is stopped and the Manager is available.
  Stop an instance before deleting it. **Delete all instances** requires
  all game processes to be stopped. Deletion retains the files on disk.
  Reusing an ID creates a fresh data directory. If you delete the built-in
  game instance, its original port stays reserved for the dashboard.
  For public play, give each instance its own HTTPS origin and configure the
  reverse proxy to forward that address to the instance's loopback port.
  Saved instances reappear after a Manager restart and their games start
  when an owner selects **Start**.
- To update from source, stop the Manager and its game process, back up
  `.env`, `data/`, `addons/` and your custom scripts, update the checkout,
  run `npm ci`, then start the Manager and game again.
- For migration from a website-linked installation, use the new
  `.env.example` and migrate your local settings. Preserve the previous
  database and resolve outstanding website deliveries in that installation.
  Existing records linked to a Steam account have no automatic match to a
  standalone client token. Configure local staff fingerprints before enabling
  staff-only access.

## Development and licensing

Run `npm test` for the server and discovery tests. The tests simulate Steam sign-in and exercise the public endpoints locally.

© 2026 [HeavyMP.com](https://heavymp.com), a project of [Farbound Studios](https://farboundstudios.com).
Server and Manager source are under the [HeavyMP Open License](LICENSE): MIT,
plus one condition. You may use, modify and redistribute it freely, but your
server or product must say that it is **built with HeavyMP** (README, a place
your users see, and your release announcements). See the license for the exact
rules and the sentence to use:

> Built with HeavyMP - https://heavymp.com

Bundled third-party files keep their own notices. The repository excludes game
archives, the native ETS2 plugin, the Windows launcher distribution and
private instance data. The `launcher/` directory here contains the discovery
adapter and its command-line example.

## Screenshots

![Console Panel](https://raw.githubusercontent.com/FarboundStudios/scs-server/refs/heads/main/screenshots/console.png)
![Mods Management](https://raw.githubusercontent.com/FarboundStudios/scs-server/refs/heads/main/screenshots/mods_management.png)
![Scripts Management](https://raw.githubusercontent.com/FarboundStudios/scs-server/refs/heads/main/screenshots/scripts_management.png)
