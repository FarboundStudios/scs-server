# Operator API

For a hosting panel, a bot or a script on the same machine as the server. It
reads who is connected and what was delivered, and it announces, warns, kicks,
bans and mutes.

The game process answers it on `127.0.0.1` only, so it works while the game is
running, with or without the Server Manager. Do not publish its port or put it
behind a proxy: whoever has the token controls the server.

## Port and token

At every start the game process writes them to `.console-control.json` in its
`DATA_DIR` (`data/` by default), and removes the file when it stops:

```json
{ "schema": 1, "host": "127.0.0.1", "port": 49731, "token": "64 hexadecimal characters", "pid": 4242 }
```

Read the file when you connect. If a request is refused with `unauthorized`, or
nobody answers, the server was restarted or is stopped: read the file again. A
server that was killed can leave an old file behind. An instance created in the
Manager has its own file, in `data/instances/<instance>/data/`.

A panel that starts the server itself can choose both, with two environment
variables or in `.env`:

| Setting | Value |
| --- | --- |
| `OPERATOR_API_TOKEN` | 64 lowercase hexadecimal characters, such as the output of `openssl rand -hex 32`. By default, a new one at every start. |
| `OPERATOR_API_PORT` | The port on `127.0.0.1`. By default, any free one. Each instance needs its own. |

The server does not log the token, does not show it in the Manager and removes
it from the environment that community scripts can read.

In Docker, `127.0.0.1` is the container: the panel has to run in the same
network namespace, or use `docker exec`.

## Requests

Send the token with every request. Bodies are JSON objects of up to 4096 bytes.

```sh
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:$PORT/v1/status
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:$PORT/v1/announce -d '{"message":"Convoy at eight"}'
```

| Request | What it does |
| --- | --- |
| [`GET /v1/status`](#status) | The server and its load |
| [`GET /v1/players`](#players) | Who is connected |
| [`GET /v1/deliveries`](#deliveries) | Finished deliveries, each once |
| [`POST /v1/announce`](#announce-warn-and-kick) | A message to everybody |
| [`POST /v1/warn`](#announce-warn-and-kick), [`POST /v1/kick`](#announce-warn-and-kick) | One player |
| [`GET`, `POST /v1/bans`, `DELETE /v1/bans/<fingerprint>`](#bans-and-mutes) | Bans |
| [`GET`, `POST /v1/mutes`, `DELETE /v1/mutes/<fingerprint>`](#bans-and-mutes) | Chat mutes |

Every time is in milliseconds since 1970 (UTC). Values in the examples are
illustrative.

### Status

`GET /v1/status`

```json
{
  "ok": true,
  "server": {
    "id": "community", "name": "HeavyMP Community Server", "version": "1.1.4",
    "game": "ets2", "gameVersion": "1.62.4.2", "protocol": 1,
    "startedAt": 1798700000000, "managed": false
  },
  "map": null,
  "players": 12,
  "maxPlayers": 2000,
  "staffOnly": false,
  "load": { "tickHz": 20, "tickMs": 0.4, "eventLoopP95Ms": 21.5 }
}
```

`managed` tells whether the Server Manager runs this game. `map` is `null`
without shared add-ons, and otherwise has `id`, `version`, `revision` and
`module`.

### Players

`GET /v1/players?offset=0&limit=100` (`limit` goes up to 500)

```json
{
  "ok": true, "count": 1, "offset": 0, "limit": 100,
  "players": [
    {
      "id": "6462beb5-924d-46fb-b282-e64dde1303c9",
      "fingerprint": "3f0c…64 characters",
      "steamId": null,
      "name": "Alice",
      "pingMs": 38,
      "inGame": true,
      "position": { "x": 1200.5, "y": 10.2, "z": -3400.1, "heading": 0.25 },
      "truck": { "brand": "scania", "model": "s_2016", "plate": "AB 12" },
      "trailers": 1,
      "connectedAt": 1798700100000,
      "mutedUntil": null
    }
  ]
}
```

- `id` changes at every connection. `fingerprint` stays the same while the
  player keeps the same client identity, so bans and mutes use it. It can be
  `null` for a client that sends no identity.
- `steamId` is the player's Steam account on a server with
  `STEAM_REQUIRED=true`, and `null` on any other.
- `name` is chosen by the player and proves nothing.
- `position` is `null` while the player is not sending one, `truck` until the
  first one is known, and `pingMs` until it is measured. `trailers` is a number.
- Fingerprints and positions are personal data. Keep only what you need.

### Deliveries

`GET /v1/deliveries?after=<next>&limit=100` (`limit` goes up to 200)

```json
{
  "ok": true,
  "deliveries": [
    {
      "id": "0b9f6c1e-3b63-4f0e-9a43-2f1f4a1f7c55",
      "kind": "mission",
      "state": "delivered",
      "at": 1798703600000,
      "driver": { "fingerprint": "3f0c…64 characters", "name": "Alice" },
      "mission": { "id": "f4c1a0de-6f0e-4d3e-8f0b-0d8c1b6f2a11", "title": "Evening convoy" },
      "cargo": "pears", "source": "euroacres.erfurt", "destination": "sellplan.lodz",
      "distanceKm": 646, "drivenKm": 650.5, "massKg": 21000, "cargoDamage": 0.02,
      "revenue": 12000, "xp": 300,
      "truck": { "brand": "scania", "model": "s_2016", "plate": "AB 12" },
      "verified": false
    }
  ],
  "next": "57-0b9f6c1e",
  "more": false
}
```

The first time, leave `after` out. Then store `next` together with what you did
with the deliveries, and send it as `after` the next time. Repeat at once while
`more` is `true`, even if a reply has no deliveries. `next` is `null` until
something has happened. Do not take it apart: its format can change.

- `state` is `delivered` or `cancelled`. `cargoDamage` goes from 0 to 1.
- Each delivery has its own `id`. If you stop before storing `next`, it tells
  you what you had already read.
- `cursor_lost` (410) means that the mission data was replaced, for example
  with a backup. Start again without `after` and skip the `id`s you know.
- What the client did not report is `null`. `verified: false` is there because
  these numbers come from the player's computer.
- `kind` is `mission` today. Skip any other kind that you do not know, because
  other deliveries may be added.

### Announce, warn and kick

```http
POST /v1/announce   {"message": "Convoy at eight"}
POST /v1/warn       {"player": "6462beb5-924d-46fb-b282-e64dde1303c9", "reason": "Slow down"}
POST /v1/kick       {"player": "6462beb5-924d-46fb-b282-e64dde1303c9", "reason": "Ramming"}
```

`message` has 1 to 240 characters and `reason` 1 to 160, without control
characters. `player` is an `id` or a `fingerprint`. The player reads the reason.
The answer is `{"ok": true}`, and an announcement adds `recipients`, the number
of connections it was sent to.

### Bans and mutes

`POST /v1/bans` and `POST /v1/mutes`

```json
{ "fingerprint": "3f0c…64 characters", "until": 1798786400000, "reason": "Ramming" }
```

```json
{
  "ok": true,
  "ban": {
    "fingerprint": "3f0c…64 characters", "steamId": null,
    "until": 1798786400000, "reason": "Ramming",
    "createdAt": 1798700000000, "by": "operator-api"
  },
  "applied": true
}
```

A mute comes back as `mute`. `until` is at most ten years ahead. The player does
not need to be connected. A second ban for the same fingerprint replaces the
first, so repeating a request is safe. `GET /v1/bans` answers with `bans` and
`GET /v1/mutes` with `mutes`, both without the ones that have ended.

On a server with `STEAM_REQUIRED=true`, a ban or mute for a connected player
also covers their Steam account, in `steamId`. The list also shows the ones made
in the Manager for a Steam account alone: their `fingerprint` is `null`, and they
are lifted there.

`DELETE /v1/bans/<fingerprint>` answers
`{"ok": true, "removed": true, "applied": true}`, with `removed: false` when
there was nothing to lift.

`applied: false` means that the change is saved and will be in force after a
restart, but the running game could not be told.

Bans and mutes are kept in `manager/moderation.json`, in `DATA_DIR`, and last
through a restart. Only one process writes that file:

- **With the Manager**, the Manager does, and the game process asks it. The list
  is the one on its **Moderation** page, where `by` is the SteamID64 of whoever
  gave the sanction, and changes appear in its activity log.
- **With `MANAGER_ENABLED=false`**, the game process does.

The list stays when you change from one to the other. Use this API instead of
writing the file. There is room for 1000 bans and mutes.

## Errors

```json
{ "ok": false, "error": "player_not_found", "message": "That player is not connected." }
```

Use `error` in your code. `message` is for people and can change.

| Status | `error` |
| --- | --- |
| 400 | `invalid_json`, `invalid_message`, `invalid_reason`, `invalid_player`, `invalid_fingerprint`, `invalid_until`, `invalid_limit`, `invalid_offset`, `invalid_cursor` |
| 401 | `unauthorized` |
| 403 | `origin_refused`: requests with an `Origin` header come from a web page, and are refused |
| 404 | `not_found`, `player_not_found` |
| 405 | `method_not_allowed` |
| 409 | `busy`: the Manager is doing something else, try again shortly. `rules_full` |
| 410 | `cursor_lost` |
| 413 | `body_too_large` |
| 429 | `rate_limited`: 20 requests per second, and up to 40 at once |
| 500 | `internal_error` |
| 503 | `rules_unavailable`: bans and mutes cannot be read or saved. The server log says why |

The API never redirects.

## What stays the same

Under `/v1/`, the requests, fields and error codes on this page keep their
meaning. New requests, fields and codes can be added, so ignore what you do not
know. A change that would break a panel gets a new prefix, such as `/v2/`. The
location of `.console-control.json` and its `port` and `token` are stable too.

A server without this API answers `/v1/status` with status 404. The other paths
on the same port belong to `npm run console` and can change at any time.
