# MeshMonitor REST API Documentation

## Overview

The MeshMonitor API provides RESTful endpoints for managing Meshtastic mesh network data. All endpoints return JSON responses and follow standard HTTP status codes.

**Base URL:** `http://localhost:8080/api` (production) or `http://localhost:3001/api` (development)

**Content Type:** All requests and responses use `application/json`

## Authentication

Most endpoints require authentication. MeshMonitor supports:

- **Session cookies** — from a browser login (`POST /api/auth/login`)
- **Bearer tokens** — long-lived API tokens issued from the Settings UI; send as `Authorization: Bearer <token>`

Both mechanisms work on the legacy `/api/*` endpoints **and** the versioned `/api/v1/*` endpoints (as of 4.13.2). A Bearer token acts as its owning user: it carries exactly that user's per-source permissions, so a request only succeeds where the user would be allowed. On endpoints that permit anonymous access, an **absent or invalid** Bearer token falls through to the anonymous user rather than being rejected; a **valid** token always takes precedence over the anonymous fallback. (The `/api/v1/*` routes are Bearer-only — they never fall through to a session cookie or anonymous.)

Public endpoints are limited to health checks and the optional anonymous read-only mode (`DISABLE_ANONYMOUS=false`).

## API Versioning & Per-Source Scoping

::: warning Breaking change — v1 root paths were removed in 4.14
**The canonical v1 shape is `/api/v1/sources/{sourceId}/...`.**

The old v1 root paths (`/api/v1/nodes`, `/api/v1/messages`, etc.) were deprecated in 4.13 with a one-release `Warning: 299` grace period and **removed in 4.14** — they now return `404`. Migrate to the per-source shape.
:::

### Canonical v1 endpoints (4.13+)

All v1 requests require `Authorization: Bearer mm_v1_...` except `GET /api/v1/docs`.

Use `"default"` as the `{sourceId}` to target the primary source without looking up its ID. It resolves to the [default Meshtastic source](/features/multi-source#default-meshtastic-source) set in Global Settings, when that source is enabled and the token can read it; otherwise to the oldest enabled source the token can read.

Per-source resources:
- `GET /api/v1/sources` — list sources the token can read
- `GET /api/v1/sources/{sourceId}/nodes`
- `GET /api/v1/sources/{sourceId}/messages`
- `GET /api/v1/sources/{sourceId}/channels`
- `GET /api/v1/sources/{sourceId}/telemetry`
- `GET /api/v1/sources/{sourceId}/traceroutes`
- `GET /api/v1/sources/{sourceId}/network`
- `GET /api/v1/sources/{sourceId}/packets`
- `GET /api/v1/sources/{sourceId}/status`
- `GET /api/v1/sources/{sourceId}/nodes/{nodeId}/position-history`
- `GET /api/v1/sources/{sourceId}/solar?nodeId=&start=&end=`

Deployment-global (no sourceId):
- `GET /api/v1/channel-database`

### What a token can read

An API token carries the permissions of the user who made it, and each request
is checked on the source in its path:

- The mount needs its permission **on that source**: `nodes:read` for `nodes`,
  `telemetry` and `network`; `messages:read` for `messages` and `channels`;
  `traceroute:read` for `traceroutes`; `packetmonitor:read` for `packets`.
  `status` needs the install-wide `info:read`.
- Node rows, telemetry rows and traceroutes are limited to the channels the
  user can view **on that source**. A channel grant on one source does not open
  the same channel number on another.
- `default` resolves to the first source the user holds the mount's permission
  on, and is then checked like any other source.

::: warning Changed in 4.17
These fields and rows are now withheld unless the token's user holds the grant
named, on the source in the path. Admin tokens, and tokens of users who hold
every grant, get the same replies as before.

| Endpoint | What changed |
| --- | --- |
| `GET …/nodes`, `GET …/nodes/{nodeId}` | `latitudeOverride`, `longitudeOverride` and `altitudeOverride` are left out for a node whose position override is private, unless the user holds `nodes_private:read` on that source. The reported `latitude` / `longitude` are unchanged. `uptimeSeconds` on the single-node read now comes from this source only. |
| `GET …/network/topology` | Lists the same nodes as `…/nodes` (channel grants apply). `latitude` / `longitude` are the reported position, not a private override, without `nodes_private:read`; `null` when the position came from a channel the user cannot view. `edges` is empty without `traceroute:read` on the source. |
| `GET …/network` | `tracerouteCount` is `0` without `traceroute:read` on the source. |
| `GET …/network/direct-neighbors` | Returns the statistics of the source in the path. It used to return every source's. |
| `GET …/telemetry?type=…`, `GET …/telemetry/count` | Limited to the source in the path. They used to read every source. |
| `GET …/telemetry`, `GET …/telemetry/{nodeId}` | `latitude` / `longitude` / `altitude` rows of a node with a private position are left out without `nodes_private:read`. A 64-character MeshCore public key needs `nodes:viewOnMap` on the source. |
| `GET …/nodes/{nodeId}/position-history` | The private-position check reads the node on the source in the path. A MeshCore public key needs `nodes:viewOnMap`. |
| `GET …/nodes/{nodeNum}/copy-candidates` | Lists another source only when the user holds `nodes:read` on it. |
| `GET …/status` | `connected` and `nodeResponsive` describe the source in the path (an MQTT or MeshCore source used to answer with the primary source's). `localNodeNum`, `localNodeId`, `longName` and `shortName` are `null` without `nodes:read` on that source. |
| `GET /api/v1/metrics` | Per-node series are exported only for nodes on channels the user can view on that source. |

Refusals on these routes that changed now use the standard error body
`{ "success": false, "error": "<message>", "code": "FORBIDDEN" }`.
:::

### MeshCore sources on v1

The read endpoints serve MeshCore sources as well as Meshtastic ones: `nodes`, `channels`, `packets`, `traceroutes`, `network` and `messages`. The permissions are the same as for a Meshtastic source (see [What a token can read](#what-a-token-can-read)).

**The `protocol` field.** Every row on these endpoints now carries `protocol`, either `"meshtastic"` or `"meshcore"`. Meshtastic rows change in no other way.

**Node ids.** A MeshCore node has `nodeId` `mc:<publicKey>`, where `<publicKey>` is the 64-character hex public key. Rows also carry `publicKey`, `nodeKey` and a synthetic `nodeNum`. Do not join on `nodeNum`: it derives from the key and has no meaning on the mesh. Wherever a request takes a node id, `mc:<publicKey>` and the bare 64-character hex key both work.

| Endpoint | What a MeshCore source returns |
| --- | --- |
| `GET …/nodes` | Contacts, with role, name and last-heard. Positions follow `nodes:viewOnMap`. A private position override needs `nodes_private:read`. |
| `GET …/channels` | Channel slots. Slots above 7 need `messages:read`. A slot's `psk` (the channel secret) shows only to admins and to users with `channel_<n>:write` on slots 0 to 7; `messages:read` shows the slot, never the secret. |
| `GET …/messages` | Channel and direct messages. `timestamp` is the sender's clock. `since` and the sort order use arrival time (`createdAt`). |
| `GET …/packets` | The MeshCore packet log, in snake_case (`payload_type`, `route_type`, `path_hops`, `node_key`). Takes `payload_type`, `route_type`, `since`, `limit` and `offset`. A group packet you may read carries `plaintext`. The packet monitor must be on for the source. |
| `GET …/traceroutes` | Traces started from MeshMonitor, as a round trip. `fromNode*` is your radio and `toNode*` is the target or the turnaround hop; `routeBack` and `snrBack` hold the return leg. `route` holds synthetic node numbers (`4294967295` when a hop did not resolve). `hops[]` lists each hop's `publicKey`, `hash` and `snr`. |
| `GET …/network` | Node and trace counts for the source. |

The Meshtastic-only packet filters `portnum`, `from_node`, `to_node`, `channel` and `encrypted` answer `400` with code `UNSUPPORTED_FILTER` on a MeshCore source.

#### POST /api/v1/sources/{sourceId}/messages (MeshCore)

Send a message through a MeshCore source. The request goes to the radio.

::: warning Airtime cost
A MeshCore channel message is a flood. Every repeater in range sends it again. A 100-character channel message costs about 0.46 s of airtime × (1 + the number of repeaters that hear it) per send on the US narrow presets. The rate limit is 30 messages per minute per client (set by `RATE_LIMIT_MESSAGES`). The limit also covers `POST /api/messages/send`. One bucket per client IP is shared across all send routes, and a limited request gets `429` with `code: "RATE_LIMITED"` and `retryAfterSeconds`. A script that sends at that limit can saturate a busy mesh. Send the least you can. Do not loop a send on a timer without a cap of your own.
:::

Body:

| Field | Type | Notes |
| --- | --- | --- |
| `text` | string | Required. |
| `channel` | integer 0–255 | Channel slot. Use this or `toNodeId`, not both. |
| `toNodeId` | string | `mc:<publicKey>` or a 64-character hex key. Sends a direct message. |
| `scope` | string, up to 63 characters | Optional region for a channel message. Not allowed with `toNodeId`. |
| `senderName` | string, 1–31 bytes | Optional. Send a channel message under this name instead of the node's name. Off by default; see [Send under another name](#send-under-another-name). Not allowed with `toNodeId`. |

Limits:

- A message never splits or queues. It must fit in one packet: 150 bytes for a direct message, 130 bytes for a channel message, 120 bytes for a channel message with a `scope`. The count is UTF-8 bytes, not characters.
- MeshMonitor sends the message once. It never retries on its own.
- A direct message needs `messages:write` on the source. A channel message needs write on that channel slot.
- The send shares the rate-limit bucket of the web UI's message sends.

Success returns `201`:

```json
{
  "success": true,
  "data": {
    "messageId": "…",
    "requestId": null,
    "deliveryState": "pending",
    "messageCount": 1,
    "text": "hello",
    "channel": 2,
    "toNodeId": "broadcast",
    "protocol": "meshcore"
  }
}
```

For a direct message, `channel` is `-1` and `toNodeId` is the `mc:` id.

| Status | Code | Cause |
| --- | --- | --- |
| 400 | `INVALID_INPUT` | Missing text, both or neither of `channel` and `toNodeId`, a bad channel or key, or a bad `scope`. |
| 400 | `SEND_FAILED` | The radio refused the send. |
| 403 | `FORBIDDEN` | The token's user lacks the write grant. |
| 403 | `SENDER_NAME_DISABLED` | `senderName` was sent but the source does not allow it. |
| 403 | `SENDER_NAME_NOT_ALLOWED` | `senderName` is not on the source's allowed list. |
| 409 | `TX_DISABLED` | The source is receive-only. |
| 409 | `CLIENT_REPEAT_ON`, `CHANNEL_KEY_UNAVAILABLE` | `senderName` only: the companion has client repeat on, or the channel key is not stored. |
| 413 | `PAYLOAD_TOO_LARGE` | The text is over the byte limit for its kind. |
| 422 | `FIRMWARE_UNSUPPORTED` | `senderName` only: the companion firmware is older than 1.16. |
| 429 | — | The message rate limit was hit. |
| 503 | `SOURCE_NOT_CONNECTED` | The MeshCore source is offline. |

##### Send under another name {#send-under-another-name}

A bot or alert script can post on a MeshCore channel under a name of its own, such as `Alerts Bot`, instead of the node's name. This is off by default.

- A source admin turns it on and lists the names it allows: `PUT /api/sources/{id}/meshcore/config/sender-names` with `{"enabled": true, "allowedNames": ["Alerts Bot"]}` (up to 16 names; needs `configuration:write` on the source), or **Device Configuration, API sender names** in the web UI. `GET` on the same path reads the list.
- A caller needs its normal write grant on the channel **and** a name from that list. Names match exactly (case-sensitive). A name that is the node's own name needs no list entry.
- A name is 1 to 31 bytes, with no `:`, no control, bidi or zero-width characters, and no leading `#`.
- The text limit is 155 bytes minus the name's bytes minus 2, which is 5 bytes lower than a normal send. Over it answers `413`.
- Channel messages only. A direct message with `senderName` answers `400`. A Meshtastic source answers `400`.
- Needs companion firmware 1.16 or later (`422` `FIRMWARE_UNSUPPORTED`) and **client repeat off** (`409` `CLIENT_REPEAT_ON`).
- Every send under a name writes an audit row (`meshcore_message_sent_as`) with the source, channel, name, scope, byte count and message id. It never stores the text. A refused attempt writes `meshcore_message_sent_as_denied`.
- The radio's own copy of the packet is dropped, so the message appears once. A resend of such a message goes out raw under the same name and is refused if the name has since left the list.

::: warning Impersonation
MeshCore does not prove who sent a channel message. Anyone who holds the channel write grant on a source that allows a name can post as that name, and receivers cannot tell. List only names you want your API callers to use.
:::

#### Actions on MeshCore sources

Two actions run on a MeshCore source. Name the target in `destination` (or `nodeId`) as `mc:<publicKey>` or a 64-character hex key.

- `POST …/actions/traceroute` needs `traceroute:write`. It is fire-and-forget: the call answers `200` as soon as MeshMonitor accepts the request, and the trace runs in the background. The result appears later in `GET …/traceroutes`. MeshMonitor never retries a trace. The source must be a Companion device and the contact must be known, or the call answers `409` `MESHCORE_TRACE_FAILED`.
- `POST …/actions/request-telemetry` is new and works on both protocols. It needs `messages:write`.
  - On Meshtastic, `type` is `device`, `environment`, `airQuality` or `power`. The default is `device`.
  - On MeshCore, `type` is required and is `status` or `lpp`. Any other value answers `400` `INVALID_INPUT`.
  - A MeshCore source allows one transmission per 60 seconds. A request inside that gate answers `429` `RATE_LIMITED` with a `Retry-After` header (seconds) and `retryAfter` in the body.
  - Add `"wait": true` to opt in to the radio queue (#6493). The call then holds until the packet is sent (up to 180 s), instead of answering `429`. A newer request from the same user on the same source replaces a waiting one and the older call answers `409` `MESH_TX_SUPERSEDED`. An optional `requestId` (8 to 64 characters of `[A-Za-z0-9_-]`) lets you read the queue place with `GET /api/sources/:id/meshcore/tx-queue/:requestId`. See [API reference](API_REFERENCE.md#manual-meshcore-actions-wait-for-the-radio-slot-6493). Without `wait` the quick `429` stays.
  - Other errors: `409` `TX_DISABLED`, `503` `SOURCE_NOT_CONNECTED` or `TELEMETRY_UNAVAILABLE`.

The other actions (`request-position`, `request-nodeinfo`, `request-neighbors`) are Meshtastic-only. On a MeshCore source they answer `400` `SOURCE_NOT_MESHTASTIC`.

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"destination":"mc:<publicKey>","type":"status"}' \
  "http://localhost:8080/api/v1/sources/$SOURCE/actions/request-telemetry"
```

### Migration table

| Legacy v1 path (≤ 4.12)                               | Canonical v1 path (4.13+)                         |
| ------------------------------------------------------ | -------------------------------------------------- |
| `GET /api/v1/nodes?sourceId=X`                        | `GET /api/v1/sources/X/nodes`                     |
| `GET /api/v1/messages?sourceId=X`                     | `GET /api/v1/sources/X/messages`                  |
| `GET /api/v1/channels?sourceId=X`                     | `GET /api/v1/sources/X/channels`                  |
| `GET /api/v1/telemetry?sourceId=X`                    | `GET /api/v1/sources/X/telemetry`                 |
| `GET /api/v1/traceroutes?sourceId=X`                  | `GET /api/v1/sources/X/traceroutes`               |
| `GET /api/v1/network?sourceId=X`                      | `GET /api/v1/sources/X/network`                   |
| `GET /api/v1/packets?sourceId=X`                      | `GET /api/v1/sources/X/packets`                   |
| `GET /api/v1/status?sourceId=X`                       | `GET /api/v1/sources/X/status`                    |
| `GET /api/v1/nodes/{id}/position-history?sourceId=X`  | `GET /api/v1/sources/X/nodes/{id}/position-history` |

### Migration curl example

```bash
TOKEN="mm_v1_your_token_here"
SOURCE="01J3ABCDEFG"  # or use "default" for the primary source

# Legacy (≤ 4.12) — DEPRECATED, removed in 4.14
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8080/api/v1/nodes?sourceId=$SOURCE"

# Canonical (4.13+)
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8080/api/v1/sources/$SOURCE/nodes"
```

## Error Handling

The API uses standard HTTP status codes and returns error responses in the following format:

```json
{
  "error": "Error message description",
  "details": "Optional detailed error information"
}
```

v1 API errors use the envelope format:

```json
{
  "success": false,
  "error": "sourceId is required",
  "code": "MISSING_SOURCE_ID"
}
```

Per-source v1 endpoints return `400 MISSING_SOURCE_ID` when `sourceId` is absent from a request that requires it. There is no silent fallback to the primary source.

**Transmit-disabled sources (`409 TX_DISABLED`):** any transmit action — message send, traceroute,
position/nodeinfo/neighbor/telemetry request, or remote-node admin command — returns `409` with
`code: "TX_DISABLED"`. Two independent causes trigger it, one per source type:

- **Meshtastic** — the target source's LoRa radio has `lora.txEnabled = false` (receive-only mode;
  see [Receive-Only Mode](../features/receive-only-mode.md)).
- **MeshCore** — the target source has the per-source `meshcoreReceiveOnly` setting turned on
  (see [MeshCore Receive-Only Mode](../features/meshcore-receive-only.md)).

```json
{
  "success": false,
  "error": "Transmit is disabled on this source",
  "code": "TX_DISABLED"
}
```

Nothing is transmitted. For Meshtastic, re-enable **TX Enabled** in the source's LoRa configuration
to clear it. This applies to both the v1 endpoints above and the equivalent main-API routes
(`/api/messages/send`, `/api/traceroute`, `/api/position/request`, `/api/nodeinfo/request`,
`/api/neighborinfo/request`, `/api/telemetry/request`, `/api/admin/commands`).

For MeshCore, turn off receive-only mode for the source (MeshCore Settings, or
`POST /api/settings?sourceId=<id>` with `meshcoreReceiveOnly: "false"`) to clear it. The MeshCore
message is:

```json
{
  "success": false,
  "error": "Transmission blocked: this MeshCore source is configured for receive-only operation.",
  "code": "TX_DISABLED"
}
```

MeshCore routes gated behind `409 TX_DISABLED` (mounted under
`/api/sources/:id/meshcore`):

```
POST /messages/send
POST /rooms/login | /rooms/login-with-saved | /rooms/post
POST /contacts/:publicKey/reset-path | /discover-path | /discover | /regions/discover
POST /contacts/:publicKey/trace-path | /ping | /share
POST /nodes/:publicKey/telemetry/poll | /telemetry/query
POST /neighbors/request                       (only the remote-node branch; the
                                                local/no-key branch is unaffected)
GET  /contacts/:publicKey/neighbours           ← GET, not POST
POST /admin/login | /admin/login-with-saved
POST /admin/cli
GET  /admin/status/:publicKey                  ← GET, not POST
POST /cli                                      (only the `advert` / `advert.zerohop` verbs; every
                                                 other local CLI verb still works)
POST /advert                                   (body `{ mode: 'zero_hop' | 'flood' }`; missing = zero_hop)
POST /automation/announce/send | /automation/timers/:triggerId/run
```

Two of these are **`GET`** requests that transmit — `GET /contacts/:publicKey/neighbours` (asks a
remote repeater for its neighbour table) and `GET /admin/status/:publicKey` (polls a remote node for
status). An API consumer scanning only `POST` routes for transmit side effects will miss both.

**Common Status Codes:**
- `200` - Success
- `400` - Bad Request (invalid parameters, or missing `sourceId` on a per-source endpoint)
- `404` - Not Found
- `409` - Conflict (e.g. `TX_DISABLED` — target source is in receive-only mode)
- `500` - Internal Server Error

## Endpoints

### Health Check

#### GET /api/health

Returns the current health status of the application.

**Response:**
```json
{
  "status": "ok",
  "timestamp": "2024-01-01T12:00:00.000Z",
  "nodeEnv": "production"
}
```

**Example:**
```bash
curl -X GET http://localhost:8080/api/health
```

---

## Node Management

### Get All Nodes

#### GET /api/nodes

Retrieves all nodes from the database.

**Response:**
```json
[
  {
    "nodeNum": 123456789,
    "nodeId": "!075bcd15",
    "longName": "Base Station Alpha",
    "shortName": "BSA",
    "hwModel": 9,
    "role": 2,
    "hopsAway": 3,
    "macaddr": null,
    "latitude": 40.7128,
    "longitude": -74.0060,
    "altitude": 10,
    "batteryLevel": 85,
    "voltage": 3.7,
    "channelUtilization": 15.2,
    "airUtilTx": 8.5,
    "lastHeard": 1640995200,
    "snr": 12.5,
    "rssi": -45,
    "createdAt": 1640990000,
    "updatedAt": 1640995200
  }
]
```

**Example:**
```bash
curl -X GET http://localhost:8080/api/nodes
```

### Get Active Nodes

#### GET /api/nodes/active

Retrieves nodes that have been active within a specified time period.

**Query Parameters:**
- `days` (optional, integer): Number of days to look back (default: 7)

**Response:**
Same as `/api/nodes` but filtered for recent activity.

**Example:**
```bash
# Get nodes active in the last 3 days
curl -X GET "http://localhost:8080/api/nodes/active?days=3"
```

### Get Node Identity Changes

#### GET /api/nodes/identity-changes

Lists candidate Meshtastic 2.8 node-number changes on one source. Firmware 2.8
derives a node's number from its public key rather than its MAC address, so an
upgraded node appears as a brand-new node with its history orphaned under the
old number. This endpoint reports which new node looks like which old one.

**Read-only and advisory.** Nothing is merged, moved or deleted on the strength
of a detection — merging is a separate, operator-initiated action (see below).
See [Node Number Changes (2.8)](/features/node-identity-changes).

**Permission:** `nodes:read` on the requested source.

**Query Parameters:**
- `sourceId` (**required**, string): the source to inspect. Detection never
  compares nodes across sources — there is no cross-source mode.

**Response:**
```json
{
  "success": true,
  "data": {
    "sourceId": "source-1",
    "truncated": false,
    "options": {
      "appearWindowSeconds": 7776000,
      "quietLookbackSeconds": 2592000,
      "graceSeconds": 43200,
      "minQuietSeconds": 21600,
      "includeNameBasis": false
    },
    "detections": [
      {
        "successor": {
          "nodeNum": 3649751816,
          "nodeId": "!d992eb08",
          "longName": "Base Station",
          "shortName": "BASE",
          "hwModel": 43,
          "firmwareVersion": "2.8.0.47db0e3",
          "lastHeard": 1788400000,
          "createdAt": 1788230000,
          "hasPublicKey": true
        },
        "predecessor": { "nodeNum": 1127553444, "nodeId": "!433d1ba4", "...": "same shape" },
        "basis": "derivedNodeNum",
        "confidence": "high",
        "derivedFromPredecessorKey": true,
        "successorNodeNumIsKeyDerived": true,
        "predecessorNodeNumIsKeyDerived": false,
        "publicKeyMatches": true,
        "nameMatches": true,
        "hwModelMatches": true,
        "successorFirmwareIs28OrLater": true,
        "predecessorQuietForSeconds": 172800,
        "handoverGapSeconds": 400,
        "otherCandidateCount": 0
      }
    ]
  }
}
```

`basis` is one of:
- `derivedNodeNum` — the predecessor's public key CRC-32s to exactly the
  successor's node number, which is the firmware's own 2.8 rule. Verified.
- `publicKey` — both entries carry the same public key.

Only these two, key-verified bases are reported. A third signal — matching long
and short names for keyless nodes — exists but is off by default
(`includeNameBasis`), because a name match is a guess and this list is what an
operator merges history on.

Public keys themselves are never returned; only `hasPublicKey`. All timestamps
are unix **seconds**.

**Example:**
```bash
curl -X GET "http://localhost:8080/api/nodes/identity-changes?sourceId=source-1"
```

### Preview a Node Identity Merge

#### POST /api/nodes/identity-changes/merge/preview

Dry-runs a merge: counts, per table, every row that would be re-keyed onto the
surviving node number, every row that would be removed, and everything that
would deliberately stay behind. **Writes nothing.**

The response is produced by the same code that performs the merge — the merge
re-runs this plan inside its own transaction and applies exactly it — so the
preview cannot drift from what actually happens.

**Permission:** `nodes:write` on the source **and** an administrator account.

**Request Body:**
- `sourceId` (**required**, string): the source both nodes live on. A merge never
  crosses sources.
- `fromNodeNum` (**required**, number or `!hex`): the node being retired.
- `toNodeNum` (**required**, number or `!hex`): the node that survives.

**Response:**
```json
{
  "success": true,
  "data": {
    "sourceId": "source-1",
    "fromNodeNum": 1127553444,
    "toNodeNum": 3649751816,
    "fromNodeId": "!433d1ba4",
    "toNodeId": "!d992eb08",
    "entries": [
      { "table": "telemetry", "column": "nodeNum", "action": "rekey", "rows": 4210 },
      { "table": "messages", "column": "id", "action": "dropCollision", "rows": 2,
        "note": "Same packet id held by both nodes; the surviving node's row is kept." },
      { "table": "nodes", "column": "nodeNum", "action": "deleteNodeRow", "rows": 1 }
    ],
    "totalRowsRekeyed": 95413,
    "totalRowsDropped": 3,
    "journalPkCount": 40,
    "undoable": true,
    "undoBlockedReason": null,
    "notRekeyed": [ { "table": "estimated_positions", "reason": "Global by design…" } ],
    "warnings": [],
    "detectionBasis": "derivedNodeNum"
  }
}
```

`action` is one of `rekey`, `moveRow`, `dropCollision`, `dropSelfLoop`,
`dropRow`, `deleteNodeRow`, `patchNodeRow`.

`detectionBasis` is `derivedNodeNum` / `publicKey` when a key-verified detection
backs this exact pair, or `manual` when it does not. `manual` is allowed but
recorded on the audit row.

`undoable: false` means the merge is too large to journal a complete undo for.
It can still be performed, but only with `acknowledgeNoUndo: true`.

**Errors:** `404 NODE_NOT_FOUND`, `400 SAME_NODE`, `400 INVALID_NODE`,
`400 SOURCE_REQUIRED`.

### Merge Node Identities

#### POST /api/nodes/identity-changes/merge

Re-keys the retired node's history onto the surviving node's number and removes
the retired node's entry. Runs as **one transaction** on SQLite, PostgreSQL and
MySQL: it either completes or changes nothing.

**Permission:** `nodes:write` on the source **and** an administrator account.

**Request Body:**
- `sourceId`, `fromNodeNum`, `toNodeNum` — as for the preview.
- `confirm` (**required**, boolean): must be `true`. Without it the request is
  refused, so a merge cannot happen on a call that never previewed.
- `acknowledgeNoUndo` (optional, boolean): required only when the preview
  reported `undoable: false`.

**Response:**
```json
{
  "success": true,
  "data": {
    "mergeId": "0f2f6f7a-…",
    "plan": { "…": "the plan that was applied, same shape as the preview" },
    "detectionBasis": "derivedNodeNum"
  }
}
```

**Errors:** `400 CONFIRMATION_REQUIRED`, `409 UNDO_UNAVAILABLE`, plus the
preview's errors.

**Example:**
```bash
curl -X POST "http://localhost:8080/api/nodes/identity-changes/merge" \
  -H "Content-Type: application/json" \
  -d '{"sourceId":"source-1","fromNodeNum":1127553444,"toNodeNum":3649751816,"confirm":true}'
```

### List Node Identity Merges

#### GET /api/nodes/identity-changes/merges

Merges recorded on one source, newest first. Each row is the audit record and
the handle an undo is aimed at.

**Permission:** `nodes:read` on the requested source.

**Query Parameters:**
- `sourceId` (**required**, string).

**Response:**
```json
{
  "success": true,
  "data": {
    "merges": [
      {
        "id": "0f2f6f7a-…",
        "sourceId": "source-1",
        "fromNodeNum": 1127553444,
        "toNodeNum": 3649751816,
        "fromNodeId": "!433d1ba4",
        "toNodeId": "!d992eb08",
        "basis": "derivedNodeNum",
        "mergedAt": 1788478000000,
        "mergedBy": "admin",
        "rowsRekeyed": 95413,
        "rowsDropped": 3,
        "undoable": true,
        "undoBlockedReason": null,
        "undoneAt": null,
        "undoneBy": null
      }
    ]
  }
}
```

`mergedAt` / `undoneAt` are **milliseconds**.

### Undo a Node Identity Merge

#### POST /api/nodes/identity-changes/merges/:mergeId/undo

Reverses a merge, restoring the re-keyed rows, the removed rows and the retired
node's entry. One transaction, like the merge itself.

**Permission:** `nodes:write` on the source **and** an administrator account.

**Request Body:**
- `sourceId` (**required**, string): the source the caller's permission is
  checked against. The merge must belong to it — checked before anything is
  written.

**Errors:**
- `404 MERGE_NOT_FOUND`
- `403 WRONG_SOURCE` — the merge belongs to another source.
- `409 ALREADY_UNDONE`
- `409 UNDO_UNAVAILABLE` — the merge was too large to journal.
- `409 LATER_MERGE_PENDING` — a newer merge involving one of these nodes is
  still in place; undo that one first.
- `409 NODE_REAPPEARED` — the retired node number exists again, so restoring the
  snapshot would collide with a live row.

Rows created **after** the merge keep the new node number: undo puts back what
the merge moved, not traffic that arrived since.

### Set Node Favorite Status

#### POST /api/nodes/:nodeId/favorite

Sets or removes favorite status for a node, with optional synchronization to the Meshtastic device.

**Path Parameters:**
- `nodeId` (required, string): Node ID (e.g., "!a2e4ff4c")

**Request Body:**
```json
{
  "isFavorite": true,
  "syncToDevice": true
}
```

**Parameters:**
- `isFavorite` (required, boolean): Whether to mark the node as favorite
- `syncToDevice` (optional, boolean): Whether to sync to device via admin messages (default: true)

**Response:**
```json
{
  "success": true,
  "nodeNum": 2732916556,
  "isFavorite": true,
  "deviceSync": {
    "status": "success"
  }
}
```

**Device Sync Status:**
- `success` - Successfully synced to device
- `failed` - Device sync failed (includes error message)
- `skipped` - Device sync was not attempted (syncToDevice=false)

**Response with Device Sync Failure:**
```json
{
  "success": true,
  "nodeNum": 2732916556,
  "isFavorite": false,
  "deviceSync": {
    "status": "failed",
    "error": "Not connected to Meshtastic node"
  }
}
```

**Error Responses:**
- `400`: Missing or invalid nodeId
- `400`: Missing or invalid isFavorite parameter
- `500`: Failed to update database

**Example:**
```bash
# Mark node as favorite and sync to device
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"isFavorite": true, "syncToDevice": true}' \
  http://localhost:8080/api/nodes/!a2e4ff4c/favorite

# Remove favorite (database only, no device sync)
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"isFavorite": false, "syncToDevice": false}' \
  http://localhost:8080/api/nodes/!a2e4ff4c/favorite
```

**Notes:**
- Database update succeeds even if device sync fails (graceful degradation)
- Device sync uses Meshtastic admin messages (ADMIN_APP portnum 6)
- Local TCP connections do not require session passkeys (admin.proto fields 39/40)
- Requires firmware version >= 2.7.0 for device favorites support
- Frontend displays sync status in browser console
- Favorite status is local-only; devices do not broadcast favorite status in NodeInfo
- Manual favorite/unfavorite actions set `favoriteLocked=true`, protecting the node from auto-favorite automation

---

### Toggle Favorite Lock

#### POST /api/nodes/:nodeId/favorite-lock

Toggles the favorite lock status for a node. Locked nodes are protected from auto-favorite automation changes.

**Path Parameters:**
- `nodeId` (required, string): Node ID (e.g., "!a2e4ff4c")

**Request Body:**
```json
{
  "locked": true
}
```

**Parameters:**
- `locked` (required, boolean): Whether to lock the node's favorite status from automation

**Response:**
```json
{
  "success": true,
  "nodeNum": 2732916556,
  "favoriteLocked": true
}
```

**Error Responses:**
- `400`: Missing or invalid `locked` parameter, or invalid nodeId format
- `500`: Failed to update lock status

**Example:**
```bash
# Lock a node (protect from auto-favorite automation)
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"locked": true}' \
  http://localhost:8080/api/nodes/!a2e4ff4c/favorite-lock

# Unlock (allow automation to manage this node)
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"locked": false}' \
  http://localhost:8080/api/nodes/!a2e4ff4c/favorite-lock
```

**Notes:**
- Locked nodes (`favoriteLocked=true`) are never modified by auto-favorite or auto-sweep
- Unlocking a currently-favorited node adds it to the auto-favorite managed list so automation can manage it
- Requires `nodes:write` permission

---

## Message Management

### Get Messages

#### GET /api/messages

Retrieves messages with pagination support.

**Query Parameters:**
- `limit` (optional, integer): Maximum number of messages to return (default: 100, max: 1000)
- `offset` (optional, integer): Number of messages to skip (default: 0)

**Response:**
```json
[
  {
    "id": "123456789-1640995200",
    "fromNodeNum": 123456789,
    "toNodeNum": 4294967295,
    "fromNodeId": "!075bcd15",
    "toNodeId": "!ffffffff",
    "text": "Hello mesh network!",
    "channel": 0,
    "portnum": 1,
    "timestamp": 1640995200000,
    "rxTime": 1640995201,
    "createdAt": 1640995201000
  }
]
```

**Example:**
```bash
# Get latest 50 messages
curl -X GET "http://localhost:8080/api/messages?limit=50&offset=0"
```

### Get Channel Messages

#### GET /api/messages/channel/:channel

Retrieves messages for a specific channel.

**Path Parameters:**
- `channel` (required, integer): Channel number (0-7)

**Query Parameters:**
- `limit` (optional, integer): Maximum number of messages to return (default: 100)

**Response:**
Same format as `/api/messages` but filtered by channel.

**Example:**
```bash
# Get messages from channel 1
curl -X GET http://localhost:8080/api/messages/channel/1
```

### Get Direct Messages

#### GET /api/messages/direct/:nodeId1/:nodeId2

Retrieves direct messages between two specific nodes.

**Path Parameters:**
- `nodeId1` (required, string): First node ID (e.g., "!075bcd15")
- `nodeId2` (required, string): Second node ID (e.g., "!a1b2c3d4")

**Query Parameters:**
- `limit` (optional, integer): Maximum number of messages to return (default: 100)

**Response:**
Same format as `/api/messages` but filtered for messages between the specified nodes.

**Example:**
```bash
# Get direct messages between two nodes
curl -X GET http://localhost:8080/api/messages/direct/!075bcd15/!a1b2c3d4
```

### Delete Single Message

#### DELETE /api/messages/:id

Deletes a single message by ID. Requires appropriate permissions based on message type.

**Authentication:** Required

**Permissions:**
- `messages:write` - Required for deleting direct messages
- `channels:write` - Required for deleting channel messages
- Admin users can delete any message

**Path Parameters:**
- `id` (required, string): Message ID to delete

**Response:**
```json
{
  "message": "Message deleted successfully",
  "id": "123456789-1640995200"
}
```

**Error Responses:**
- `403`: Insufficient permissions
- `404`: Message not found
- `500`: Internal server error

**Example:**
```bash
curl -X DELETE http://localhost:8080/api/messages/msg_123456
```

**Notes:**
- Permission check is based on whether the message is in a channel (channel > 0) or a direct message
- Audit log entry is created for all deletions

### Purge Channel Messages

#### DELETE /api/messages/channels/:channelId

Deletes all messages from a specific channel.

**Authentication:** Required

**Permissions:**
- `channels:write` - Required for purging channel messages
- Admin users bypass permission check

**Path Parameters:**
- `channelId` (required, integer): Channel ID (0-7)

**Response:**
```json
{
  "message": "Channel messages purged successfully",
  "channelId": 0,
  "deletedCount": 150
}
```

**Error Responses:**
- `400`: Invalid channel ID
- `403`: Insufficient permissions (requires channels:write)
- `500`: Internal server error

**Example:**
```bash
curl -X DELETE http://localhost:8080/api/messages/channels/0
```

**Notes:**
- This is a destructive operation that cannot be undone
- Audit log entry is created with deletion count

### Purge Direct Messages

#### DELETE /api/messages/direct-messages/:nodeNum

Deletes all direct messages with a specific node.

**Authentication:** Required

**Permissions:**
- `messages:write` - Required for purging direct messages
- Admin users bypass permission check

**Path Parameters:**
- `nodeNum` (required, integer): Node number to purge messages with

**Response:**
```json
{
  "message": "Direct messages purged successfully",
  "nodeNum": 123456789,
  "deletedCount": 45
}
```

**Error Responses:**
- `400`: Invalid node number
- `403`: Insufficient permissions (requires messages:write)
- `500`: Internal server error

**Example:**
```bash
curl -X DELETE http://localhost:8080/api/messages/direct-messages/123456789
```

**Notes:**
- Deletes all messages where the specified node is either sender or recipient
- Excludes broadcast messages (toNodeId != '!ffffffff')
- This is a destructive operation that cannot be undone
- Audit log entry is created with deletion count

---

## Elevation / Terrain Profile

Powers the Map Analysis **Link Profile** tool (terrain line-of-sight / Fresnel-zone link planning). Elevation data is fetched server-side from the configured DEM source (default: public AWS Terrarium tiles) — see the [Elevation / Terrain settings](../features/settings.md#elevation-terrain-link-profile).

### Get Elevation Profile

#### POST /api/elevation/profile

Samples terrain elevation along the great-circle path between two coordinates. Public (no authentication), but rate-limited to **20 requests/minute per IP** in production (private/internal IPs exempt). Returns `403 ELEVATION_DISABLED` when the admin has disabled elevation.

**Request body:**
```json
{
  "pointA": { "lat": 37.75, "lng": -122.45 },
  "pointB": { "lat": 37.87, "lng": -122.25 },
  "samples": 256
}
```

- `samples` is optional; clamped to 64–512 (default 256).
- Path length is capped at 500 km (`400 PATH_TOO_LONG`).
- Identical points are rejected (`400 IDENTICAL_POINTS`); out-of-range coordinates return `400 INVALID_COORDINATES`.

**Response:**
```json
{
  "success": true,
  "data": {
    "distanceMeters": 21334.2,
    "provider": "terrarium",
    "samples": [
      { "distance": 0, "lat": 37.75, "lng": -122.45, "elevation": 52.3 },
      { "distance": 83.7, "lat": 37.7505, "lng": -122.4492, "elevation": 54.1 }
    ]
  }
}
```

- `elevation` is metres above sea level, or `null` where the DEM has no usable data (voids, open water artifacts, implausible values outside −500…9000 m).

**Example:**
```bash
curl -X POST http://localhost:8080/api/elevation/profile \
  -H "Content-Type: application/json" \
  -d '{"pointA":{"lat":37.75,"lng":-122.45},"pointB":{"lat":37.87,"lng":-122.25}}'
```

### Test Elevation Source

#### POST /api/elevation/test

Probes a candidate DEM source URL and reports what it found. Requires `settings:write` permission (admin). The URL's shape is auto-detected: a `{z}/{x}/{y}` template is treated as a Terrarium-encoded tile source, anything else as an Open-Topo-Data-compatible JSON point API.

**Request body:**
```json
{
  "url": "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
  "lat": 27.9881,
  "lng": 86.925
}
```

- `lat`/`lng` are optional; the default probe coordinate is near Mount Everest's summit so a working source is distinguishable from one that returns 0 everywhere.

**Response:**
```json
{
  "success": true,
  "data": {
    "success": true,
    "detectedType": "terrarium",
    "sampleElevation": 8732,
    "latencyMs": 294
  }
}
```

A failing probe still returns HTTP 200 — the probe outcome (`data.success: false` plus `data.error`) is the payload, not a request error.

### Get 3D Terrain Capabilities

#### GET /api/elevation/capabilities

Reports whether the [Map Analysis 3D terrain view](../features/map-analysis.md#3d-terrain-view) can be offered, without exposing the configured `elevationSourceUrl` (a secret setting). Public (no authentication), no outbound network calls — derived from settings already loaded server-side.

**Response:**
```json
{
  "success": true,
  "data": {
    "enabled": true,
    "terrainTiles": true,
    "provider": "terrarium"
  }
}
```

- `enabled` — mirrors the admin's **Enable terrain elevation** setting.
- `provider` — `"terrarium"` or `"json"`, auto-detected from the configured (or default) elevation source URL, same detection used by `POST /test`.
- `terrainTiles` — `true` only when `enabled` **and** `provider === "terrarium"`. A JSON point-API source can power the 2D Link Profile but has no tiles to build a 3D surface from, so `terrainTiles` is `false` in that case even though `enabled` is `true`.

### Get Terrain Tile

#### GET /api/elevation/tiles/{z}/{x}/{y}

Proxies a single Terrarium-encoded DEM tile from the configured (or default) elevation source, for MapLibre GL's `raster-dem` terrain source in the 3D view. Public (no authentication), rate-limited to **600 requests/minute per IP** in production (private/internal IPs exempt) — a single 3D view load legitimately fetches dozens of tiles.

Returns raw `image/png` bytes on success (**not** the `{success, data}` envelope) with:
```
Content-Type: image/png
Cache-Control: public, max-age=604800, immutable
```

**Example:**
```bash
curl http://localhost:8080/api/elevation/tiles/10/163/395 --output tile.png
```

**Errors** (JSON envelope, `Cache-Control: no-store`):
- `403 ELEVATION_DISABLED` — the admin has disabled elevation.
- `409 TERRAIN_TILES_UNAVAILABLE` — the configured elevation source is a JSON point API, which has no tiles to serve. There is no fallback to the public Terrarium source in this case.
- `400 INVALID_TILE_COORDS` — `z`, `x`, or `y` isn't a valid integer, or `x`/`y` falls outside `[0, 2^z − 1]` for the given zoom (zoom is capped at 15, the source's native maximum).
- `502 TILE_FETCH_FAILED` — the upstream tile fetch failed (network error, non-OK response, or the SSRF guard blocked the request).

The resolved source URL (and any embedded API key) is never included in a response or error message.

---

## Statistics

### Get System Statistics

#### GET /api/stats

Returns statistical information about the system and data.

**Response:**
```json
{
  "messageCount": 1250,
  "nodeCount": 15,
  "messagesByDay": [
    {
      "date": "2024-01-01",
      "count": 45
    },
    {
      "date": "2024-01-02",
      "count": 67
    }
  ]
}
```

**Example:**
```bash
curl -X GET http://localhost:8080/api/stats
```

---

## Monitoring (Prometheus Metrics)

### Get Prometheus Metrics

#### GET /api/v1/metrics

Returns current mesh health in Prometheus text exposition format, for
scraping by Prometheus-compatible monitoring systems. Deployment-global:
one scrape covers every source, with the source id as a label.

Requires an API token (like all v1 endpoints). Only sources the token has
`nodes` read permission on are included — admin tokens see every enabled
source. The message-volume gauge additionally requires `messages` read
permission on that source.

**Query Parameters:**
- `window` (optional, default `86400`, range `60`–`604800`) — only export
  per-node series for nodes heard within this many seconds. Bounds series
  cardinality on busy MQTT firehose sources. Ignored nodes are never
  exported.

**Metrics:**

| Metric | Labels | Meaning |
|---|---|---|
| `meshmonitor_info` | `version` | Build info (always 1) |
| `meshmonitor_source_info` | `source`, `name`, `type` | Source metadata (always 1) |
| `meshmonitor_source_connected` | `source` | Link to the source up (1) / down (0) |
| `meshmonitor_nodes_total` | `source` | Total nodes known |
| `meshmonitor_nodes_active` | `source` | Nodes heard in the last 2 hours (matches the dashboard activity badge) |
| `meshmonitor_messages_last_hour` | `source` | Messages received in the last hour |
| `meshmonitor_packets_by_port_last_hour` | `source`, `portnum`, `portnum_name` | Packets logged in the last hour by protocol (empty unless the packet monitor is enabled; needs `packetmonitor` read) |
| `meshmonitor_node_channel_utilization_percent` | `source`, `node_id`, `short_name` | Channel utilization observed by this node (airtime saturation) |
| `meshmonitor_node_air_util_tx_percent` | `source`, `node_id`, `short_name` | This node's own transmit duty cycle |
| `meshmonitor_node_battery_level` | `source`, `node_id`, `short_name` | Battery level 0–100 (>100 = externally powered) |
| `meshmonitor_node_voltage_volts` | `source`, `node_id`, `short_name` | Battery voltage |
| `meshmonitor_node_snr_db` | `source`, `node_id`, `short_name` | SNR of the last packet from this node |
| `meshmonitor_node_rssi_dbm` | `source`, `node_id`, `short_name` | RSSI of the last packet from this node |
| `meshmonitor_node_last_heard_timestamp_seconds` | `source`, `node_id`, `short_name` | Unix time the node was last heard |
| `meshmonitor_node_hops_away` | `source`, `node_id`, `short_name` | Hop distance from the local node |
| `meshmonitor_node_last_position_timestamp_seconds` | `source`, `node_id`, `short_name` | Unix time the node's most recent position was observed (absent if it has never sent one) |
| `meshmonitor_packets_by_payload_type_last_hour` | `source`, `payload_type`, `payload_type_name` | MeshCore packets logged in the last hour, by payload type. Empty unless the source's MeshCore packet monitor is on. Needs `packetmonitor:read` on the source. Capped at 16 series per source. Absent from a scrape with no MeshCore source. |

**MeshCore sources.** A MeshCore source fills a subset of these gauges:

- `meshmonitor_source_connected`, `meshmonitor_nodes_total` and `meshmonitor_nodes_active` work as for Meshtastic.
- `meshmonitor_messages_last_hour` counts MeshCore messages and needs `messages:read` on the source.
- `meshmonitor_packets_by_payload_type_last_hour` (above) needs `packetmonitor:read`.
- Per-node series (`snr_db`, `rssi_dbm`, `last_heard_timestamp_seconds`, `hops_away`, `voltage_volts`) need `nodes:read` on the source. Their `node_id` label is `mc:<publicKey>`. `hops_away` is the path length, and `voltage_volts` comes from the battery reading. A MeshCore source exports at most 1000 nodes. No series carries a position.
- Channel utilization, air-time, battery level and last-position series are Meshtastic-only.

Per-node values are the latest reported telemetry — check
`meshmonitor_node_last_heard_timestamp_seconds` in queries where staleness
matters.

**Prometheus scrape config:**
```yaml
scrape_configs:
  - job_name: meshmonitor
    metrics_path: /api/v1/metrics
    static_configs:
      - targets: ['meshmonitor:3001']
    authorization:
      credentials: mm_v1_YOUR_TOKEN
```

**Example alert queries:**
```promql
# Mesh airtime saturation: any node seeing >20% channel utilization
# (exclude nodes not heard for 30+ minutes so stale telemetry can't alert).
# 20, not 25: the firmware's polite threshold is 25%, where nodes start
# suppressing position/telemetry broadcasts — alert before that, not at it.
max by (source) (
  meshmonitor_node_channel_utilization_percent
  and on (source, node_id)
    (time() - meshmonitor_node_last_heard_timestamp_seconds < 1800)
) > 20

# Infrastructure node silent for 15 minutes
time() - meshmonitor_node_last_heard_timestamp_seconds > 900

# Battery-powered node projected to hit 0% within 4 hours
# (2h discharge trend; excludes externally-powered and stale nodes)
(predict_linear(meshmonitor_node_battery_level[2h], 14400) <= bool 0)
  and (meshmonitor_node_battery_level <= 100)
  and on (source, node_id)
    (time() - meshmonitor_node_last_heard_timestamp_seconds < 1800)

# GPS tracker heard but without a position for 30 minutes (lost or no fix).
# Firmware sends no position while it has no fix but keeps sending telemetry,
# so a node with no position series at all (never had a fix) matches too.
# Hold it with `for:` long enough to ride out a cold start, and restrict it
# to your GPS nodes -- a node with no GPS never sends a position either.
(time() - meshmonitor_node_last_heard_timestamp_seconds < 4500)
  unless on (source, node_id)
    (time() - meshmonitor_node_last_position_timestamp_seconds < 1800)

# Gateway link down
meshmonitor_source_connected == 0
```

**Example:**
```bash
curl -H "Authorization: Bearer mm_v1_YOUR_TOKEN" \
  http://localhost:8080/api/v1/metrics
```

A ready-made Grafana dashboard for these metrics ships in
[`examples/grafana/`](https://github.com/Yeraze/meshmonitor/tree/main/examples/grafana).

---

## Data Management

### Export Data

#### POST /api/export

Exports all system data for backup purposes.

**Response:**
```json
{
  "nodes": [
    {
      "nodeNum": 123456789,
      "nodeId": "!075bcd15",
      // ... full node data
    }
  ],
  "messages": [
    {
      "id": "123456789-1640995200",
      "fromNodeNum": 123456789,
      // ... full message data
    }
  ]
}
```

**Example:**
```bash
curl -X POST http://localhost:8080/api/export > backup.json
```

### Import Data

#### POST /api/import

Imports data from a backup file. **Warning:** This replaces all existing data.

**Request Body:**
```json
{
  "nodes": [
    // Array of node objects
  ],
  "messages": [
    // Array of message objects
  ]
}
```

**Response:**
```json
{
  "success": true
}
```

**Example:**
```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d @backup.json \
  http://localhost:8080/api/import
```

---

## Traceroute Management

### Get Recent Traceroutes

#### GET /api/traceroutes/recent

Retrieves recent traceroute data with route paths and SNR information for network topology visualization.

**Query Parameters:**
- `hours` (optional, integer): Number of hours to look back (default: 24)
- `limit` (optional, integer): Maximum number of traceroutes to return (default: 100)

**Response:**
```json
[
  {
    "id": 1,
    "fromNodeNum": 123456789,
    "toNodeNum": 987654321,
    "fromNodeId": "!075bcd15",
    "toNodeId": "!3ade68b1",
    "route": "[123456789,555555555,987654321]",
    "routeBack": "[987654321,555555555,123456789]",
    "snrTowards": "[12.5,8.3,10.1]",
    "snrBack": "[10.5,9.2,11.3]",
    "routePositions": "{\"123456789\":{\"lat\":33.1234,\"lng\":-117.5678,\"alt\":150},\"555555555\":{\"lat\":33.1500,\"lng\":-117.6000},\"987654321\":{\"lat\":33.2345,\"lng\":-117.6789}}",
    "timestamp": 1640995200000,
    "createdAt": 1640995201000
  }
]
```

**Response Fields:**

| Field | Type | Description |
|-------|------|-------------|
| `routePositions` | string (nullable) | JSON object mapping node numbers to `{lat, lng, alt?}` positions at traceroute completion time. Used to render historical traceroutes at correct positions even when nodes move. Null for traceroutes recorded before v3.5.0. |

**Example:**
```bash
# Get traceroutes from last 12 hours
curl -X GET "http://localhost:8080/api/traceroutes/recent?hours=12&limit=50"
```

### Send Traceroute

#### POST /api/traceroutes/send

Manually trigger a traceroute request to a specific node to discover the network path.

**Request Body:**
```json
{
  "destination": "!3ade68b1"
}
```

**Response:**
```json
{
  "success": true,
  "message": "Traceroute sent to !3ade68b1"
}
```

**Error Responses:**
- `400`: Missing or invalid destination node ID
- `409`: Transmit disabled on this source (`TX_DISABLED`) — the source's LoRa radio is in
  receive-only mode; see [Receive-Only Mode](../features/receive-only-mode.md)
- `500`: Failed to send traceroute

**Example:**
```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"destination":"!3ade68b1"}' \
  http://localhost:8080/api/traceroutes/send
```

**Notes:**
- Auto Traceroute is off by default. When you turn it on, it sends one traceroute per interval (3-60 minutes, set per source)
- Manual traceroutes can be useful for immediate path discovery
- Results are stored in the database for historical analysis

---

## Data Cleanup

### Cleanup Old Messages

#### POST /api/cleanup/messages

Removes messages older than the specified number of days.

**Request Body:**
```json
{
  "days": 30
}
```

**Response:**
```json
{
  "deletedCount": 150
}
```

**Example:**
```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"days": 30}' \
  http://localhost:8080/api/cleanup/messages
```

### Cleanup Inactive Nodes

#### POST /api/cleanup/nodes

Removes nodes that haven't been heard from in the specified number of days.

**Request Body:**
```json
{
  "days": 90
}
```

**Response:**
```json
{
  "deletedCount": 3
}
```

**Example:**
```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"days": 90}' \
  http://localhost:8080/api/cleanup/nodes
```

---

## Notification Management

### Web Push Notifications

#### GET /api/push/vapid-key

Get the public VAPID key for Web Push subscriptions.

**Authentication:** Optional

**Response:**
```json
{
  "publicKey": "BKxJ3F..."
}
```

#### GET /api/push/status

Get Web Push notification service status.

**Authentication:** Optional

**Response:**
```json
{
  "available": true,
  "hasKeys": true
}
```

#### POST /api/push/subscribe

Subscribe to Web Push notifications.

**Authentication:** Optional

**Request Body:**
```json
{
  "subscription": {
    "endpoint": "https://fcm.googleapis.com/...",
    "keys": {
      "p256dh": "BL7ELU...",
      "auth": "8eeIz4..."
    }
  }
}
```

**Response:**
```json
{
  "success": true
}
```

#### POST /api/push/unsubscribe

Unsubscribe from Web Push notifications.

**Authentication:** Optional

**Request Body:**
```json
{
  "endpoint": "https://fcm.googleapis.com/..."
}
```

**Response:**
```json
{
  "success": true
}
```

#### POST /api/push/test

Send a test Web Push notification (admin only).

**Authentication:** Admin required

**Response:**
```json
{
  "success": true,
  "sent": 2,
  "failed": 0
}
```

#### GET /api/push/preferences

Get the current user's notification preferences for one source.

**Authentication:** Required

**Query:** `sourceId` — the source to read. Preferences are saved per source. A source with nothing saved answers with the built-in defaults and `usingDefaults: true`; it never answers with another source's settings. Without `sourceId` the reply is the user's unsourced row, or the defaults.

**Response:**
```json
{
  "enableWebPush": true,
  "enableApprise": false,
  "enabledChannels": [0, 1, 2],
  "enableDirectMessages": true,
  "whitelist": ["Help", "Emergency"],
  "blacklist": ["Test", "Copy"],
  "usingDefaults": false,
  "sourceFallback": false
}
```

`sourceFallback` is `true` when the mute lists were carried from the user's legacy unsourced row (Meshtastic sources only).

#### POST /api/push/preferences

Update notification preferences for one source (`sourceId` in the body). A partial update: only the fields sent change. The first save for a source creates its row from the built-in defaults plus the fields sent.

**Authentication:** Required

**Request Body:**
```json
{
  "enableWebPush": true,
  "enableApprise": true,
  "enabledChannels": [0, 1, 2],
  "enableDirectMessages": true,
  "whitelist": ["Help", "Emergency"],
  "blacklist": ["Test", "Copy"]
}
```

**Response:**
```json
{
  "success": true
}
```

**Notes:**
- Filtering preferences apply to both Web Push and Apprise
- **Priority order**: Whitelist (highest) → Blacklist → Channel/DM settings
- Empty arrays disable that filter type

### Apprise Notifications

#### GET /api/apprise/status

Get Apprise notification service status.

**Authentication:** Admin required

**Response:**
```json
{
  "available": true,
  "enabled": true,
  "url": "http://apprise-api:8000"
}
```

#### POST /api/apprise/test

Test Apprise notification service connection.

**Authentication:** Admin required

**Response:**
```json
{
  "success": true,
  "message": "Apprise API is reachable",
  "details": {
    "version": "1.0.0"
  }
}
```

**Error Response:**
```json
{
  "success": false,
  "message": "Connection failed: ECONNREFUSED"
}
```

#### GET /api/apprise/urls

Get configured Apprise notification URLs (admin only).

**Authentication:** Admin required

**Response:**
```json
{
  "urls": [
    "discord://webhook_id/webhook_token",
    "slack://token_a/token_b/token_c",
    "mailto://user:password@gmail.com"
  ]
}
```

**Notes:**
- Returns empty array if no URLs configured
- URLs may contain sensitive tokens - admin access required

#### POST /api/apprise/configure

Configure Apprise notification URLs.

**Authentication:** Admin required

**Request Body:**
```json
{
  "urls": [
    "discord://webhook_id/webhook_token",
    "slack://token_a/token_b/token_c",
    "mailto://user:password@gmail.com"
  ]
}
```

**Response:**
```json
{
  "success": true,
  "message": "Configured 3 notification URLs"
}
```

**Error Responses:**
- `400`: Missing or invalid URLs
- `500`: Failed to configure Apprise

**Example:**
```bash
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"urls":["discord://webhook_id/token"]}' \
  http://localhost:8080/api/apprise/configure
```

**Supported URL Formats:**
- Discord: `discord://webhook_id/webhook_token`
- Slack: `slack://token_a/token_b/token_c`
- Telegram: `tgram://bot_token/chat_id`
- Email (SMTP): `mailto://user:password@gmail.com`
- Custom Webhook: `json://webhook.example.com/path`
- See [Apprise Documentation](https://github.com/caronc/apprise) for full list

#### PUT /api/apprise/enabled

Enable or disable Apprise notifications system-wide.

**Authentication:** Admin required

**Request Body:**
```json
{
  "enabled": true
}
```

**Response:**
```json
{
  "success": true
}
```

**Notes:**
- System-wide toggle independent of per-user preferences
- Users must still enable Apprise in their own preferences

---

## Solar Monitoring

Per-node hourly sunlight from Open-Meteo (#6523). See [Solar Monitoring](../features/solar-monitoring.md).

#### GET /api/solar/irradiance

Hourly sunlight (W/m²) and cloud cover (%) at one node's grid cell. Needs the same read access as the node's telemetry, and a viewer who cannot see the node's position gets no points.

**Query parameters:** `sourceId` (required), `nodeId` (`!hex` for Meshtastic, 64-hex public key for MeshCore), `start` and `end` (Unix seconds, at most 31 days apart).

```json
{
  "success": true,
  "data": {
    "enabled": true,
    "points": [
      { "timestamp": 1704067200, "shortwaveRadiation": 420, "cloudCover": 15 }
    ]
  }
}
```

`enabled` is `false` when Solar Monitoring is off. The v1 equivalent is `GET /api/v1/sources/{sourceId}/solar?nodeId=&start=&end=`.

#### GET /api/solar/usage

Admin only. Active nodes (heard in the last 7 days) and distinct cells per grid size, for the Settings call estimate.

```json
{
  "success": true,
  "data": {
    "activeNodes": 1200,
    "freeDailyBudget": 9000,
    "cellsByGrid": { "0.05": 1100, "0.1": 900, "0.25": 400, "0.5": 120, "1": 30 }
  }
}
```

#### POST /api/solar/refresh

Admin only. Starts one refresh pass and returns `{ "success": true, "data": { "started": true } }` at once. Cells refreshed within the interval are skipped, and the free-tier daily budget still applies.

## Analysis & Reports

Cross-source analytical endpoints used by the **Analysis & Reports** workspace at `/reports`. All handlers resolve the requesting user's permitted source IDs (admin = all enabled; otherwise filtered via `nodes:read`) and intersect with the optional `sources` query parameter. Data is publicly routable but always filtered by permission.

### Solar Nodes Analysis

#### GET /api/analysis/solar-nodes

Detects likely solar-powered nodes by analyzing battery and voltage telemetry over a lookback window. Returns the per-node solar score, recent daily charge/discharge patterns, a chart-ready time series and, per node, the hourly Open-Meteo sunlight (W/m²) at that node's grid cell (`solar_production`). A node whose position the caller cannot see, or any node while Solar Monitoring is off, has no `solar_production`.

**Query Parameters:**
- `lookback_days` (optional, default `7`, range `1`–`90`) — days of history to analyze
- `sources` (optional) — comma-separated source IDs to restrict the analysis (intersected with permitted sources)

**Response:**
```json
{
  "lookback_days": 7,
  "total_nodes_analyzed": 119,
  "solar_nodes_count": 8,
  "avg_charging_hours_per_day": 10.2,
  "avg_discharge_hours_per_day": 13.8,
  "solar_nodes": [
    {
      "node_num": 3575252989,
      "node_name": "KC4FSU Base",
      "solar_score": 100,
      "days_analyzed": 7,
      "days_with_pattern": 7,
      "metric_type": "batteryLevel",
      "metrics_detected": ["battery"],
      "avg_charge_rate_per_hour": 4.5,
      "avg_discharge_rate_per_hour": 1.2,
      "insufficient_solar": false,
      "chart_data": [
        { "timestamp": 1777316400000, "value": 87 }
      ],
      "recent_patterns": [
        {
          "date": "2026-05-03",
          "sunrise": { "time": "07:12", "value": 72 },
          "peak":    { "time": "14:48", "value": 99 },
          "sunset":  { "time": "19:30", "value": 95 },
          "rise": 27,
          "fall": 4,
          "charge_rate_per_hour": 3.5,
          "discharge_rate_per_hour": 0.9
        }
      ],
      "solar_production": [
        { "timestamp": 1777316400000, "wattsPerM2": 427 }
      ]
    }
  ]
}
```

**Example:**
```bash
curl -X GET "http://localhost:8080/api/analysis/solar-nodes?lookback_days=14"
```

### Solar Forecast Analysis

#### GET /api/analysis/solar-forecast

For each detected solar node, compares the daily sunlight forecast (Wh/m², from Open-Meteo at the node's grid cell) with that cell's average over its stored past days, and simulates the node's battery state across the forecast days. Surfaces nodes whose simulated minimum drops below the at-risk threshold (50% for batteries, 3.5 V for voltage metrics).

**Query Parameters:**
- `lookback_days` (optional, default `7`, range `1`–`90`) — days of telemetry used to detect solar nodes and their charge/discharge rates
- `sources` (optional) — comma-separated source IDs (intersected with permitted sources)

**Response:**
```json
{
  "lookback_days": 7,
  "low_output_warning": true,
  "nodes_without_forecast": 1,
  "nodes_at_risk_count": 1,
  "nodes_at_risk": [
    {
      "node_num": 1128074052,
      "node_name": "Roof Node",
      "metric_type": "batteryLevel",
      "current_battery": 78,
      "min_simulated_battery": 41.5,
      "historical_days_analyzed": 9,
      "avg_historical_daily_wh_m2": 4280.5,
      "forecast_days": [
        { "date": "2026-05-04", "forecast_wh_m2": 3950.0, "avg_historical_wh_m2": 4280.5, "pct_of_average": 92.3, "is_low": false },
        { "date": "2026-05-05", "forecast_wh_m2": 2475.0, "avg_historical_wh_m2": 4280.5, "pct_of_average": 57.8, "is_low": true }
      ],
      "simulation": [
        { "timestamp": "2026-05-04T12:00:00Z", "simulated_battery": 62.4, "phase": "sunrise", "forecast_factor": 0.92 },
        { "timestamp": "2026-05-04T19:00:00Z", "simulated_battery": 95.2, "phase": "peak",    "forecast_factor": 0.92 },
        { "timestamp": "2026-05-04T23:00:00Z", "simulated_battery": 90.4, "phase": "sunset",  "forecast_factor": 0.92 }
      ]
    }
  ],
  "solar_simulations": [/* same shape as nodes_at_risk, but for every solar candidate */]
}
```

**Notes:**
- Daily insolation is the sum of a UTC day's hourly W/m² values (Wh/m²); only days with at least 22 stored hours count.
- A node needs at least 3 full past days of sunlight data; nodes with less, or with no visible position, are counted in `nodes_without_forecast` and left out of `solar_simulations`.
- `forecast_factor` is `forecast_wh_m2 / avg_historical_daily_wh_m2`, clamped to `[0, 1.5]`. Each day's effective charge rate for a node is `node.avg_charge_rate_per_hour * forecast_factor`.
- `low_output_warning` is `true` when any node has a forecast day below 75% of its own average.
- The horizon is today plus Open-Meteo's stored forecast days (typically today and tomorrow).

**Example:**
```bash
curl -X GET "http://localhost:8080/api/analysis/solar-forecast?lookback_days=7"
```

---

## WebSocket API (Future)

*Note: WebSocket endpoints are planned for future implementation to provide real-time updates.*

### Planned WebSocket Events

#### Connection Events
- `connect` - Client connects to WebSocket
- `disconnect` - Client disconnects from WebSocket

#### Data Events
- `node_update` - Node information updated
- `new_message` - New message received
- `connection_status` - Meshtastic connection status change

---

## Rate Limiting

Currently, no rate limiting is implemented. In production deployments, consider implementing:

- **Per-IP rate limiting**: 100 requests per minute
- **Export rate limiting**: 1 export per 5 minutes
- **Import rate limiting**: 1 import per 10 minutes

---

## API Client Examples

### JavaScript/TypeScript

```typescript
class MeshMonitorAPI {
  private baseURL: string;

  constructor(baseURL: string = 'http://localhost:8080/api') {
    this.baseURL = baseURL;
  }

  async getNodes(): Promise<Node[]> {
    const response = await fetch(`${this.baseURL}/nodes`);
    if (!response.ok) throw new Error('Failed to fetch nodes');
    return response.json();
  }

  async getMessages(limit = 100, offset = 0): Promise<Message[]> {
    const response = await fetch(
      `${this.baseURL}/messages?limit=${limit}&offset=${offset}`
    );
    if (!response.ok) throw new Error('Failed to fetch messages');
    return response.json();
  }

  async getStats(): Promise<Stats> {
    const response = await fetch(`${this.baseURL}/stats`);
    if (!response.ok) throw new Error('Failed to fetch stats');
    return response.json();
  }

  async exportData(): Promise<ExportData> {
    const response = await fetch(`${this.baseURL}/export`, {
      method: 'POST'
    });
    if (!response.ok) throw new Error('Failed to export data');
    return response.json();
  }
}
```

### Python

```python
import requests
from typing import List, Dict, Any

class MeshMonitorAPI:
    def __init__(self, base_url: str = "http://localhost:8080/api"):
        self.base_url = base_url

    def get_nodes(self) -> List[Dict[str, Any]]:
        response = requests.get(f"{self.base_url}/nodes")
        response.raise_for_status()
        return response.json()

    def get_messages(self, limit: int = 100, offset: int = 0) -> List[Dict[str, Any]]:
        params = {"limit": limit, "offset": offset}
        response = requests.get(f"{self.base_url}/messages", params=params)
        response.raise_for_status()
        return response.json()

    def get_stats(self) -> Dict[str, Any]:
        response = requests.get(f"{self.base_url}/stats")
        response.raise_for_status()
        return response.json()

    def export_data(self) -> Dict[str, Any]:
        response = requests.post(f"{self.base_url}/export")
        response.raise_for_status()
        return response.json()

    def cleanup_messages(self, days: int) -> Dict[str, int]:
        data = {"days": days}
        response = requests.post(f"{self.base_url}/cleanup/messages", json=data)
        response.raise_for_status()
        return response.json()
```

### cURL Examples

```bash
#!/bin/bash

API_BASE="http://localhost:8080/api"

# Get system health
curl -X GET "$API_BASE/health" | jq '.'

# Get all nodes
curl -X GET "$API_BASE/nodes" | jq '.[] | {nodeId, longName, lastHeard}'

# Get recent messages
curl -X GET "$API_BASE/messages?limit=10" | jq '.[] | {from: .fromNodeId, text, timestamp}'

# Get channel 0 messages
curl -X GET "$API_BASE/messages/channel/0?limit=5" | jq '.'

# Get system statistics
curl -X GET "$API_BASE/stats" | jq '.'

# Export data to file
curl -X POST "$API_BASE/export" > "meshmonitor_backup_$(date +%Y%m%d_%H%M%S).json"

# Cleanup old messages (older than 30 days)
curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"days": 30}' \
  "$API_BASE/cleanup/messages" | jq '.'
```

---

## OpenAPI Specification

For automated API client generation, an OpenAPI 3.0 specification will be provided in future versions. This will include:

- Complete endpoint definitions
- Request/response schemas
- Parameter validation rules
- Authentication requirements
- Example requests and responses

---

## API Versioning

The current API is version 1.0. Future versions will be backward compatible where possible, with breaking changes introduced in new major versions using URL versioning (e.g., `/api/v2/`).

This API documentation provides comprehensive coverage of all available endpoints and their usage patterns for the MeshMonitor system.