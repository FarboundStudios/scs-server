# Finished jobs

With `JOB_REPORTS=true` the server keeps every job its players finish, delivered
or cancelled, so a community can build a ranking or a logbook. It is off by
default because these are records about players.

- The owner and administrators read the last 200 jobs on the **Jobs** page of the
  Manager while the game server runs.
- The figures come from each player's own game. The server checks their format and
  size, but it **cannot verify them**, as with missions.
- Ordinary jobs need a client that sends them. Jobs of HeavyMP missions are also
  kept with clients that do not.
- Records are stored in the `job_reports` table of `data/missions.sqlite`, which is
  part of the Manager's backups. The server keeps the latest 50,000 jobs and
  accepts up to 200 a day per player. Turning the setting off stops saving and
  hides the list; it does not delete what was saved.

## What is kept

| Field | Meaning |
| --- | --- |
| `id` | Growing number, used to continue a list |
| `player`, `name` | Stable player key (the one missions use) and the name at that moment |
| `result` | `delivered` or `cancelled` |
| `missionId` | The HeavyMP mission this job belonged to, or `null` |
| `cargo`, `source`, `destination` | Game tokens, such as `pears` and `euroacres.erfurt` |
| `distanceKm`, `drivenKm` | Planned and driven kilometres |
| `cargoDamage` | From 0 to 1 |
| `income`, `revenue` | Offered and paid, in the game's currency |
| `massKg`, `truck` | Cargo mass; brand and model of the truck, without its plate |
| `endedAt`, `receivedAt` | Milliseconds since 1970, server time |

Measurements the game did not send are `null`.

## Reading them from code

`relay.jobs.list({after,limit})` returns up to `limit` jobs (100 by default, 500 at
most), oldest first:

```json
{ "enabled": true, "source": "client-sdk", "verifiedByServer": false, "jobs": [], "next": 0, "more": false }
```

Pass `next` as `after` to continue. Start with `after: 0` to read everything, or
omit `after` for the latest jobs. A mission's job is **one** record with its
`missionId`, so do not add missions to these totals again.

## Messages

The server announces `jobReports: 1` in the capabilities of its `welcome` message
when the setting is on. A client must not send reports otherwise.

```json
{ "type": "job_report", "ageSeconds": 12, "job": { "event": "job.delivered", "eventId": "…", "cargo": "pears", "source": "euroacres.erfurt", "destination": "sellplan.lodz", "drivenKm": 655 } }
{ "type": "job_report_reply", "id": "<eventId>", "ok": true }
```

`job` has the fields the game plugin sends in `dispatch_job`, plus
`vehicle: {brand, model}`. `ageSeconds` is how long ago the job ended, so a wrong
clock on the player's PC does not matter. The client keeps a job until it receives
`ok: true`, or `ok: false` without `retryAfterMs` (the job was refused). With
`retryAfterMs` it waits and sends it again. The server stores each `eventId` once
per player, so sending a job again is harmless.
