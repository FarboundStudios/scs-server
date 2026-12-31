# Changelog

## Unreleased

### Fixed

- A malformed vehicle or trailer configuration no longer stops the server. A message that cannot be handled now closes only the connection it came from.
- `MAX_CONNECTIONS_PER_ADDRESS` (default `10`, `0` for no limit, also in the Manager settings) limits the open connections of one internet address, and how fast it can open new ones. Reverse proxies must send `X-Forwarded-For`; private addresses are not limited.
- Missions keep working when their storage is full: the oldest events, remembered requests and unused missions make room. Deliveries under way are kept.
- Players sign every connection with a key that never leaves their computer, instead of sending a secret token that any server they join could use in their name, even as staff. Older clients still work. The old fingerprint is linked to the key the first time an updated client joins, so staff access, bans, missions and VTCs stay, and the token alone is refused from then on. `REQUIRE_SIGNED_IDENTITIES=true` (default `false`, also in the Manager settings) refuses tokens altogether.
- A player keeps the same identity after changing their name. Before, a new name was a new player, so bans and mutes no longer applied. A launcher can pass `identityAccount` (for example the SteamID) to keep one identity for each account on a shared computer.
- Update `ws` to 8.23.4, which fixes a memory exhaustion issue (GHSA-37g9-w4hg-h9qr).

## 1.1.4 - 2026-12-17

### Added

- `MOD_VEHICLE_POLICY=kick|replace|off` (default `kick`, also in the Manager settings). A truck or trailer whose definitions are provided neither by the game (ETS2 and ATS archives, DLC included) nor by the enabled add-ons nor by HeavyMP is refused before it is sent to other players, and the player is disconnected with the message "Your truck or trailer uses a mod this server does not provide" and the offending file. This protects the other players, whose game cannot build such a vehicle. The check lists the `def/vehicle` files of ZIP and HashFS add-ons; it is not enforced with `ALLOW_OPTIONAL_MODS=true`, or when an add-on archive cannot be listed (a warning is logged at start). The official lists ship in `server/system/assets/vehicles/`; regenerate them with `scripts/build-vehicle-index.mjs` after a game update. The loopback client also sends the player an in-game message (HMN1 packet, shown by the stock HUD with a compatible plugin) when the server refuses them.
- American Truck Simulator (beta): a shared list of games (`server/shared/games.mjs`) and a `GAME` setting (`ets2` by default, or `ats`). An ATS server uses game version 1.62.3.2 and the `usa` base map module.
- A `game` field in server discovery, the welcome message and `/health`; players of another game are refused with `wrong_game`.
- The Manager instance form lists ETS2 and American Truck Simulator (beta).
- The Manager road map is now generated from the 1.62 game files, one per game (ETS2 and ATS), and served by the Manager itself (`server/system/assets/maps/<game>.tiles`, `/manager/api/map-tiles/`). It no longer depends on the external ETS2 1.61 tiles, and ATS servers get their own map and city list.

## 1.1.3 - 2026-12-15

### Changed

- Support Euro Truck Simulator 2 **1.62.4.2**. Players need HeavyMP Launcher 1.0.7 or later; older launchers do not join this version.

## 1.1.2 - 2026-12-14

### Added

- **Update now** in the Server Manager: owners install the latest release in one click. The Manager restarts on its own and starts the servers that were running. Git checkouts and Docker images are still updated with their own tools.
- A **Changelog** page in the Server Manager.
- `DEV_TOOLS=off|staff|all` allows or blocks the ETS2 console and developer keys for connected players. It only takes effect with a HeavyMP client that supports it; HeavyMP Launcher 1.0.5 ignores it.

### Upgrading

- From 1.1.1, stop the server and run `npm run update` once. Later versions can be installed from the Server Manager.

## 1.1.1 - 2026-12-04

### Added

- `npm run update` installs the latest GitHub release over a zip installation, after checking its checksum. Operator files are kept and replaced files are saved in `data/updates/`.
- The client's local status names the joined server (`server.host`, `port`, `room`, `url`).
- Documentation: find which server a player is connected to.

## 1.1.0 - 2026-12-01

### Added

- Manage independent instances from the Server Manager. Each instance has its own port, data, settings, scripts, addons, logs and delegated roles.
- Export, download and restore full server packs. Import a pack directly from **Instances** to create a stopped instance with the saved name, the next available local port, and an optional public HTTPS address for the new host. The pack includes shared addon archives, load order, optional slots, supported settings, custom scripts, delegated users, schedules, moderation and branding.
- Publish a per-instance launcher page with a logo, banner, description, formatted HTML and CSS, community links, optional mod slots, collision settings and AI traffic status.
- Allow owners to place approved local and Workshop optional mods among shared addons. Compatible launchers use those slots when the player has enabled the mod in the chosen career and it declares `mp_mod_optional: true`.
- Add a Linux Dockerfile and deployment guide for the Manager and multiple game instances, including aaPanel reverse proxy setup on a Hostinger VPS.

### Changed

- Addon management supports bulk uploads, drag and drop, bulk optional slots and streamed archives up to 8 GiB each.
- New instance restores preserve the destination’s host owner and connection identity. Restoring over an existing instance creates a verified safety backup first.
- The Manager can publish a custom in-game truck dealer name and icon on the supported ETS2 build.

## 1.0.2

- Fix synchronization of freight-job trailers and their loads.
