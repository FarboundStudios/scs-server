# Community server discovery API

Use `GET /manager/api/public/v1/server` on the same HTTPS origin as the
Manager and game WebSocket. This route requires no account, cookies or service
keys. It reports only instance metadata and aggregate counts.

Example response while the game is stopped:

```json
{
  "schema": 1,
  "service": "HeavyMP",
  "edition": "community",
  "game": "ets2",
  "id": "community",
  "name": "HeavyMP Community Server",
  "status": "stopped",
  "online": false,
  "serverVersion": "1.1.1",
  "gameVersion": "1.62.3.3s",
  "protocol": 1,
  "allowOptionalMods": false,
  "passwordRequired": false,
  "playerCount": 0,
  "maxPlayers": 2000,
  "map": null,
  "connection": {
    "auth": "guest",
    "room": "HeavyMP",
    "transport": "websocket",
    "path": "/heavymp"
  },
  "endpoints": {
    "health": "/health",
    "players": "/players",
    "manifest": "/content/manifest"
  }
}
```

- `game` is `ets2` (Euro Truck Simulator 2) or, once supported, `ats`. Launchers should treat a missing value as `ets2`.
- `status` is one of `stopped`, `starting`, `running`, `stopping` or
  `crashed`. The instance can be saved to a launcher list in any state.
- To discover or request the optional mod allowlist, send `X-HeavyMP-Optional-Allowlist: 1` on the discovery and manifest requests. For compatible launchers, `allowOptionalMods` indicates the running server’s permission, and `optionalOrder` in the manifest provides the approved slots and their revision. Shared archives remain available to older launchers.
- `map`, when available, contains the active `module` and `revision`. The
  manifest route provides the full content list, which a launcher should
  verify before connecting.
- `connection.auth` is `guest`. The client connects directly with its display
  name and a persistent local identity. Discovery does not transmit credentials.
- `passwordRequired` tells the launcher to ask for the server password before
  joining. It is only a yes or no: the password itself is never published. Treat
  a missing value as `false`. `/health` and `/servers` report the same value.
- All connection paths resolve against the origin the user selected.
  Identify favourites by origin since different communities can use the
  same instance ID. This API doesn't register instances in a central list.

## Joining a server with a password

Add the password to the client's `join` message, together with the capability
that tells the server your client understands the answers below:

```json
{"type": "join", "password": "what the player typed", "capabilities": {"serverPassword": 1}}
```

The other fields stay as they are. With the included client, pass `password` in
the configuration of `createClient`. The server can answer with these `error`
codes:

| Code | Meaning | What to do |
| --- | --- | --- |
| `password_required` | The server has a password and none was sent | Stop and ask the player |
| `password_wrong` | It is not the right password | Stop and ask again |
| `password_attempts` | The server received too many wrong passwords | Try again a little later |
| `not_listed` | Only players added by the owner can join. `reason` has the player's own fingerprint, to send to the owner | Stop |

Players the owner has listed, and staff, join without the password even when
`passwordRequired` is `true`, so let the player leave it empty. A client that
doesn't send the capability gets `update_required` or `access_denied` instead,
which existing clients already treat as final.

Keep a saved password per origin and never send it to another one.

## Example launcher integration

Call the adapter from the launcher's main process with the address the user
entered. For Electron, pass `net.fetch` when using Electron networking.

```js
import {discoverCommunityServer} from './server-discovery.mjs';

const server = await discoverCommunityServer('https://server.example.org');

if (server.online) {
  console.log(server.name, server.gameVersion, server.playerCount);
  console.log(server.websocketUrl, server.endpoints.manifest);
}
```

For a local first run, use `npm run discover -- http://127.0.0.1:30007`.
The adapter accepts HTTP only on loopback for development. It rejects
redirects and builds connection URLs on the selected origin.
