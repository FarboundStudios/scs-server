# Where is a player connected?

For people building overlays, telemetry tools, bots or their own API. It
describes what HeavyMP Server 1.1.1 and HeavyMP Launcher 1.0.5 expose today.

| You want | Use |
| --- | --- |
| The name of a server you know the address of | [Discovery](#1-server-name) |
| The players on your server(s) | [`/players`](#2-players-on-a-server) |
| The server **this PC** is connected to | [Local launcher status](#3-which-server-is-this-pc-on) |

The server name is **not** part of the ETS2 telemetry, and the launcher's local
status gives the server address, not its name. UDP port 34061 belongs to the launcher: do
not bind it from another tool.

## 1. Server name

```
GET https://server.example.org/manager/api/public/v1/server
```

No account or key. Useful fields: `name` (set by `SERVER_NAME`), `id`,
`status`, `online`, `playerCount`, `maxPlayers`, `serverVersion`. See the
[discovery API](discovery.md). Names and IDs are not unique: identify a server
by its origin (`https://server.example.org`).

## 2. Players on a server

```
GET https://server.example.org/players?limit=500&offset=0
```

```json
{
  "serverId": "community",
  "count": 1,
  "offset": 0,
  "limit": 500,
  "returned": 1,
  "maxPlayers": 32,
  "players": [
    {
      "id": "6462beb5-924d-46fb-b282-e64dde1303c9",
      "name": "Alice",
      "inGame": true,
      "paused": false,
      "position": { "x": 1200.5, "y": 10.2, "z": -3400.1, "heading": 0.25 },
      "truck": { "brand": "scania", "model": "s_2016" },
      "trailerCount": 1
    }
  ]
}
```

(Values are illustrative.) `limit` goes up to 500; page with `offset`.
`position` and `truck` can be `null`. The route returns HTTP 503 while the game
is stopped. Poll every few seconds at most.

- `id` is a **random session ID**: it changes at every connection. The list
  never includes a SteamID, even if the server requires a Steam account.
- `name` is chosen by the player's client. It is **not proof of identity**, and
  the same name can exist on different servers.

### Your own API

A web service cannot ask a player's PC where it is. It can poll `/players` on a
list of servers and store `{origin, serverName, players}`. To link a player to
one of your accounts reliably, have a small program on the player's PC (next
section) send the result to your API, with the player's consent and your own
authentication.

## 3. Which server is this PC on?

While the game session is running, the launcher serves its status on the
player's PC only, as Server-Sent Events:

```
GET http://127.0.0.1:34062/events
```

Each event is `data: {json}`. Relevant fields:

| Field | Meaning |
| --- | --- |
| `connected` | `true` once the server accepted the player |
| `id` | Session ID, the same as `id` in that server's `/players` |
| `name` | Player name |
| `server` | Joined server: `host`, `port`, `room`, `url` (launcher 1.0.5+) |
| `serverVersion` | Version announced by the server |

The status holds other data (chat, nearby players): read only what you need.
It accepts at most 8 listeners, and sends no CORS header, so a web page from
another origin cannot read it. Use a local program.

`server.url` is the origin to query: its `/players` list contains your `id`,
and [discovery](#1-server-name) gives its name.

[`examples/where-am-i.mjs`](examples/where-am-i.mjs) does this (Node.js 22+, no
dependency):

```sh
node where-am-i.mjs
```

```json
{
  "connected": true,
  "player": { "name": "Alice", "sessionId": "6462beb5-924d-46fb-b282-e64dde1303c9" },
  "server": { "name": "My HeavyMP Server", "id": "community", "address": "https://server.example.org" }
}
```

## Privacy

`/players` is public: anyone who knows the server address can read player names
and positions. If you collect them, tell your players, keep only what you need
and follow the data protection law that applies to you.

## Using this code

HeavyMP is under the [HeavyMP Open License](../LICENSE): a product built with it
must say **Built with HeavyMP - https://heavymp.com**.
