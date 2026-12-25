# MeshCore Remote Administration — Architecture Notes

Internal reference for anyone touching the MeshCore CLI/admin code. Covers
the wire protocol, the credential store, the danger guard, the local-vs-
remote dispatch, and the shared frontend primitive.

> **Read this first if you're about to:** add a new admin route, change the
> credential storage, expose a new MeshCore CLI surface, or rename anything
> in `meshcoreManager.ts` / `meshcoreNativeBackend.ts` / `CliConsoleBody.tsx`.

## TL;DR

- **MeshCore admin is CLI text sent as an encrypted DM with `txt_type = 1`.**
  No dedicated PortNum, no Meshtastic-style AdminMessage protobuf.
- **Server-side ACL on the remote node** authorizes the sender by their
  X25519 public key. `setperm <pubkey> <level>` mutates that ACL.
- **Saved passwords are AES-256-GCM-encrypted** with an HKDF-derived key
  from `SESSION_SECRET`. Each envelope carries a `kid` fingerprint so a
  rotated `SESSION_SECRET` is detected and surfaced cleanly (not as a
  silent auth-tag failure).
- **The plaintext password never crosses the wire to the frontend** after
  it's first saved. The auto-login route reads the envelope, decrypts
  server-side, and uses the plaintext in-process only.
- **Destructive commands require `confirm: true`** in both the client
  modal and the server route. Same regex in both places.
- **Local and remote consoles share `CliConsoleBody`.** The difference
  is what wraps it: remote layers login + capability + auto-login + stats
  on top; local does not.
- **Logins are remembered per source in the database (#5785).** The console
  can "Resume session" and the schedulers skip the login exchange while the
  connected companion's key matches the one that logged in. No timer
  expires them; a stale one costs one unanswered command, then one fresh
  login and one retry.

## The MeshCore protocol surface

### Why there's no separate "admin" packet type

MeshCore's design choice: a CLI command going to a remote repeater is
just an encrypted DM with one byte flipped. The packet type is the same
`PAYLOAD_TYPE_TXT_MSG = 0x02` as a normal chat message. The distinguishing
field is **`txt_type`**:

```
txt_type byte (first byte of the encrypted body):
  0  TxtTypes.Plain        — chat DM
  1  TxtTypes.CliData      — CLI command (or reply)
  2  TxtTypes.SignedPlain  — chat DM with 4-byte sig prefix (rare)
```

This means the entire wire-level "admin protocol" is reusing the DM
plumbing. Encryption is the per-contact X25519 ECDH shared secret. The
remote node's firmware dispatches the text into `CommonCLI::handleCommand`
when `txt_type == 1` instead of the chat handler.

**Consequence for MeshMonitor:** routing CLI traffic out of the chat log
matters. `meshcoreNativeBackend.ts` filters incoming `ContactMsgRecv`
events by `msg.txtType` — `CliData` emits a `cli_reply` bridge event
instead of `contact_message`. Without that filter, CLI output would land
in the user's chat thread.

### Single-packet, no chunking, no request IDs

Replies are **always one packet** (≈130-180 bytes after framing). There
is no fragmentation. Long output (`get acl` listing 50 entries) is
truncated at the firmware level — there is no application-level way to
ask "send me the rest."

There is also **no request ID** in the protocol. Correlation is by sender
pubkey + the implicit ordering: we serialize one outstanding command per
remote node (per-prefix lock in `meshcoreManager.ts`) so the next reply
must belong to the in-flight command. Two callers can't have overlapping
requests against the same target.

This also means **never expose a "send N commands in parallel" API**.
That breaks the correlation invariant and will silently misroute replies.

### Authentication model

There is no separate admin keypair. The authenticating identity is the
sender's normal node X25519 public key. Authorization is a server-side
ACL on the remote node keyed on that pubkey.

`CMD_SEND_LOGIN` (companion-protocol opcode 26) populates that ACL. After
a successful login, the remote stores `{pubkey → permission_level}` and
subsequent CLI commands from that pubkey are dispatched at the granted
level. The slot is evicted only when the table is full, and then only the
least-recently-active NON-admin (`ClientACL::putClient`). Admin entries are
written to flash 5 s after the login and reloaded at boot, so they survive a
repeater reboot; guest entries are not written and do not (see "Remembered
admin sessions" below for the citations).

The login replay-protection check is a timestamp in the request, so
clocks must be roughly aligned. The companion firmware doesn't sync
clocks automatically — that's what `clock sync` is for.

### Login wait, retry, progress and cancel (#5400)

Every login path (admin console, room server, `ensureSavedLogin`, the
room-sync scheduler) goes through `MeshCoreManager.loginToNodeWithRetry`.
The numbers live in one file, `src/server/constants/meshcoreLogin.ts`:

- **Per-attempt wait = max(estTimeout × 2, 10 s)**, capped at 90 s against a
  garbage estimate. meshcore.js `login()` waited only estTimeout + 1 s, which
  multi-hop replies routinely missed, so every retry repeated the miss. The
  native backend now runs the exchange itself (`runLoginExchange`: send
  CMD_SEND_LOGIN, wait for Sent, then LoginSuccess 0x85 / LoginFail 0x86) and
  removes every listener and timer on every exit path.
- **Up to 3 attempts, retry only on `no_reply`**, 2 s pause between. A
  refusal (`rejected`), a contact missing from the radio (`not_on_device`) or
  TX disabled stops at once.
- **Cancel** is an `AbortSignal`. It stops further attempts and makes the
  backend stop listening, so a reply that lands afterwards is ignored; an
  `ok` that raced the cancel still reads `cancelled`. A packet already sent
  cannot be recalled.
- **Progress** for the UI: the login POST carries a client-chosen
  `requestId`; `GET /admin/login-progress/:requestId` returns attempt n of N
  and the time left in the current wait, and `POST /admin/login-cancel`
  aborts. Both are private to the user and source that started the login
  (`src/server/services/meshcoreLoginProgress.ts`, in memory). A cancelled
  login answers 409 `LOGIN_CANCELLED` and saves no password. The room login
  routes use the same two endpoints.
- The Virtual Node relay (`handleSendLogin`) keeps ONE attempt: the phone app
  runs its own retries, as it would against real firmware. It does get the
  longer wait, so a slow reply is still relayed as LoginSuccess.

### Neighbour table paging (#5413)

`REQ_TYPE_GET_NEIGHBOURS` (firmware `simple_repeater/MyMesh.cpp`) packs its
reply into a 130-byte buffer, prefix_len + 5 bytes an entry, and stops when
it is full. With our 8-byte prefix one reply holds **at most 10 entries
whatever `count` says**. The reply also carries the full table size, so a
larger table (up to MAX_NEIGHBOURS, 50) is read with `offset`. Code:
`src/server/services/meshcoreNeighboursPaging.ts`.

- **Manual** fetches (Contact Details "Neighbours", "Poll Neighbours") read up
  to 5 pages, newest first. **Automated** ones (the autopoll scheduler, one
  page strongest first; auto-pathfinding, one page) stay at one exchange.
- **Every page waits the shared 60 s `lastMeshTxAt` floor** and stamps it
  before it sends, so a full manual read takes about 5 minutes and never
  crowds out the other schedulers.
- **One login per fetch, or none.** The repeater keeps a logged-in client in
  its ACL until the table fills and evicts the least-recently-active
  non-admin (`helpers/ClientACL.cpp`); there is no idle timeout. Page 1
  resumes a remembered session when one is valid (#5785) and otherwise logs
  in; pages after the first pass `skipLogin`. No reply on a resumed page 1
  triggers the one-relogin, one-retry fallback.
- The repeater re-sorts per request, so pages are **merged by prefix**, and
  the walk stops once the offset passes the table size, a page is empty, the
  cap is hit, the user cancels, or a page gets no reply.
- **Storage:** a complete read replaces the stored set. Anything less (one
  scheduler page, cap, cancel, failure) merges: fresh rows win, other stored
  rows stay with their heard age moved forward, trimmed to the reported table
  size. A partial read never shrinks a fuller set.
- **Progress** mirrors the login: `POST /nodes/:pk/neighbours/fetch` with a
  client `requestId` answers at once and runs in the background;
  `GET .../fetch/:requestId` returns the page, the table size, the neighbours
  so far and the time to the next page; `POST .../fetch/:requestId/cancel`
  stops further pages. Private to the user and source
  (`meshcoreNeighboursFetchProgress.ts`), one running fetch per source.

### Remembered admin sessions (#5785)

MeshMonitor remembers that a source's companion logged in to a node, so the
console and the schedulers can skip the login exchange (a DM and its reply,
each flooded when the path is unknown).

**What the firmware does** (meshcore-dev/MeshCore, MIT, checked at `main`
a366955cb2, 2026-09-30):

- `src/Mesh.cpp`, `Mesh::onRecvPacket`, the `PAYLOAD_TYPE_TXT_MSG` case
  (~L133-190): a DM addressed to the repeater is matched against
  `searchPeersByHash(src_hash)`, which on a repeater scans ONLY the client
  ACL (`examples/simple_repeater/MyMesh.cpp` `MyMesh::searchPeersByHash`,
  ~L623). With no match there is no shared secret to try, the packet is not
  decrypted, and the only trace is a `MESH_DEBUG` line "recv matches no
  peers". **No reply, no error, no LoginFail.**
- `MyMesh::onPeerDataRecv` (~L702) runs a CLI command only when
  `client->isAdmin()`. A guest in the ACL sending CLI text is also dropped
  silently.
- `MyMesh::handleLoginReq` (~L90-128) adds the client and, for any level but
  guest, schedules `acl.save()` after `LAZY_CONTACTS_WRITE_DELAY` (5 s).
  `MyMesh::begin` (~L948) reloads `/s_contacts` at boot. So an ADMIN login
  survives a reboot (if it was more than 5 s before it); a guest login does
  not.
- `helpers/ClientACL.cpp` `ClientACL::putClient` (~L97): when the table is
  full the least-recently-active non-admin is evicted. There is no idle
  timeout anywhere.

So a stale session shows up as exactly one thing: **a CLI timeout** (or a
binary request with no reply). Nothing on the wire tells it apart from a lost
packet, which is why nothing below treats one timeout as proof.

**Storage.** `meshcore_admin_sessions` (migration 204), PER-SOURCE, unique on
`(sourceId, targetPublicKey)`: `selfPublicKey` (our companion's key at login
time), `loggedInAt` (ms), `isAdmin` (from the LoginSuccess frame on firmware
>= 1.16, else null). In the DATABASE so a MeshMonitor restart keeps it (the
reporter restarts on every upgrade). Repository:
`src/db/repositories/meshcoreAdminSessions.ts`; policy in
`MeshCoreManager` (`getAdminSession` / `recordAdminSession` /
`clearAdminSession` / `retryAfterStaleSession`).

**Admin only.** `recordAdminSession` stores nothing for a non-admin login: the
ACL byte's role is not admin (#6682), or, with no ACL byte, the frame says
`isAdmin: false`, or, when the frame says neither, the `/admin/login` password
was empty. A guest login also CLEARS any stored row,
because the repeater's ACL entry for us is now the guest one, and CLI from a
guest is dropped (`onPeerDataRecv` above).

**Rules.**

- **Honoured only while the connected companion's key equals
  `selfPublicKey`.** The remote ACL is keyed on that key, so a different
  radio on the source has no session (`reason: 'other_radio'`). While
  disconnected the key is unknown and nothing is honoured
  (`reason: 'not_connected'`).
- **Never cleared on disconnect, never expires on a timer.** The ACL lives on
  the remote and our identity does not change. The user can always log in
  again.
- **Recorded** on every successful login: `/admin/login`,
  `/admin/login-with-saved`, `ensureSavedLogin`.
- **Cleared** on a refused login (`rejected`, not `no_reply`), on forgetting
  the saved password (`DELETE /admin/credentials/:pk`), on Log out
  (`DELETE /admin/session/:pk`, which sends NOTHING; the firmware has no
  logout verb, and our key stays in its ACL until evicted or `setperm`'d
  away), and with the source.
- **The console never auto-resumes.** `GET /admin/session/:pk` (DB only, no
  airtime) drives a "Resume session" button that enables the console with
  zero radio traffic, next to "Log in again". A CLI timeout on a resumed
  session does NOT clear the record (it may be link loss); the transcript
  adds "No reply. If the node rebooted or dropped the session, log in again."
  (`CliConsoleBody`'s `timeoutHint` prop).
- **Scheduled jobs reuse it.** `ensureSavedLogin()` returns true without a
  login while a valid record exists (`ensureSavedLoginDetailed()` says
  `resumed`). When a request on a RESUMED session gets no reply,
  `syncNodeTime`, `getNeighbours` and `requestNeighbors` call
  `retryAfterStaleSession`: clear the record, ONE fresh saved-password
  login, ONE retry. No loops. A timeout after a FRESH login is not retried.
- **Backed up, not excluded.** A row is not a credential (the remote's ACL is
  the authority, and Log out never touched it), and a restore onto another
  radio leaves rows inert through the key check. The worst a stale restored
  row can cost is the one-retry fallback above.

### Password-free (ACL) admin login (#6939)

A blank-password login from a key already in a node's ACL gets its stored
permission back. `meshcore_nodes.aclLoginSelfKey` (migration 270, no secret)
holds our companion's key when that was confirmed as admin.

- **Set only by the user's own blank login** (`recordAdminSession` with
  `guest: true`, from `/admin/login`) when the reply says admin. With no role in
  the reply (firmware before 1.16) the target waits in `unconfirmedAclLogins`,
  and the first CLI reply confirms it, since only an admin gets one.
- **Used by `ensureSavedLoginDetailed`** (time sync, neighbours, telemetry
  subscriptions) after the remembered session and the saved password, and only
  while the connected companion has that key. Never on an unconfirmed node.
- **Forgotten** when the node answers with less than admin, on a refusal, and by
  `DELETE /admin/credentials/:pk`. Kept on `no_reply`, Log out and disconnect.
- **Airtime:** the same as a saved password: at most 3 login attempts, no new
  timer. A node that dropped our key may stay silent, so it costs those attempts
  each cycle until the user forgets the login or turns the job off.

### Granted role and the read-only password (#6682)

MeshCore 1.19.0 (meshcore-dev/MeshCore#4014, merge 7df3b98) adds `ro.password`
to repeaters and sensors. `handleLoginReq` checks it after the admin password
and before the guest password; a match grants `PERM_ACL_READ_ONLY`. Guest and
read-only logins are "shared" logins: never written to flash, and they do not
change a saved ACL entry, so a key that is already admin stays admin whichever
password it sends.

**Byte layout.** The remote's reply is
`[ts:4][RESP_SERVER_LOGIN_OK][0][is_admin][acl_permissions][rand:4][fw_ver_level]`.
The companion relays it as push 0x85
(`examples/companion_radio/MyMesh.cpp` `onContactResponse`):
`[0x85][is_admin][pubkey_prefix:6][server_ts:u32le][acl_permissions][fw_ver_level]`
(14 bytes; pre-1.16 firmware sends only the first 8). Our meshcore.js fork
parses the trailing fields as `aclPermissions` / `firmwareVerLevel`, and
`runLoginExchange` relays them, so no raw-frame read is needed. The low two
bits of `acl_permissions` are the role (`helpers/ClientACL.h`): 0 guest,
1 read-only, 2 read-write, 3 admin. A room server's `is_admin` byte can be 2
for a zero-permission client, so the ACL byte is the authority, not `is_admin`.
`src/utils/meshcoreLoginRole.ts` does the mapping; no ACL byte means "unknown".

**What we do with it.**

- `MeshCoreManager.loginToNodeWithOutcome` notes the role per target
  (`getLoginRole`, in memory; a restart forgets it). Log out forgets it.
- `/admin/login` and `/admin/login-with-saved` return `role` when known.
- `/admin/cli` answers 403 `REMOTE_SESSION_NOT_ADMIN` (and a `blocked` history
  row) when the last login to that node was not admin. The node would drop the
  command with no reply (`onPeerDataRecv` runs CLI only for `isAdmin()`), so
  this saves a send that can only time out. Unknown role: no refusal.
- Remote structured settings already need a remembered admin session, which a
  non-admin login never creates.
- The console (`MeshCoreRemoteConsole`) disables the CLI, hides Settings,
  Firmware update and the ACL form, keeps the stats panel, and offers
  **Log in as admin** while the role is guest / read-only / read-write.

**Structured setting.** `roPassword` (`get/set ro.password`, secret,
write-only, Repeater only) sits behind the `roPassword` gate
(`RepeaterGates`, >= 1.19.0). Unlike the range gates, it stays CLOSED while the
version is unknown: a closed gate means the key is not offered, not read, and a
patch holding it fails validation, so an older node never costs a command over
the air. The service reports only `roPasswordSet`. The firmware refuses a value
equal to the admin or guest password ("Error, must differ from ..."); that
reply holds no secret and is passed through.

### Scheduled clock pushes (#4916)

`MeshCoreTimeSyncScheduler` (`src/server/services/meshcoreTimeSyncScheduler.ts`)
does the above on a per-node cadence instead of waiting for someone to press
the button. Points worth knowing before touching it:

- **It needs an admin login on file: a saved password, or a confirmed
  password-free login (#6939, `hasAclLogin` on the GET).** `time` is a mutating verb, so it goes
  through `ensureSavedLogin()`, not `ensureGuestLogin()`. A node with time sync
  enabled but no stored credential fails every cycle; the config panel warns
  about this up front (`hasSavedCredential` on the GET) rather than leaving it
  to the logs.
- **One sync is 2 to 5 packets, not one.** With a remembered admin session
  (#5785) it is the CLI command plus its reply: 2. Without one, a login DM
  plus its reply goes first: 4. When the remembered session turns out stale,
  the worst case is 1 + 4: the unanswered command, then one fresh login and
  one retry. Each floods when the target's `out_path` is unknown. That is why
  the default cadence is 12h with a 1h floor, versus the 15 minutes
  Meshtastic's equivalent uses. Do not "harmonise" the two numbers; they are
  not measuring the same thing. (Before #5785 every sync was 4.)
- **`rewriteClockSync()` still does the real work.** The scheduler passes the
  `clock sync` spelling into `sendCliCommand` rather than building
  `time <epoch>` itself, so the epoch is stamped at the chokepoint — after the
  login round-trip has already elapsed.
- **Firmware refuses to move a clock BACKWARDS** (`secs > curr`). A repeater
  whose RTC runs ahead of the server rejects every push until it is corrected
  or reboots. `syncNodeTime` reports that as `rejected`, distinct from a
  timeout, and the scheduler logs it at warn because it is persistent.
- **Cadence lives in a third column set** (`timeSyncEnabled` /
  `timeSyncIntervalMinutes` / `lastTimeSyncAt`, migration 156), separate from
  the telemetry-060 and neighbours-153 trios, so none of the three schedulers
  resets another's timer. The stamp is written BEFORE the send and to the
  DATABASE — an in-memory stamp would be cleared by a restart, and a
  success-only stamp would retry an offline or clock-ahead repeater on every
  tick forever.

Permission levels (from `setperm <pubkey-hex> <level>`):

| Level | Name        | What it lets you do                                |
|-------|-------------|----------------------------------------------------|
| 0     | (remove)    | Revoke the ACL entry entirely                      |
| 1     | Guest       | Read-only stats / telemetry / `ver`               |
| 2     | ReadWrite   | Room servers only — post to the room              |
| 3     | Admin       | Full config + ACL management                      |

The `MeshCoreAclManager` form maps directly to this command. No level=2
on Repeaters in practice — the dropdown still exposes it because the
firmware accepts it.

## Credential store

Lives in `src/server/services/meshcoreCredentialStore.ts`.

### Why AES-GCM + HKDF instead of bcrypt?

The remote-admin password must be **reversible** — we need the plaintext
to feed to `loginToNode`. One-way hashes (bcrypt/argon2) would defeat
the purpose. AES-256-GCM gives confidentiality + integrity.

### The key fingerprint (`kid`)

Each envelope is:

```json
{
  "v":   1,
  "kid": "9940d2e5",
  "iv":  "<24 hex chars>",
  "ct":  "<hex>",
  "tag": "<32 hex chars>"
}
```

- `v` — KDF version. Bump on info-string changes.
- `kid` — first 4 bytes of `HKDF(SESSION_SECRET, "meshcore-admin-creds-fingerprint-v1")`. **NOT the encryption key.** Lets us detect "this row was encrypted with a different `SESSION_SECRET`" cheaply, without attempting decrypt.
- `iv` — 12-byte AES-GCM nonce, random per envelope.
- `ct` — ciphertext.
- `tag` — 16-byte AES-GCM auth tag.

The actual encryption key is `HKDF(SESSION_SECRET, "meshcore-admin-creds-aead-v1", 32)` — different info-string so the fingerprint can't be used to attack the key.

The HKDF uses a stable zero salt because we need deterministic derivation
— we can't persist a random salt without re-introducing the same
"rotation detection" problem we're trying to avoid.

### Three load outcomes

`store.load(sourceId, publicKey)` returns one of:

- `{ kind: 'none' }` — nothing saved.
- `{ kind: 'ok', password }` — decryption succeeded; the password is the
  plaintext, **for in-process use only**. Never echo it in any response.
- `{ kind: 'key_rotated', storedKid }` — saved envelope doesn't decrypt
  under the current `SESSION_SECRET`. UI surfaces this as a banner and
  prompts re-entry. We do NOT return `storedKid` to the frontend — an
  attacker shouldn't be able to enumerate prior fingerprints.

### Capability gating

When `SESSION_SECRET` is auto-generated (not configured via env), the
store reports `canRemember=false`. The route refuses to persist with
`code: CREDENTIAL_PERSISTENCE_DISABLED` and the UI hides the "Remember
password" checkbox with a tooltip explaining why. Persisting against an
ephemeral key would lose every saved password on every restart, which
is worse than just re-prompting.

### Threat model boundary

The credential store defends against **DB-file-only exfil**. Someone
who grabs `meshmonitor.db` without the host environment can't decrypt.

It does **not** defend against host compromise. Anyone running code on
the server has both `SESSION_SECRET` and the DB. This is the same
posture as the existing channel-PSK storage (which is plaintext in the
DB by design, because the server uses those PSKs to decrypt packets).

### Room-server credentials (the second half of the store)

`storeRoom` / `loadRoom` / `clearRoom` are the same AES-256-GCM envelope in a
separate column (`meshcore_nodes.roomCredential`), used for room-server logins
rather than remote admin. Two things about them are load-bearing:

- **`clearRoom` must stay reachable from the UI.** It shipped with no route and
  no button, and `MeshCoreRoomsView`'s auto-sync controls only render once you
  are logged IN — which a stale saved password prevents. The result was a
  password you could neither use nor remove without editing the database.
  `DELETE /api/sources/:id/meshcore/rooms/credentials/:publicKey` and the
  "Forget saved password" button in the login card are that escape hatch; do
  not gate either behind a successful login.
- **A saved room password that stops working is a mesh-airtime problem, not
  just a UX one.** See the failure-policy notes at the top of
  `src/server/services/meshcoreRoomSyncScheduler.ts`: every scheduled attempt
  stamps `lastRoomSyncAt` whether or not it succeeded, a `rejected` outcome
  disables auto-sync at once, and three unanswered attempts in a row disable it
  too. The failure counter is persisted (`roomSyncFailureCount`,
  `roomSyncLastError`, migration 157) precisely so a restart cannot reset it.
- **Room Sync can re-join without a saved password (#6408).** A room server
  keeps an ACL, and a blank-password login from a key in it gets back in with
  its old permission. Every successful login that passes through
  `loginToNodeWithRetry` to a room stamps `meshcore_nodes.lastRoomLoginOkAt`
  (migration 237; no secret). For rooms with Room Sync on and that stamp set,
  the scheduler logs in with a blank password when nothing is saved, and gives
  each room one re-join after the source connects, unless a login (persisted
  `lastRoomSyncAt` / `lastRoomLoginOkAt`) happened in the last hour. Same
  failure rules and per-source 60s floor as above.
- **"Clear stored posts & re-sync" (#6579).** The "posts I still need" cursor
  is the companion's `ContactInfo.sync_since`, sent in every room login, so
  deleting MeshMonitor's rows alone brings nothing back.
  `CMD_ADD_UPDATE_CONTACT` keeps `sync_since` on an existing contact and sets
  it to 0 only for a new one, so `POST /rooms/clear-posts` runs the
  `reset_contact_sync` bridge command (remove, then re-add with every field,
  both confirmed by read-back on the radio-op lock), stamps
  `meshcore_nodes.lastRoomClearAt` (migration 251), and deletes the room's
  received posts on that source (own posts stay: a room never pushes a post
  back to its author). The node row, saved password and sync settings stay.
  Nothing transmits: Room Sync owes the room one login while
  `lastRoomClearAt` is newer than the last login, on its normal tick. Posts
  stamped at or before the clear come back flagged `resynced` and raise no
  notification, mention alert, automation or sound. One clear per room per
  30 minutes, persisted (429 `ROOM_CLEAR_COOLDOWN` + `retryAfterSeconds`).
  Companion only: a repeater-ingest source has no room contact.

`rejected` versus `no_reply` comes from `MESHCORE_LOGIN_REJECTED`, which
`meshcoreNativeBackend` raises when it sees a LoginFail push (0x86) for the
target's key prefix. meshcore.js does not parse that push — its constants mark
it "not usable yet" — so the backend reads it off the raw frame stream, the
same technique the 0x8D and 0x8E handlers use. Without it a wrong password is
indistinguishable from a dropped reply and every failure has to be treated as
possibly transient.

## The danger guard

Pattern: `/\b(reboot|erase|clkreboot|factory|poweroff|shutdown)\b(?!\.)|\bset\s+prv\.key\b|\bstart\s+ota\b/i`.
`poweroff` / `shutdown` joined with the Companion native CLI (#5866): a
powered-off board needs someone at the device to come back. `set prv.key`
replaces the identity (#6255). `start ota` (#4943) works over remote admin
and opens update mode on a repeater or room server: an open,
unauthenticated WiFi AP named `MeshCore-OTA` with a firmware upload page on
ESP32 (reply `Started: http://192.168.4.1/update`), BLE DFU on nRF52 (reply
`OK - mac: …`). `startOTAUpdate` returns and the mesh loop keeps running, so
the node stays reachable and a remote `reboot` ends OTA mode; until then
anyone in WiFi/BLE range can flash it. Other boards reply `Error`. The
remote-admin **Firmware update** section sends it through the console's
typed-name confirmation (`CliConsoleBodyHandle.requestConfirm`) and reads
the reply via `onCommandResult`.

The `(?!\.)` after the word boundary exists because these firmwares expose
config keys as dotted paths that legitimately contain the danger words as
a namespace prefix — e.g. `get reboot.interval` or `set clkreboot.retries
3` — which are read/write config operations, not the destructive verb
itself. Without the exclusion, any command referencing such a key (even a
plain `get`) trips the confirmation prompt. See #4025.

**Two independent enforcement points**, intentionally duplicated:

1. **Server-side** in `meshcoreRoutes.ts` for both `/admin/cli` and
   `/cli`. The regex constant `DANGER_COMMAND_PATTERN` is defined once
   in the file; the routes share it.
2. **Client-side** in `CliConsoleBody.tsx`. Same regex literal. Opens a
   typed-name confirmation modal where the user must type the contact
   name (or local device name) to enable Confirm.

The client modal is the natural UX; the server check is defense in
depth so a script or hostile browser extension that strips the modal
still gets the prompt-as-requirement.

**If you change the regex on one side, change it on the other.** The
test `it.each([['reboot'],['Reboot'],['erase'],['clkreboot'],['factory reset'],['set factory mode']])`
in `meshcoreRoutes.test.ts` catches a missed update on the server side.
`CliConsoleBody.test.tsx` mirrors the same cases (plus the dotted-path
negatives from #4025) directly against the exported
`DANGER_COMMAND_PATTERN` constant, so a drift between the two copies now
fails on the client side too.

## Local vs remote dispatch

Both go through `CliConsoleBody`, but the wire path is completely
different.

### Remote (`/admin/cli`)

- Target: arbitrary node on the mesh, by `publicKey`.
- Path: `MeshCoreManager.sendCliCommand` → `send_cli` bridge command
  → `connection.sendTextMessage(pubkey, text, TxtTypes.CliData)`.
- Reply arrives async via `ContactMsgRecv` event with `txtType=CliData`.
- Auth: server-side ACL on the remote, populated by a prior `loginToNode`.
- Permission: `remote_admin:write` per-source. Commands matching
  `ADMIN_ONLY_CLI_PATTERN` also need a site admin, with or without `confirm`,
  same as the local console (#6649): a remote `factory reset`, `poweroff`,
  `get prv.key` or `start ota` does what the admin-only local routes do.
  `reboot` / `clkreboot` stay open to remote-admin writers, with `confirm`.
  A command holding a control character is refused (`CLI_COMMAND_INVALID`).

### Local (`/cli`)

- Target: the locally-connected device. No `publicKey` parameter.
- Permission: `configuration:write` per-source. Commands matching
  `ADMIN_ONLY_CLI_PATTERN` (`factory`, `poweroff`, `shutdown`, `erase`,
  `get`/`set prv.key`, `start ota`) also need a site admin, with or without
  `confirm`, because the power-off, factory-reset and private-key routes are
  admin-only (#6649). `reboot` / `clkreboot` stay open to writers, with
  `confirm`.
- One line per request: a command holding a control character (CR, LF, …) is
  refused with 400 `CLI_COMMAND_INVALID`, and `sendLocalCliCommand` throws on
  CR/LF too.
- Dispatch depends on local firmware (`deviceType`):

| Local firmware | What you get |
|---|---|
| Repeater / Room Server (2/3) | Forwarded to `sendRepeaterCommand`. The device has a real serial text CLI. Whatever the device prints comes back. |
| Companion (1), protocol v14+ (fw 1.18.0) | Native: `run_cli` bridge command sends CMD_RUN_CLI_COMMAND (66) and reads RESP_CODE_CLI_REPLY (29). The verbs in `COMPANION_SYNTHETIC_CLI_VERBS` (`stats`, `clock`, `advert`, `advert.zerohop`, `help`, ...) still go to the shim, because the firmware CLI has none of them. |
| Companion (1), protocol < 14 | `runSyntheticLocalCli` — a small interpreter mapping `ver` / `stats [core\|radio\|packets]` / `clock` / `advert` / `help` to existing companion-protocol bridge commands. Unknown verbs return a usage hint, NOT an error. |
| Unknown (0) | 400 — "not available for this device type". The catalog also hides the quick-action row so the user can't blindly click commands that won't work. |

**Companion native CLI (#5866).** The gate is DeviceInfo's `fw ver` byte, which
is the companion *protocol* version (1.16/1.17 report 13, 1.18 reports 14), read
once through `deviceQuery()` if the telemetry poller has not stamped it. The
firmware verbs come from `MyMesh::handleCommand`, `CommonRadioPrefs` and the
board's own hook: config `get`/`set` (`radio`, `freq`, `tx`, `af`,
`dutycycle`, `cad`, `txdelay`, `name`, `pin`, `tz.offset`, `wifi.*`), `ver`,
`board`, `reboot`, `poweroff`/`shutdown`. None of them transmit, so `run_cli`
is serial-only for receive-only mode. A value reply starts with `> `, which the
manager strips. `reboot`/`poweroff` never answer, so a timeout on those reads as
sent. The reply frame has no tag, so the exchange holds the radio-op lock.

Do not confuse this with the over-the-air CLI. `CMD_SEND_TXT_MSG` with
`TXT_TYPE_CLI_COMMAND (3)` sends a command to *another* companion, which runs
it only when its contact entry for us has flag `0x10` (remote CLI allowed) and
answers with a `TXT_TYPE_CLI_DATA` message.

### Companion-to-Companion remote CLI (#5867)

- **Sending.** `sendCliCommand` to a contact with `advType === 1` passes
  `txt_type: 'command'`, and `send_cli` sends type 3. Repeaters keep
  CliData (1). Our radio must be protocol 14+, or the firmware answers
  ERR_CODE_UNSUPPORTED_CMD. There is no login: a target that has not
  allowed us stays silent, so the command times out (the timeout message
  says why). The console is `MeshCoreCompanionRemoteConsole`, under the same
  `remote_admin:write`, danger guard, limiter and receive-only gate as
  `/admin/cli`. Each command is one DM out and one reply back.
- **Granting.** `POST /nodes/:publicKey/remote-cli` (`configuration:write`;
  `allowed: true` also needs a site admin, #6649, since the peer can then run
  the admin-only verbs and MeshMonitor cannot filter them; revoking does not)
  runs `set_contact_remote_cli`: read-modify-write of ContactInfo.flags bit
  `0x10`, then a read-back. Local serial only. Once set, the firmware runs
  that peer's commands and replies over the air on its own; MeshMonitor
  never sees them and cannot rate-limit them. The panel says so next to the
  toggle. The flags byte is not stored: it comes from the device contact
  table on every refresh (`MeshCoreContact.flags`).
- **Inbound type 3 is dropped.** A peer we have not allowed reaches us as a
  ContactMsgRecv with `txtType 3`. The backend logs and drops it. Before
  #5867 it fell through to `contact_message`, so a stranger's `reboot`
  became a DM that auto-ack and auto-responders could answer.

**The pre-1.18 synthetic CLI is intentionally small.** It covers
read-only state inspection. Mutating verbs (`set name`, `set radio`,
etc.) are deliberately omitted because the existing form UI in
`MeshCoreConfigurationView` already handles them with proper validation.
Adding `set X` to the synthetic CLI would duplicate that logic without
adding capability.

If you need to extend the synthetic CLI: add the verb to
`runSyntheticLocalCli`, add the catalog entry to
`COMPANION_ACTION_CATALOG` in `MeshCoreLocalConsole.tsx`, and add a
unit test to `meshcoreManager.localCli.test.ts`.

### The Repeater serial CLI (#5500)

The firmware (`examples/simple_repeater/main.cpp`) echoes typed characters,
then prints `"  -> " + reply`. There is no end marker, and a multi-line reply
(`neighbors`) marks only its first line with `->`.

- **One command at a time.** `sendRepeaterCommand` chains every caller onto
  one promise (`repeaterCliChain`). Without it, `refreshLocalNode`, the
  console, `setName`/`setRadio` and the neighbours poll steal each other's
  reply lines. A failed command doesn't wedge the chain.
- **Streaming lines never reach a reply.** `handleSerialData` classifies each
  line first (`utils/meshcoreRepeaterSerial.ts`). `MESH_PACKET_LOGGING` builds
  print `RAW:` / `RX` / `TX` log lines and `MESH_DEBUG` builds print `DEBUG:`;
  those skip `serial_data`. `RAW:` plus the following `RX` line (for SNR/RSSI)
  go through `parseObserverFrame` into `handleOtaPacket`, so the Packet Monitor
  fills on those builds. Stock firmware prints none, and the UI says so.
- **RAW frames also feed Nodes and Messages (#5553, #5551)**, whether or not
  the packet log is on. `ingestRepeaterFrame` uses the same helpers as the MQTT
  ingest (`services/meshcoreFrameIngest.ts`):
  - **ADVERT → node** on this source. It fires no new-node notification and no
    node automation trigger; only the contact-updated socket event. It writes
    no SNR/RSSI and never sets `repeaterNeighborAt`, so an advert-only node is
    not a zero-hop neighbour. Only the `neighbors` poll stamps that column.
  - **GRP_TXT → channel message**, decrypted with a key from ANY source's
    `channels` rows (the repeater holds none). The row is filed under
    `keyedChannelIndex(secret)` (1000 + 16 bits of the secret's digest, so one
    key is one channel whichever source holds it) and carries `keySourceId`,
    `keyChannelIdx` and `keyFingerprint`. **Every read path gates a row with a
    fingerprint** on the viewer being able to read a channel that holds that
    secret (`utils/meshcoreKeyAccess.ts`): the channel page, recent tail,
    counts, snapshot, unified feed, search, CSV export, the channel list and
    the live socket. A new read path for `meshcore_messages` must apply it too.
  - The id is content-derived, so a flood heard through several neighbours is
    one row and one event. A message whose sender name matches one of our own
    MeshCore nodes is flagged `selfOrigin`, which the automation engine treats
    as self-sent (#3914).
  - GRP_DATA (0x06) is not decoded: `ChannelCrypto` only parses GRP_TXT.
  - **MeshCore virtual channels (#5552).** `channel_database` rows with
    `protocol = 'meshcore'` are also candidate keys (device keys first, one
    candidate per secret). A row decrypted this way has `keySourceId` /
    `keyChannelIdx` NULL and the fingerprint set; a per-entry `canRead` grant
    on the row adds its fingerprint to the viewer's key access. New rows have
    no grants (default deny). Every `channel_database` list read defaults to
    `'meshtastic'`, so Meshtastic decrypt, MQTT ingest, name lookups and the
    `CHANNEL_DB_OFFSET` surfaces never see a MeshCore row; pass `'meshcore'`
    or `'all'` on purpose. "Import from MeshCore device" is a one-shot copy,
    never a mirror.
- **`neighbors` ends on a 300 ms idle gap** after the first `->` line, not the
  full timeout. The firmware prints the whole reply in one `println`.
- **The neighbours poll** runs every 5 minutes on REPEATER sources while
  connected, sends only `neighbors` (serial-only, zero airtime), and skips a
  tick if any CLI command is in flight. A reconnect waits out the rest of the
  interval. Each 8-hex prefix must match exactly one full key in
  `meshcore_nodes` (any source); the match is upserted into this source.
- **Local stats (#5533).** `getStatsCore` / `getStatsRadio` /
  `getStatsPackets` / `getDeviceTime` / `deviceQuery` send `stats-core`,
  `stats-radio`, `stats-packets`, `clock`, `ver` and `board`. The firmware
  takes the `stats-*` verbs only from serial (`sender_timestamp == 0`), and
  the replies use the companion `get_stats` JSON keys, so one mapper serves
  both. Each read ends on the same 300 ms idle gap, fails soft (null, debug
  log) and rides the shared `MeshCoreTelemetryPoller` timer. `clock` prints
  HH:MM only, so the poller truncates server time to the minute before it
  computes drift. Telemetry rows use `repeaterPublicKey`; the poller writes
  no `meshcore_nodes` row for it, since that would duplicate the
  `'repeater'` placeholder node.
- **Link health (#5563).** The port's `close` and post-open `error` events
  always reconnect through `beginReconnect` (1-60 s backoff), whatever the
  heartbeat setting. `handleSerialPortLost` ignores a stale port, our own
  close (`intentionalTeardown`) and a loss while `connect()` is still in
  flight (that `connect()` fails on the closed port and retries itself). The
  stall probe is opt-in through `heartbeatIntervalSeconds`: one serial `clock`
  on the CLI chain, 5 s timeout, three misses in a row tear down and reconnect.
  Any `->` reply counts as alive, and a tick is skipped when a `->` reply
  landed within the last interval. `teardownTransportOnly` closes the port,
  stops the neighbours poll and rejects in-flight commands. `connect()` fails
  when `get name` returns nothing, so a wedged console can't reset the
  backoff. A recovered link sets `linkRecoveryReconnect`, which makes the
  landing `connect()` skip the on-start auto-announce: no advert per flap. A
  manual disconnect clears it, and so does a process restart.
- **`localNode.publicKey` stays `'repeater'`.** Too many paths key off it. The
  real key from `get public.key` lives in `repeaterPublicKey` and is the
  reporter for the neighbour-graph rows and the key for local telemetry.
- **Never automate** `advert`, `advert.zerohop` or `discover.neighbors`: they
  transmit.

### Remote structured settings (#6256, P10)

`POST /admin/settings/:publicKey/read` and `PATCH /admin/settings/:publicKey`
(`meshcoreRemoteSettingsRoutes.ts`) run the P9 settings service
(`meshcoreRepeaterSettingsService.ts`) over `meshcoreRemoteRepeaterTransport.ts`
instead of the local serial CLI. One schema (`utils/meshcoreRepeaterSettings.ts`)
and one form (`RepeaterSettingsForm`, `mode="remote"`) serve both.

Firmware facts the design rests on:

- **No batching.** CommonCLI takes one command per CliData DM and replies in one
  DM of at most ~160 B. There is no config dump.
- **No ACK for CliData.** A lost request and a lost reply look the same: a timeout.
- **`is_retry` silence.** A repeated sender timestamp gets no reply, so a resend
  of the same packet cannot recover a lost reply. We never retry; the run stops
  at the first timeout and marks the rest `NOT_SENT`.
- The repeater waits ~600 ms before replying; remote `set advert.interval` /
  `set flood.advert.interval` restart the timer without sending an advert.
- The first save of any setting zeroes an `advert.interval` of 1–59; the PATCH
  reads it back when the last read held such a value.

Limits (maintainer decisions, process-local like the managers): one operation per
(source, target) (`REMOTE_SETTINGS_BUSY`), 40 commands per 10 minutes per source
(`REMOTE_SETTINGS_BUDGET`, counted per command actually sent), ≥ 1 s between
commands, `recordMeshTx()` after each so schedulers back off, reply timeout from
`resolveCliTimeoutMs`. An active remembered admin session is required
(`ADMIN_SESSION_REQUIRED`, a DB check that sends nothing); the routes never log in.
The transport re-checks the danger pattern and the 230 B cap before sending. Each
`set` writes one redacted `meshcore_cli_history` row; reads write none. The admin
password is not offered remotely (`remote: 'none'`), and `radio` is read-only.

## The CliConsoleBody primitive

`src/components/MeshCore/CliConsoleBody.tsx` owns:

- The transcript (`sent` / `reply` / `error` / `info` line kinds).
- The command input + Send button.
- The quick-action button row driven by `actionCatalog` prop.
- The danger-confirm modal.
- The ↑/↓ command history (in-memory, component-scoped, cap of 50).
- The optional `timeoutHint` info line after a `CLI_TIMEOUT` error (#5785).

Wrappers layer additional state on top via the imperative handle
(`CliConsoleBodyHandle`):

```typescript
interface CliConsoleBodyHandle {
  appendInfo(text: string): void;         // push an info line
  clear(): void;                          // wipe transcript
  runCommand(cmd, opts?): Promise<void>;  // run as if user typed it
}
```

`runCommand` is the entry point for sibling forms (e.g.
`MeshCoreAclManager`) that want their result to land in the same
transcript as free-typed commands. The form calls
`bodyRef.current.runCommand('setperm abcd... 3')` and the lifecycle
(transcript append → wire send → transcript reply) runs exactly as if
the user had typed and pressed Send.

### Why three transcript line kinds for output?

- `sent` (`>` prefix, blue) — request side.
- `reply` (`<` prefix, default color) — happy-path response.
- `error` (`!` prefix, red) — fetch failed, timeout, rejection.
- `info` (`*` prefix, italic muted) — system-level messages: "Logged
  in", "Logged in with saved password", "Stored password forgotten".

Keep these distinct so a user scanning the transcript can tell at a
glance whether something needs attention.

## Stored CLI history (#5892)

The transcript and the ↑/↓ buffer live in the browser. The server also keeps
every CLI command a **person** issued, in the per-source
`meshcore_cli_history` table (migration 212), for 90 days by default
(`meshcoreCliHistoryRetentionDays`, pruned by the nightly maintenance job).

- **Recorded at the entry point, not in the manager.** `recordMeshcoreCliHistory`
  (`src/server/services/meshcoreCliHistoryService.ts`) is called from
  `/admin/cli`, `/cli`, `POST /nodes/:pk/time-sync`, and the Virtual Node's
  `handleSendCliTxtMsg`. Background callers (stats and neighbour polls, config
  reads, `meshcoreTimeSyncScheduler`, automations) call the manager directly
  and are never recorded. Do not move the call into `sendCliCommand`.
- **Outcomes:** `ok`, `blocked` (danger guard, receive-only, VN admin commands
  off; nothing was sent), `failed`, `timeout`.
- **VN rows** have `origin: 'vn'`, no user id, `username: 'vn:<clientId>'`
  and the app's IP.
- **Redaction.** `src/server/utils/meshcoreCliRedact.ts` masks the secret
  argument of `password`, `login`, and `set <key>` when the key is a password,
  `*.key`, `*.psk` or `*.secret`; it masks the reply to `get` of such a key and
  any echo of a written secret. `auditMeshcoreEvent` runs `details.command`
  through the same redactor, so audit rows no longer hold passwords in clear.
  The radio still gets the real text.
- **Reads** (`GET /api/sources/:id/meshcore/cli-history`,
  `GET /api/meshcore/cli-history`): remote rows need `remote_admin:read`, local
  rows `configuration:read`, per source. The unified route only lists sources
  the caller can read. The consoles show the target's rows in a collapsed
  "Command history" panel (`CliConsoleBody`'s `history` prop); the Audit Log
  page has a "MeshCore CLI activity" tab.

## File map

| Path | Role |
|---|---|
| `src/server/services/meshcoreCredentialStore.ts` | AES-GCM + HKDF, capability + key-rotation detection. |
| `src/server/meshcoreManager.ts` | `sendCliCommand` (remote, serialized), `sendLocalCliCommand` (dispatcher), `runSyntheticLocalCli` (Companion). |
| `src/server/meshcoreNativeBackend.ts` | `send_cli` bridge command + `cli_reply` event filter. |
| `src/server/routes/meshcoreRoutes.ts` | `/admin/cli`, `/admin/login`, `/admin/login-with-saved`, `/admin/credentials-capability`, `/admin/credentials/:pk` DELETE, `/cli`. `DANGER_COMMAND_PATTERN` lives here. |
| `src/server/migrations/070_meshcore_admin_credential.ts` | `meshcore_nodes.adminCredential` column. |
| `src/server/routes/meshcoreMessagingRoutes.ts` | `/rooms/login`, `/rooms/login-with-saved`, `/rooms/credentials` GET, `/rooms/credentials/:pk` DELETE, `/rooms/sync-config` GET+PATCH. |
| `src/server/migrations/157_meshcore_room_sync_failures.ts` | `roomSyncFailureCount` / `roomSyncLastError` columns. |
| `src/components/MeshCore/CliConsoleBody.tsx` | Shared transcript / input / actions / danger modal / history. |
| `src/components/MeshCore/MeshCoreRemoteConsole.tsx` | Remote wrapper: login + capability + auto-login + rotated banner + stats. |
| `src/components/MeshCore/MeshCoreLocalConsole.tsx` | Local wrapper: device-type-aware catalog, no auth layer. |
| `src/components/MeshCore/MeshCoreAclManager.tsx` | Setperm form, mounted alongside the body for Repeater / RoomServer targets. |
| `src/components/MeshCore/MeshCoreRemoteStatsPanel.tsx` | Structured status panel for the remote console. |
| `src/db/repositories/meshcoreAdminSessions.ts` + `src/server/migrations/204_create_meshcore_admin_sessions.ts` | Remembered admin sessions (#5785). |
| `src/server/routes/meshcoreAdminRoutes.ts` `/admin/session/:pk` | Session status (GET, DB only) and Log out (DELETE, no radio traffic). |
| `src/server/constants/meshcoreLogin.ts` | Login attempt count, retry pause, per-attempt wait (#5400). |
| `src/server/services/meshcoreLoginProgress.ts` | In-memory progress + cancel for tracked logins (#5400). |
| `src/components/MeshCore/MeshCoreLoginProgress.tsx` + `hooks/useMeshCoreLoginProgress.ts` | "Attempt n of 3" line with countdown and Cancel (#5400). |

## PR history

| PR | What landed |
|---|---|
| #3160 | Phase 1-3: backend primitives, credential store, remote console with login + auto-login. |
| #3161 | Phase 4a: stats panel, quick-action buttons, danger-command guard. Catppuccin theming pass. |
| #3162 | Local CLI console in the Configuration view; `CliConsoleBody` extracted as a shared primitive. |
| (this) | ACL manager form, command history, this doc. |
| #5785 | Remembered admin sessions: Resume / Log out in the console, session reuse in the schedulers. |

## Manual TX queue (#6493)

A manual route that transmits (`telemetry/poll`, `neighbours/poll`, `time-sync`, v1
`request-telemetry` with `wait: true`, page 1 of the neighbours fetch) takes the next 60 s radio
slot through `meshcoreManualTxQueue.ts` instead of answering 429 inside the floor. The route
helper `awaitManualMeshTxSlot` in `meshcoreRouteShared.ts` waits, then sends on the same POST.

- **Owner:** one waiting request per user per source (`requestUserId`). A newer request replaces
  the older, which answers 409 `MESH_TX_SUPERSEDED` with nothing sent or marked.
- **Limits:** 180 s max wait, 5 waiting per source. Past either, the legacy 429 with numeric
  `retryAfterSecs`.
- **Abort:** a closed or aborted request leaves the queue at once and sends nothing.
- **Schedulers yield:** while a reservation is held the telemetry, neighbours, time-sync and
  room-sync schedulers, Auto Ping and pager pages 2+ skip their turn, and re-check with
  `tryClaim` after any DB await before they mark. Do the same in any new scheduler.
- **Progress:** `GET /tx-queue/:requestId` (owner only; 404 while the POST is open means granted).
  The UI side is `meshTxQueueStore.ts` + `useMeshTxQueuedAction` + `MeshTxQueueStatus`.
- **Proxies:** a call can stay open 180 s, so docs ask for `proxy_read_timeout 300s`.

## Things that look tempting but aren't worth doing

- **Adding `set <key> <value>` to the synthetic Companion CLI.** Already covered by the configuration form with proper validation.
- **Adding `get acl` UI to the remote console.** The `get acl` command is serial-only on the firmware side — it won't reply over the mesh. Use the binary `REQ_TYPE_GET_ACCESS_LIST` request if you really need a list view (not wrapped in meshcore.js yet; would need a new bridge command).
- **Removing the per-prefix CLI serialization to "speed up" admin work.** The protocol has no request IDs — serialization is the only way reply routing stays correct. Don't.
- **Letting the client send a `kid` to identify which envelope to decrypt.** Pointless: there's only one envelope per (sourceId, publicKey) pair, and exposing kid to the client gives a hostile script a way to fingerprint `SESSION_SECRET` rotations.

## Things that ARE worth doing later

- **`reboot` for local Companion** — add `case 'reboot'` to the dispatch in `meshcoreNativeBackend.ts` mapping to `connection.reboot()`. Wire it up in the synthetic CLI catalog. ~15 lines total.
- **Structured `GetAccessList`** — wrap the binary request in `meshcoreNativeBackend.ts` and add a list view to `MeshCoreAclManager`. Would let users see what's currently in the ACL before changing it.
- **Persist transcript / history across remounts** — sessionStorage keyed on `targetId`. Useful if users frequently switch contacts mid-session.
- **Per-command audit log entries** — `requirePermission` already audits the route call, but the command text isn't in the audit row. One-line addition in each CLI handler.
- **Command autocomplete on Tab** — would benefit both consoles; lives in `CliConsoleBody`.

## Repeater settings transport (P9, #6255)
- `server/services/meshcoreRepeaterSettingsService.ts` defines `RepeaterCliTransport { run(cmd, {secret, timeoutMs}); mode }`.
  P9 ships the local serial transport (`manager.runRepeaterCli`); P10 adds a remote transport and mounts the same
  `RepeaterSettingsForm`. The schema in `utils/meshcoreRepeaterSettings.ts` is the single source for verbs, ranges, units,
  version gates and secret flags; `parseCliReply` accepts replies with or without the local `  -> ` prefix.
- Reply terminators now also end on `??:`, `unknown config`, `ERR`/`(ERR:`, `password now:` and a bare `-> ok|error`.
- Secret commands (`password`, `set/get guest.password`, `set/get ro.password`, `get/set prv.key`) are detected by the manager; their RX echo and
  reply lines log as `[redacted]`.
- The danger guard (`meshcoreRouteShared.ts` + `CliConsoleBody.tsx`) now includes `set prv.key`.

