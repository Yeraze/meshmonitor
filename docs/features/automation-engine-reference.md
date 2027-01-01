# Automation Engine Reference

Every trigger, condition, action, variable and token in the [Automation Engine](/features/automation-engine). New to the Engine? Start with its [overview](/features/automation-engine) and the [recipes](/features/automation-engine-recipes).

<!-- The body is wrapped in v-pre so VitePress shows {{ token }} literally instead of
     evaluating it as a Vue expression (which breaks the build). -->
<div v-pre>

## Triggers

Every automation has exactly one trigger (the **WHEN**). Each trigger exposes a set of
`{{ trigger.* }}` fields you can use in conditions and message text (see [Tokens](#tokens)).

| Trigger | Fires when… | Notable options |
| --- | --- | --- |
| **A message is received** | A text/packet message arrives | `Text contains` (case-insensitive substring), `Text matches regex`, multi-channel match (`On channels` OR-list), legacy `On channel (name)`/`On channel #`, `From node #` |
| **A new node is discovered** | A source hears a node live for the first time (Meshtastic and MeshCore). See [Node discovered and updated](#node-discovered-and-updated) | — |
| **A node is updated** | A node record changes (name, role, position, …). MeshCore: only a changed name, position, node type or path | — |
| **Telemetry is received** | A telemetry reading arrives | `Metric` filter (battery, voltage, temperature, channel utilization, air util TX, …) |
| **A MeshBeacon is received** | A node broadcasts a MeshBeacon (firmware 2.8+) | `Text contains` (case-insensitive substring), `Only beacons offering a network` (ignore text-only beacons). Beacons are not stored as messages, so this trigger is the only way an automation sees one |
| **On a schedule** | A cron expression fires | 5-field cron expression |
| **A system event** | An engine/source lifecycle event | `System start`, `Source came online`, `Source went offline`, `Upgrade available` |
| **A node enters/leaves a region** | A node crosses a geofence | `Enters` / `Leaves` / `Moves while inside (dwell)`, plus a map region editor |
| **A watched node becomes mobile** | A hand-selected node flips from stationary → mobile | Multi-select of nodes (stationary candidates highlighted); MeshMonitor’s >100 m position-history heuristic |
| **A watched node leaves its home position** | A hand-selected node moves farther than a threshold from its home/anchor | Multi-select of nodes, threshold in metres (default 300). Home is seeded from position-history inliers when available (else first live fix); while within half the threshold, home is gently averaged. Saved automations can **Reset homes from history** |
| **A node goes silent (heartbeat lost)** | A node has not been heard for longer than the threshold. Checked about once a minute against every node on every source | `Silent for (minutes)`, required (the builder suggests 60). Fires once per node, then again only after the node is heard and goes silent once more. Meshtastic and MeshCore. Narrow it with **Source is one of…** |
| **A silent node is heard again (recovery)** | A node that had been silent longer than the threshold is heard again | `Was silent for (minutes)`, required. Match it to the value on the paired "goes silent" rule. `{{ trigger.offlineDurationMinutes }}` gives the time offline |
| **A node reboots unexpectedly** | A node's uptime counter drops (by more than 10 seconds) between two readings | No options. Read from uptime telemetry the node already sends, so no packet is sent. Never fires on a node's first reading. Any reboot counts, one you asked for included |
| **A node switches power source (mains ↔ battery)** | A node crosses between external power and battery | `Direction`: **Either direction**, **Lost external power**, or **Regained external power**. `{{ trigger.direction }}` reads `lost` or `restored`. On MeshCore this is a guess from battery voltage (4.2 V or more counts as powered), so expect false alerts there |
| **A node’s battery is steadily draining** | A node's battery level falls by at least a set amount across a lookback window. Checked about every 15 minutes | `Lookback window (hours)` and `Minimum drop (percentage points)`, both required (the builder suggests 12 and 20). Fires once per decline and re-arms when the battery recovers. Meshtastic only. A proxy for a solar node that is not charging |
| **A node becomes a likely aircraft** | A node's reported altitude puts it more than the source's [likely-aircraft](/features/settings#likely-aircraft-detection) threshold above the terrain (or the sea-level fallback, when terrain elevation is unavailable) | Any node — narrow with a **Source is one of…** condition on a wide MQTT feed. Meshtastic only |
| **A path-hash collision is detected (MeshCore)** | Two or more repeaters / room servers start sharing a routing hash, or another node joins a hash that already collides. See [Path-hash collisions](#path-hash-collisions) | `Hash width`: **The source’s width** (default), **1**, **2** or **3 bytes**. MeshCore only |
| **A path-hash collision clears (MeshCore)** | A hash that collided no longer does | `Hash width`, as above. `{{ trigger.nodeNames }}` lists the nodes that last shared the hash. MeshCore only |

### Became mobile & left home (tamper / theft monitoring)

These two triggers are designed for fleets of **stationary** GPS nodes (rooftops, towers, gateways).

- **Watch nodes** — hand-select the nodes to monitor. The picker lists MeshMonitor’s stationary nodes (`mobile = 0`) first with a **Stationary** badge, and offers **Select all stationary**. Mobile nodes remain selectable.
- **Became mobile** — fires when MeshMonitor’s mobility flag flips from `0` → `1` (the bounding box of recent GPS history spans more than 100 m). Good for “this site started moving”.
- **Left home** — on the first position after you add a node to the rule, MeshMonitor stores that fix as the node’s **home** for this automation. Later fixes farther than **Threshold (metres)** fire the automation. Returning within the threshold re-arms it. Homes are stored in the database so a MeshMonitor restart does not silently re-home a stolen node.
- Prefer **Cooldown applies to = node** so one stolen site does not suppress alerts for the rest of the fleet.
- Pair with **Send a message** (channel) and/or **Send a notification** (Apprise) actions.

### New neighbour confirmed {#new-neighbour-confirmed}

`trigger.neighborAdded` (MeshCore) fires once when a repeater's neighbour table lists a node it did
not list before, and the node is still listed after the **Confirm after** time (default 72 hours,
6 to 336). A neighbour that drops out of a full read of the table before then never alerts.

- **No airtime.** It reads the neighbour table MeshMonitor already polls and stores a first-seen
  and last-heard time per neighbour. It sends nothing and adds no poll.
- **No burst on deploy.** The first poll of each repeater only records what is already listed.
  A node purge or deleting the source records a fresh baseline.
- **Zero-hop repeaters only.** The firmware lists only repeaters heard directly. Repeater sources
  poll every 5 minutes. A Companion source polls only for nodes with neighbour polling turned on,
  and reads the 10 strongest neighbours per poll, so a weak new neighbour may never confirm.
- **Tokens.** `{{ node.* }}` describes the new neighbour. `trigger.reporterName`,
  `trigger.reporterPublicKey`, `trigger.neighborPublicKey`, `trigger.snr`, `trigger.firstSeenAt`,
  `trigger.lastHeardAt`, `trigger.confirmedAfterHours` and `trigger.sightings` are also available.
  Filter by signal with a number condition on `snr`.
- **Limit.** The Device Health template caps it at 5 alerts per hour.
- A neighbour unseen for 30 days counts as new again when it returns.

### Path-hash collisions {#path-hash-collisions}

`trigger.pathHashCollision` and `trigger.pathHashCollisionCleared` (MeshCore) watch the same
collisions as the [Security tab](/features/security): repeaters and room servers, heard within the
source's "dead node" window, whose routing hash (the first 1, 2 or 3 bytes of the public key)
matches. A route through a shared hash is ambiguous.

- **Detected** fires when a hash starts colliding, and again when another node joins a hash that
  already collides. A member leaving while two or more remain fires nothing.
- **Cleared** fires when a hash stops colliding: a node changed key, was deleted, or has not been
  heard within the dead-node window. The hash can then fire **detected** again.
- **Hash width.** **The source’s width** (the default) follows the source's default path-hash size,
  the width the Security tab uses. Pick 1, 2 or 3 bytes to watch one width whatever the source uses.
- **No burst on deploy.** The first check of each source only records the collisions that already
  exist. That first check waits until the source has stored at least one repeater or room server,
  so a new source's first contact sync stays silent. A node purge or deleting the source records a fresh baseline. What has been seen is stored
  in the database, so a restart or a settings save never fires again.
- **When it runs.** About 15 seconds after a repeater or room server contact updates, plus a sweep
  of every MeshCore source every 5 minutes (which also catches nodes ageing out of the window).
  MQTT-fed MeshCore sources are checked by the sweep only.
- **No airtime.** It reads the stored contact list. It sends nothing.
- **Tokens.** There is no subject node, so `{{ node.* }}` is empty. Use `trigger.hash`,
  `trigger.width`, `trigger.nodeNames` (comma-separated, a short key when a node has no name),
  `trigger.nodeKeys` (full public keys, comma-separated), `trigger.count` and `trigger.sourceWidth`.
  Narrow it with **Source is one of…**.
- **Limit.** There is no extra cap: set the rule's cooldown or rate limit.

### Became likely aircraft

Fires once when a node's [likely-aircraft flag](/features/settings#likely-aircraft-detection) turns
on — including the first time it's ever set, not only a `false` → `true` flip. It does **not** fire
for a silent backfill or a silent recompute after a settings change (both change the flag without
raising the event), and it fires again only after the node drops back below the threshold and then
crosses it once more. Sends nothing to the mesh — the classification itself is local math plus
outbound elevation-tile fetches. Meshtastic only (including MQTT sources); a wide MQTT feed can see
many aircraft at once, so narrow the rule with a **Source is one of…** condition.

Tokens available on this trigger:

| Token | Resolves to |
| --- | --- |
| `{{ trigger.nodeNum }}` | The node's number |
| `{{ trigger.altitude }}` | Reported altitude (m, MSL) |
| `{{ trigger.heightAboveGround }}` | Height above ground (m) — only set when `basis` is `agl` |
| `{{ trigger.groundElevation }}` | Ground elevation at the node's position (m) |
| `{{ trigger.basis }}` | `agl` (height-above-ground basis) or `msl` (sea-level fallback basis) |
| `{{ trigger.thresholdM }}` | The threshold (in meters) that was crossed |
| `{{ trigger.previousLikelyAircraft }}` | The flag's previous value (`false` or empty/unset) |
| `{{ trigger.latitude }}` / `{{ trigger.longitude }}` | The node's position when it was classified |

### Message trigger & channel-name matching

The message trigger can filter on text (substring or regex) and on the **channel**. Prefer matching
by **channel name** rather than raw slot index: the same logical channel can sit in a different slot
on different sources, so a name match is portable across your whole mesh.

A channel that MeshMonitor decrypts with a **Channel Database** key (every channel on an MQTT
source, for example) takes its name from that Channel Database entry. So `LongFast` matches, and
`{{ trigger.channelName }}` reads `LongFast`, even though the source has no channel slot for it.

- **On channels** *(multi-select)* — pick one or more channels (unified by name across your
  sources). The trigger fires when a message arrives on **any** of the selected channels — an
  OR-list — so a single automation can cover "channel A **or** channel C" without a separate copy
  per channel. Leave none selected to match any channel. When set, this **overrides** the two
  single-channel fields below. Matching is by channel name and works for both Meshtastic and
  MeshCore messages.
- **On channel (name)** — legacy single-channel name match (case-insensitive). Kept for
  backward compatibility with existing automations; the multi-select `On channels` above is
  preferred. Ignored when `On channels` is set.
- **On channel #** — the raw slot index, still available for single-source cases. Ignored when
  `On channels` is set.

Saved automations that used the old single-channel fields keep working unchanged — no migration
is needed.

#### Sent by {#sent-by}

**Sent by** filters on the Meshtastic [`is_automation` flag](/features/automation#is-automation),
which a sender sets when a bot or script sent the message:

| Value | Fires on |
|---|---|
| **People only (skip automated messages)** | Messages without the flag. The default for every new rule. |
| **Anyone** | Every message. Rules saved before this filter existed behave this way. |
| **Automations only** | Only flagged messages. |

MeshCore and Reticulum messages have no such flag, so they count as sent by people: *People only*
matches them and *Automations only* never does.

A rule that answers automated messages can answer another bot, which answers back. Set a
cooldown or rate limit on any rule that uses *Anyone* or *Automations only*.

`{{ trigger.isAutomation }}` gives the flag as `true` or `false`, for use in conditions and
message text. Every message this engine sends carries the flag itself.

### Schedule trigger (live cron)

The schedule trigger fires on a standard **5-field cron** expression (e.g. `0 * * * *` = top of
every hour). It is backed by a live [croner](https://github.com/Hexagon/croner) job:

- A cron job is armed per enabled schedule automation; **create / update / enable / disable /
  delete** all re-arm correctly (the old job is stopped first, so there are never stale or
  duplicate jobs).
- The **cooldown** is honored on each fire. A schedule trigger has no triggering message and no
  subject node, so its cooldown is always **automation-wide** — the *Cooldown applies to* field
  isn't offered here (see [Cooldown applies to](#cooldown-applies-to)).
- The cron is **validated at save time** (5-field, no seconds) — an invalid expression is rejected
  in the builder rather than silently never firing.
- **Fastest allowed: every 5 minutes.** One fire sends to every chosen channel on every chosen
  source, so a cron that fires each minute to six channels is 360 sends an hour. A save, import or
  duplicate of a faster cron is refused. A rule saved before this limit keeps running, and can be
  switched on and off, but must slow down the next time it is edited. The one exception is a rule
  whose only action is [Trace MeshCore paths on a schedule](#trace-meshcore-paths-on-a-schedule),
  which may tick each minute because that step paces itself.

#### Timed events: start, end and time zone

Three optional fields turn a schedule into a timed event, for a net, an exercise or a maintenance
notice:

| Field | What it does |
|---|---|
| **Start** | The rule does not fire before this date and time. Blank = it can fire now. |
| **End** | The rule does not fire at or after this. When it passes, the rule **turns itself off**. Blank = it runs until you turn it off. |
| **Time zone** | The zone the cron, the start and the end are read in (an IANA name such as `America/New_York`). Blank = the [Schedule time zone](/features/global-settings#schedule-time-zone), or the server's zone (usually UTC in Docker) when that is blank too. Required with a start or end; the builder fills in your browser's zone when you pick a date. |

Example: "every 30 minutes on October 3 from 08:00 to 12:00, New York time" is cron
`*/30 * * * *`, start `2026-10-03 08:00`, end `2026-10-03 12:00`, zone `America/New_York`. It
fires at 08:00, 08:30 … 11:30 and is off by 12:00. Pair it with one **Send a message** action
that lists every Meshtastic and MeshCore channel to post to.

- The automations list shows **Starts …**, **Until …** or **Ended …** beside a timed rule.
- To run an ended event again, change its dates and enable it. Enabling it with the old dates
  turns it straight off again.
- The dates are part of the saved rule, so a restart or a save never counts as a fire and never
  moves the window. Sends that fell while the server was down are skipped, not caught up.
- **Run Now** ignores the window, like it ignores the cron.
- The **Timed Announcement** template in the gallery sets all of this up from one form.

Because a schedule has no triggering message and no subject node, a **Send a message** action under
a schedule trigger **must name a target source** (see [Send a message](#send-a-message)).

### System trigger

Fires on engine/source lifecycle events: **System start** (MeshMonitor booted), **Source came
online**, **Source went offline**, and **Upgrade available** (a new release was detected). The
upgrade event exposes `{{ trigger.latestVersion }}` and `{{ trigger.currentVersion }}` for use in a
notification.

### Geofence trigger

Defines a geographic region and fires when a node **enters**, **leaves**, or **dwells (moves while
inside)** it. The region is drawn directly on a Leaflet map — either a **circle** (center + radius)
or a **polygon** — using the shared geofence map editor. Evaluation is shape-aware (point-in-circle
or polygon ray-cast). For the per-source built-in version, see [Geofence Triggers](/features/automation-triggers#geofence-triggers).

### Cooldown applies to

Every trigger with a **Cooldown (seconds)** field, which is all of them except **On a schedule** and
**A system event**, also gets a **Cooldown applies to** select, directly beneath it. It's hidden until you set
a non-zero cooldown, and setting the cooldown back to `0` hides it again without losing your choice
— the value is remembered if you raise the cooldown again later. (Schedule and System triggers have
no cooldown field at all, so they get no scope field either.)

| Value | Meaning |
| --- | --- |
| **The whole automation (one shared timer)** | One timer for the whole rule — the default, and what an automation with no scope set (including every automation saved before this feature existed) behaves as. On a busy channel, acking one sender suppresses the ack to the next one until the window elapses. |
| **Each node separately** | One timer per subject node (the message sender, the telemetry/geofence node, …) — acking one range-tester no longer suppresses the ack to the next. |
| **Each node, per source** | One timer per (source, node) — the same physical node heard via two sources (e.g. a Meshtastic TCP link and an MQTT bridge) cools down independently. |

**Worked example** — `trigger.message` on channel `Primary`, cooldown `60`, scope **Each node
separately**:

| t | event | verdict |
| --- | --- | --- |
| 0s | node 111 sends "test" | fires |
| 5s | node 222 sends "test" | **fires** (under *The whole automation* this would be suppressed) |
| 20s | node 111 sends "test" | suppressed — `cooldown active — 40s remaining (node 111)` |
| 70s | node 111 sends "test" | fires (window elapsed) |

Under **Each node, per source**, node 111 heard on `tcp-1` and on `mqtt-1` cools down independently
— a message on one source never suppresses the ack on the other.

**Degraded fallback, honestly stated.** Per-node/per-source scoping needs a subject to key off. When
an event has none, the cooldown falls back to one shared timer — the same behaviour as *The whole
automation* — rather than never firing or never cooling down. This applies to:

- **Schedule** and **System** triggers (no triggering message, so no subject node at all).
- **MeshCore channel messages.** MeshCore **DMs and room posts** get real per-sender cooldown, keyed
  by the sender's public key — the same identity Auto-Acknowledge's own per-node cooldown uses. A
  **channel** post cannot, on any design: the protocol carries no per-sender identity on a channel
  packet, only a synthetic per-channel slot key shared by *every* sender on that channel, so keying
  off it would look per-node while actually being per-channel.

The live trace names which fallback applied, e.g. `cooldown active — 12s remaining (automation-wide
(this event has no subject node))`.

### Rate limit (flood ceiling)

Every trigger type also accepts a **rate limit**, distinct from Cooldown above: `params.rateLimit =
{ maxActions, windowSeconds }` on the trigger node. Where Cooldown debounces **one subject** (a node,
a source+node pair, or the whole automation, per [Cooldown applies to](#cooldown-applies-to) above),
the rate limit caps how many times the **whole automation** may fire, full stop, inside a rolling
window — keyed only by the automation's own id, regardless of who or what triggered it:

- **Cooldown** — "don't ack the *same* range-tester again for 60 seconds."
- **Rate limit** — "never let *this automation* fire more than 20 times a minute, no matter how many
  different senders trigger it."

The two compose rather than replace one another, and are checked in a fixed order: **cooldown first**,
so a debounced event spends no rate-limit budget, and a rate-limited event does not advance the
cooldown timer either. Leaving `rateLimit` unset means **no limit** — the behavior every automation
had before this field existed. `maxActions` is clamped to 1000. The live trace and run log record a
rate-limited fire as its own outcome (distinct from `cooldown`), e.g. `rate limit reached — 20/60s
(flood guard)`.

There's no dedicated field for this in the visual builder yet — set it via the automation's raw JSON
(the builder's "advanced" JSON fallback, or JSON import/export). The [MT↔MC Bridge
template](/features/automation-engine#template-gallery) sets a safe default (20 actions / 60 seconds) for you, exposed as a
**Max relays per minute** field in its install wizard — see [Recipe — Meshtastic ↔ MeshCore
bridge](/features/automation-engine-recipes#recipe-mt-mc-bridge).

## Conditions

Conditions form the **IF** of each rule. Each condition is a *router*: matched events follow its
**true** path to one set of actions, and non-matching events can follow a **false** path to a
different set — this is how If / ElseIf / Else is built.

| Condition | What it checks |
| --- | --- |
| **Always (no filtering)** | A pass-through that always matches — use it when a rule should act unconditionally |
| **Number comparison** | A numeric field (`==`, `!=`, `>`, `<`, `>=`, `<=`). Fields come from the event (e.g. hop count, SNR/RSSI, **is a direct message**, **arrived via MQTT**, **direct RF / 0 hops**), the hydrated **node** record (battery, hops away, role, position, age, …), or the node's **latest telemetry**. The value can be a literal or `{{ var.name }}` |
| **Text comparison** | A string field (`contains`, `equals`, `starts with`, `ends with`, `matches regex`, `doesn't match regex`, `doesn't contain`, `is one of`, `isn't one of`) over message text, node name/role, node info completeness, etc. |
| **MeshCore message scope** | A MeshCore message's region scope: **A specific region…** (one or more region names, with an optional **Also match unscoped**), **Unscoped (no region)**, or **Any scoped message**. Meshtastic messages never match |
| **Source is one of…** | The **Source filter** — restricts the workflow to a chosen subset of sources (the "global but scopeable" knob). Leave empty to allow any source |
| **Distance from a point** | The subject node is within / farther than *N* km of a reference lat/lon |
| **Variable check** | Compares a [user-defined variable](#variables) against a literal or another value; with no operator it tests "is set / flag raised?" |
| **Time of day** | The current time is within an `HH:MM`–`HH:MM` window |

A missing or undefined field never throws — numeric/string comparisons against it simply evaluate
**false**.

### `isDM` / `viaMqtt` / `viaIp` / `zeroHop` — booleans as `1`/`0`

The message trigger's **Number comparison** field picker offers **Is a direct message** (`isDM`),
**Arrived via MQTT** (`viaMqtt`), **Arrived over IP** (`viaIp`), and **Direct RF, 0 hops**
(`zeroHop`) alongside hop count, SNR, and RSSI. All four resolve as a number — `1` for true, `0` for false — because a boolean value
compared with `condition.numeric` is coerced the same way (`true → 1`, `false → 0`). Compare with
`== 1` / `== 0` rather than a boolean literal:

- `isDM == 1` — the message is a direct message; `isDM == 0` — it's a channel/broadcast post.
- `viaMqtt == 1` — it arrived over an MQTT bridge; `viaMqtt == 0` — it arrived over RF.
- `viaIp == 1` — it reached your node over MQTT or multicast UDP; `viaIp == 0` — it came over RF.
  This is the test Auto-Acknowledge uses for its IP row.
- `zeroHop == 1` — it arrived direct over RF with 0 hops; `zeroHop == 0` — it was relayed (1+
  hops) or arrived over IP (MQTT or UDP).

`zeroHop` is a precomputed convenience for the same "zero-hop, heard directly" test — `hops == 0`
**and** `viaIp == 0` — that Auto-Acknowledge uses to define "ZeroHop" for its own
{Channel,Direct} × {ZeroHop,MultiHop,IP} response matrix, collapsed into one field. Auto-Acknowledge's
MultiHop row is `zeroHop == 0` **and** `viaIp == 0`; its IP row is `viaIp == 1`. Prefer it over
hand-rolling the two-condition version, and especially over branching a single `hops > 0` node on
its true/false ports: a packet with no hop information at all resolves `hops` to `undefined`, so
both `hops == 0` and `hops > 0` evaluate **false** and neither branch of a `hops`-based split ever
matches it, while `zeroHop` is always a clean `1` or `0`. A `hops > 0` *branch* also can't be
reopened in the visual builder once saved — a graph containing a routed condition port round-trips
back as raw JSON instead of populated fields — so `zeroHop` is both the more faithful and the more
editable choice.

### `node.completeness` — three states, not a boolean

**Node** field **Node info completeness** (`node.completeness`) resolves to one of three strings:

| Value | Meaning |
| --- | --- |
| `complete` | The subject node's row exists and has a real long/short name and a hardware model from NODEINFO. |
| `incomplete` | The row exists, but NODEINFO hasn't arrived yet (e.g. a default `Node !xxxxxxxx` name). |
| `unknown` | There is **no** row for the subject at all — or the trigger has no subject node in the first place (Schedule / System triggers). |

The third state is the point: a boolean `isComplete` field can't distinguish "the node is known but
incomplete" from "nothing is known about this node yet" — both would read as falsy. Auto-Acknowledge's
own skip-incomplete-nodes behavior only skips a sender when its node row **exists and is incomplete**;
an unrecognized/unknown sender is never skipped. Reproduce that with a **Text comparison** on
`node.completeness`, operator **is one of**, value `complete, unknown` — matching everything except
a confirmed-incomplete node.

### `is one of` / `isn't one of`

The **Text comparison** condition's operator list includes **is one of** (`in`) and **isn't one of**
(`notIn`) alongside `contains`/`equals`/etc. — membership in a literal, comma- or whitespace-separated
list, typed directly into the **Value** field (e.g. `complete, unknown` or `!aabbccdd, !11223344`).

- **Separators** — split on any run of commas and/or whitespace (`a,b`, `a, b`, `a  b`, and
  `a,\nb` all produce the same two-item list).
- **Case-insensitive** — both the list and the field value are lowercased before comparing, so
  `ROUTER` matches a list entry of `router`.
- **Exact-token matching, not substring** — `!aabbccdd` is **not** considered "one of"
  `!aabbccddee`; each list entry must match the whole field value, the same way a node-id ignore
  list is meant to work.
- **Empty value** — an empty/blank list makes `is one of` always **false** and `isn't one of` always
  **true** — the correct reading of "an unset ignore list ignores nobody."

A common use is a per-source-ignore-list condition — **Text comparison** on **Sender node id**
(`fromId`), operator **isn't one of**, value the node ids to ignore (`!xxxxxxxx`, comma- or
whitespace-separated) — which continues the rule only for senders **not** on that list.

### FINALLY combine modes

The optional FINALLY step runs its own actions based on the combined results of the preceding rules:

- **ANY** — at least one rule matched.
- **ALL** — every rule matched.
- **NONE** — no rule matched.
- **ALWAYS** — run unconditionally, regardless of the rules.

To make a rule contribute *only* its true/false result to a FINALLY combine (without doing anything
itself), give it the **Do nothing** action (see below).

## Actions

Actions are the **THEN**. A rule's true path (and/or false path, and/or the FINALLY step) runs one
or more actions.

**Per-source permissions.** Automations run as the system, so a few actions are checked against
your per-source permissions when you create, edit, import, duplicate, enable or **Run now** a
rule. Admins pass. Without the permission the request fails with `ACTION_SOURCE_FORBIDDEN`, and
the response lists each missing step, permission and source.

| Action | Permission needed on each target source |
|---|---|
| **Send a message** | **Node Details & DM** (`messages`) write |
| **Send a tapback** | **Node Details & DM** (`messages`) write |
| **Request data from a node** (telemetry, position, node info) | **Node Details & DM** (`messages`) write |
| **Request data from a node** (traceroute, neighbors) | **Traceroute** (`traceroute`) write |
| **Request data from a node** (MeshCore advert) | **Connection** (`connection`) write |
| **Trace MeshCore paths on a schedule** | **Traceroute** (`traceroute`) write |
| **Broadcast a waypoint** | **Waypoints** (`waypoints`) write; a `{{ var.* }}` source needs it on every source |
| **Manage the node** | **Node List** (`nodes`) write |
| **Reboot the node** (local) | **Configuration** (`configuration`) write |
| **Reboot the node** with a remote target | **Remote Administration** (`remote_admin`) write |

A step that names no source acts on whichever source fired the rule, which can be any source,
so it needs the permission on **every** source. Pick target sources on the step to need fewer.
A schedule fire has no source, so on a schedule rule only the sources the step names count.

Viewers without **Node Details & DM** (`messages`) read on a source see runs and live-trace entries from that source
without the event's fields (message text, sender) or results.

### Send a tapback (reaction)

Reacts to the triggering message with an emoji. Minimal by design — it carries no routing logic
(the conditions do the routing).

- **Emoji source** — *A fixed emoji* (default; what every existing automation does before this
  field existed) or *The message's hop count*.
- Hop-count mode reacts with `*️⃣` for a direct (0-hop) message and `1️⃣`–`7️⃣` above, clamping at
  `7️⃣` — the same table Auto-Acknowledge uses, so the two features never drift apart.
- A message that came in through an **MQTT source** (an MQTT Bridge or MQTT Broker source) reacts
  with `#️⃣` instead, whatever hop count it reports. Such a message never crossed your own radio's
  RF link, so its hop count describes the bridging node's path rather than yours, and reacting
  `2️⃣` to it would tell a range-tester something untrue. `#️⃣` is sent even when the hop count is
  unknown — unlike a hop count, "arrived over MQTT" is never in doubt.
- This is keyed on the **source's configured type**, not on a packet's `via_mqtt` flag. A packet
  that was relayed through MQTT somewhere upstream can still reach your radio over RF, and its hop
  count is real, so it keeps its numeric keycap. Nothing an existing automation on a Meshtastic TCP
  source emits today changes.
- Triggers with no hop information (a Schedule or System trigger wired to a tapback, or a message
  whose hop data is missing) record a **skipped no-op**, not a run failure.
- The **Emoji** field is hidden while hop-count mode is selected; your fixed emoji is remembered if
  you switch back to it later.
- On a **MeshCore** source the tapback is sent as a MeshCore One reaction. It works only when the trigger is a MeshCore message that same source received; any other case is recorded as a skip. Hop limit does not apply. The run also skips when the source has **Send reactions from MeshMonitor** off, is in receive-only mode, or already sent that emoji to that message.
- When the trigger is itself a MeshCore reaction, the tapback is always a recorded skip: MeshMonitor never reacts to a reaction, so two rules cannot answer each other with emoji.
- **Hop limit** *(advanced)* — how far the reaction may travel. Same rules as
  **Hop limit** under [Send a message](#send-a-message). A zero-hop reaction to a zero-hop message is
  the common case: the sender is adjacent by definition, so there is nothing to gain by relaying it.
- **Send via sources** — which radios send the reaction. Leave none to use the source that
  triggered the automation — but a source **is required** for source-less triggers (System events
  and Schedules).

### MeshCore reactions as a trigger {#meshcore-reaction-trigger}

A MeshCore emoji reaction does **not** fire **A message is received** unless the rule has **Also fire on MeshCore reactions** ticked (under the trigger's advanced options). The box is off on every existing rule, so nothing changes on upgrade. It has no effect on Meshtastic, where a tapback always fires a message rule; filter those with `trigger.isTapback`.

When it fires on a reaction:

| Token | Value |
|---|---|
| `{{trigger.text}}` | The emoji |
| `{{trigger.isTapback}}` | `true` (also set on a Meshtastic tapback) |
| `{{trigger.emoji}}` | `1` |
| `{{trigger.reactionTargetText}}` | Text of the message reacted to, when this source has it |
| `{{trigger.reactionTargetSender}}` | Who sent that message |
| `{{trigger.reactionTargetId}}` | Its id, when matched |

**Reply to the triggering message** on a reaction trigger prefixes `@[reactor]:` and sends where the reaction arrived.

Your own reactions never fire a rule, including one sent by another of your MeshCore sources.

::: warning A reaction is one tap
A rule that sends a message for every reaction can flood a channel, and there is no built-in limit. Set a **cooldown** on any rule that ticks this box. Take extra care if another node reacts to every message automatically: your reply and its reaction would then answer each other without end.
:::

### Send a message

Sends text to a channel or as a DM, with full `{{ }}` token interpolation in the body.

> **An empty message is never sent.** If the text renders to nothing — blank, or only spaces and
> line breaks, for instance because a token had no value — the action sends nothing and the step
> is logged as skipped, with the reason. See [The empty-send rule](#the-empty-send-rule).

- **Send via sources** — a multi-select of which radios to transmit through. **MQTT sources are
  receive-only and excluded.** **Meshtastic, MeshCore and Reticulum** sources are all valid send
  targets, shown with **MT / MC / RET badges**.
  Leave it empty to use the source that triggered the automation — but a source **is required** for
  source-less triggers (System events and Schedules).
- **On channels** — a multi-select of channels, **unified across sources by protocol + name** and
  shown with **MC / MT badges**. The correct local slot is resolved per source, and a Meshtastic
  channel is never sent to a MeshCore source (and vice-versa). Disabled channel slots are excluded.
  Raw channel PSKs are never sent to the browser. **Reticulum has no channels**, so a channel
  selection never applies to a Reticulum source — see [Reticulum (LXMF) support](#reticulum-lxmf-support).
- **DM to node #** — send as a direct message instead of to a channel. On Meshtastic give a node
  number; on MeshCore give the contact's public key; on **Reticulum** give the destination's LXMF
  hash. `{{ trigger.from }}` replies to the sender of a Meshtastic message, a MeshCore DM, or a
  Reticulum message. It does not work for a MeshCore channel post, which carries no sender key. A
  Reticulum send **always** needs a destination — with none, the step is a recorded skip (there is
  no broadcast fallback).
- **Send as** (Advanced) — a sender name for a **MeshCore channel** send. Type a name or pick one
  from the list (names allowed on every MeshCore source). It is a literal, not a template. A save
  checks syntax only; at send time a source that does not allow the name (or has client repeat on,
  or firmware older than 1.16) sends under its own node name instead and logs one warning. Ignored
  for DMs, Meshtastic and Reticulum. See [Send under another name](/features/meshcore-using#api-sender-names).
- **Reply to the triggering message** — on **Meshtastic** this threads the reply as a tapback (via
  the triggering packet id). MeshCore has no packet-id/thread concept on the wire, so on **MeshCore**
  this instead **auto-prepends the sender mention** `@[<senderLabel>]: ` to the outgoing text — the same
  `@[Name]:` markup the in-app reply button uses — so an automation can reply to whoever sent the
  triggering message without hand-writing the mention. On **Reticulum** the reply is threaded natively:
  the outgoing LXMF message carries the triggering message's hash as its `replyToHash`. The label comes from
  `{{ trigger.senderLabel }}` (sender name → channel name → id), so even an anonymous channel post
  still gets a sensible mention; if nothing at all can be resolved nothing is prepended, and if your
  text already begins with an `@[…]` mention it is left as-is (no double mention). See
  [Universal message tokens](#universal-message-tokens) — reference the sender via
  `{{ trigger.senderLabel }}` / `{{ trigger.fromName }}`, not the raw `{{ trigger.from }}`.
- **MeshCore scope** *(advanced; MeshCore sources only — ignored by Meshtastic)* — which region a
  MeshCore message floods to: **Inherit (channel / source default)**, **Match the triggering
  message's scope** (reply on the same region it arrived on), **Unscoped (flood, no region)**, or
  **A specific region…** — the latter reveals a **Region** picker (token-aware). See
  [Regions / Scopes](/features/meshcore#regions-scopes).
- **DM resend attempts** *(advanced; hidden until **DM to node #** is set)* — resend this DM up to
  **1–3** times until the recipient ACKs it, the same retry Auto-Acknowledge's own reply uses. Leave
  blank for a single, direct send — today's behavior for every automation created before this field
  existed.
  - **Meshtastic DMs only.** It is ignored for a channel/broadcast send (the queue hardcodes a single
    attempt there) and for a MeshCore send (MeshCore has no equivalent queue).
  - **Setting it opts the send into the source's outgoing message queue**, which also **spaces
    consecutive sends 30 seconds apart** — the same throttle every other queued DM on that source
    (auto-responder, welcome, mailbox) already runs under. A busy automation that sets this on every
    fire will send noticeably slower than one that doesn't.
  - **The run-log shape changes too.** An unset (single-send) DM records the outcome immediately —
    including a `TX_DISABLED` skip when the source has transmit disabled. A **queued** DM (this field
    set) is fire-and-forget: the action returns a queue id right away, and if the source has TX
    disabled, that surfaces later as a logged warning from the queue's own failure handler — **not**
    as a `TX_DISABLED` skip entry on the run. This mirrors Auto-Acknowledge's own queued-reply
    behavior exactly; it just means a TX-disabled source shows the action as *queued*, not
    *skipped*, so don't be surprised if the run log looks like it sent when transmit was actually off.

- **Hop limit** *(advanced; Meshtastic only)* — how far the message may travel.
  - **Inherit** (the default, and what every existing automation does) sends at the node's own
    `lora.hop_limit`.
  - **Capped at the sending node's own hop limit.** The firmware does not stop a client asking for
    more hops than the node is configured for, so MeshMonitor enforces the cap itself: choosing `5`
    on a node set to `3` sends at `3`. The override can only ever shorten reach.
  - **`0` keeps the message local** — only nodes that hear this radio directly receive it, and none
    relay it. Useful for status pings and replies whose audience is inherently local.
  - **A `0` send goes out once, with no delivery confirmation.** The firmware replaces a zero hop
    limit with the node's default whenever the packet asks for an ACK, so a zero-hop send has to
    drop its ACK request. For a channel message that costs nothing (broadcasts are never ACKed).
    For a **DM** it means no delivery confirmation and **no resend** — **DM resend attempts** is
    ignored and the send skips the outgoing queue.
  - MeshCore has no hop-limit field; the setting is ignored there. Use **MeshCore scope** to limit
    how far a MeshCore message floods.

The overall send is a **source × channel matrix**: each selected source posts to the matching local
slot of each selected channel.

> **MeshCore channel-send auto-retry** — because a MeshCore channel/broadcast send is an unacked
> flood, the `Send message` action (like every automated MeshCore channel sender) can optionally be
> resent once if no repeater is heard re-flooding it within 30 seconds. This is a global, opt-in,
> one-shot behavior (off by default) configured in **Settings → MeshCore Messaging**; it never
> retries user-typed messages, never retries direct messages (those have their own always-on ACK
> retry), and the resend can never trigger a fresh automation. See
> [Automated Channel-Send Auto-Retry](/features/meshcore#automated-channel-send-auto-retry).

### Reticulum (LXMF) support {#reticulum-lxmf-support}

Reticulum sources take part in the same **A message is received** trigger as Meshtastic and
MeshCore — one `trigger.message` automation fires across all three protocols — and can be a target
of the **Send a message** action. Reticulum carries LXMF, an address-to-address messaging layer
with **no channels and no broadcast**: every message is a direct message between two LXMF
destination hashes. That one fact drives everything below.

**As a trigger.** An inbound LXMF message fires **A message is received**. Because LXMF has no
channel concept, only the **text** filters apply:

| Filter | Reticulum |
|--------|-----------|
| **Message contains** (`textContains`) | **Matches** (case-insensitive substring of the body). |
| **Matches regex** (`regex`) | **Matches** (against the body). |
| **On channels / On channel (name) / On channel #** | **Never matches** — LXMF has no channels. A rule that filters by channel never fires on a Reticulum message. |
| **From / To / Port number** | **Never matches** — these are Meshtastic-only filters. |

Your own outbound LXMF messages never fire a rule: `ReticulumManager`'s self-origin guard drops
them before the trigger is ever raised.

**Tokens.** A Reticulum `trigger.message` exposes the universal tokens plus LXMF-specific ones.
Fields with no equivalent on LXMF are **always blank**:

- `{{ trigger.fromName }}` / `{{ trigger.senderLabel }}` — the sender's announced display name,
  falling back to the raw LXMF hash when the sender has not announced a name.
- `{{ trigger.from }}` / `{{ trigger.fromId }}` / `{{ trigger.to }}` / `{{ trigger.toId }}` — the
  LXMF destination hashes.
- `{{ trigger.title }}`, `{{ trigger.quality }}`, `{{ trigger.method }}`,
  `{{ trigger.signatureValidated }}`, `{{ trigger.ratcheted }}`, `{{ trigger.replyToHash }}`,
  `{{ trigger.threadHash }}` — LXMF-only; empty on Meshtastic and MeshCore.
- `{{ trigger.protocol }}` is `reticulum` and `{{ trigger.protocolShort }}` is `RET`.
- **Always blank on Reticulum:** `channel`, `channelName`, `packetId`, `hops`, `hopStart`,
  `hopLimit`, `portnum`, `wantAck`, and the MeshCore scope tokens (`scopeName`/`scopeCode`/`scoped`)
  — none exist in LXMF.

**Send and reply.** When a Reticulum source is a **Send a message** target:

- **A destination is required.** Give the recipient's LXMF hash in **DM to node #**, or use
  `{{ trigger.from }}` to reply to the sender. With no resolvable destination the step is a
  **recorded skip** — there is no channel to fall back to.
- **On channels is ignored** for a Reticulum source.
- **Reply to the triggering message** sets the outgoing LXMF `replyToHash` to the triggering
  message's hash, threading the reply natively.
- The step **fails** (not skips) when the Reticulum source is not connected or the send is
  rejected — the same failure semantics as a MeshCore send.

**Protocol-specific actions are skipped.** The Meshtastic/MeshCore-only actions — **Send a tapback**,
**Manage the node**, **Request data from a node**, **Device reboot**, and **Trace MeshCore paths on
a schedule** — have no Reticulum equivalent, so targeting a Reticulum source records a **skip** with
the reason rather than failing the run.

### Manage the node

Runs an admin/management operation on the subject node: **Favorite / Unfavorite**, **Ignore /
Unignore**, or **Delete**.

### Request data from a node

Asks a node to report data — the automation equivalent of the manual request buttons. Works on
**both Meshtastic and MeshCore** sources.

- **Request** — what to ask for: **Telemetry**, **Position (Meshtastic)**, **Traceroute / path**,
  **Node info exchange (Meshtastic)**, **Neighbor info**, or **Announce self (advert)**.
- **Telemetry type** — which metric set to ask for, when the request is **Telemetry**.
- **Advert reach (MeshCore)** — for **Announce self (advert)** on a MeshCore source: **Zero-hop** (nearby nodes only, the default for new actions) or **Flood** (whole mesh). Actions saved before this option existed flood. Automated floods run at most once per hour per source; a flood inside that hour is skipped and the step fails with the reason. See [MeshCore adverts](/features/meshcore#automated-flood-limit). Meshtastic ignores this option.
- **Via sources** — which radio(s) to send the request through. Leave empty to use the triggering
  source — but a source **is required** for source-less triggers (Schedule / System).
- **Target node** — node # (Meshtastic) or contact public key (MeshCore). Leave blank to target the
  triggering node. Not used for **Announce self**.
- **Channel #** *(advanced; Meshtastic only)* — which channel to send the request on (e.g. a private
  sensor channel); ignored by MeshCore.

### Trace MeshCore paths on a schedule

Traces to one or more MeshCore contacts, **each on its own interval**, and keeps the per-hop SNR. For example, trace to a hilltop repeater every 10 minutes and to a distant room server every 10 hours, in one automation.

| Field | Meaning |
|---|---|
| **Paths** | One row per contact: the contact's public key (64 hex characters), an optional name, the hop hash width, and how often to trace (minutes). |
| **Via MeshCore sources** | Which MeshCore companion sends the traces. A Schedule trigger has no source of its own, so pick one. |
| **Trace the return leg too** | Brings the trace back along the same route so both directions of each hop are measured. Doubles each trace's airtime. |

**How to set it up:** use a **Schedule** trigger that fires every minute (cron `* * * * *`). On each run the step traces only the paths that are due and leaves the rest alone. A run where nothing was due writes no entry in the Runs log, so the log shows the runs that did something.

**Limits** (each trace is a packet relayed hop by hop):

- A path runs **at most every 10 minutes**; the builder and the server both refuse a shorter interval.
- One source sends **at most 12 scheduled traces an hour**. Paths past that are skipped and wait. The Runs log says so once an hour while the source stays at the cap, not on every tick.
- Up to 20 paths per step.
- A path's last run and the hourly count are stored, so restarting MeshMonitor or saving the automation does not make every path fire again. A path that is new runs on the next tick.
- A trace that fails or gets no reply still counts as that path's run. Nothing is retried.

**Hop hash width.** A trace follows the contact's stored path, which is a list of 1- or 2-byte hashes. "As the contact's path" sends it as stored. Choosing 1 byte shortens a 2-byte path. Choosing 2 bytes widens a 1-byte path, which works only when every hop matches exactly one of your contacts; otherwise that trace is not sent and the run says why.

**Where the results go.** The SNR readings land in each contact's **Trace SNR history** (see [MeshCore: Trace SNR History](/features/meshcore#trace-snr-history)), marked as traces MeshMonitor sent. The contact needs a known path; one with no path is skipped.

MeshCore companion sources only. A **Test** (dry run) sends nothing and does not use up a path's interval.

### Send a notification (Apprise)

Dispatches an out-of-band notification through [Apprise](/features/notifications) with a `Title`,
`Body` (both token-interpolated), and a **Severity** (Info / Success / Warning / Failure). It
resolves the Apprise endpoint from the normal chain (per-source → global → `APPRISE_URL` → bundled
service), and you can optionally supply inline **Apprise URL(s)** to override the target.

### Run a script

Runs a script file from the server's **`$DATA_DIR/scripts`** folder (the same directory the Auto
Responder uses) when the automation fires.

- **Script** — picked from a dropdown of files in the scripts directory.
- **Arguments** *(optional)* — CLI arguments passed to the script after its file path. Supports
  `{{ var.x }}` and `{{ trigger.field }}` templates. The field is split into arguments first,
  then each template is filled in inside its own argument, so a value never adds or splits
  arguments: `--text {{ trigger.text }}` passes the whole message as one argument, quotes and
  spaces included. Splitting is shell-style: whitespace separates tokens, but a double-quoted phrase such as
  `--text "hello world"` stays one arg, and `\"` inside double quotes emits a literal
  double-quote. Single quotes preserve their contents verbatim. This is a splitter, not a shell:
  `$var`, backticks, `$(...)`, globs, and pipes are passed through unchanged. An unterminated
  quote fails the action cleanly, recorded as `invalid arguments` on the run log. The legacy
  `{IP}` / `{PORT}` tokens from Timer Triggers are **not** available here — use `{{ }}` templates.
- The trigger context is passed to the script as **`MM_*` environment variables**:
  `MM_TRIGGER_TYPE`, `MM_SOURCE_ID`, `MM_NODE_NUM`, `MM_TIMESTAMP`, and each trigger field as
  `MM_<UPPER_SNAKE_NAME>` (object values are JSON-stringified). Message-style aliases (`MESSAGE`,
  `FROM_NODE`, …) are provided for compatibility with existing scripts.
- **Store result in** *(optional)* — where the script's output goes. The output is the script's
  JSON stdout when it parses as JSON, otherwise its trimmed text.
  - **— do not store —** — the default.
  - **This run only** — keep it until this run ends, under a name you give it, and read it in later
    steps as `{{ steps.name.output }}`. No variable to define, nothing saved. See
    [Step results for this run](#step-results-for-this-run).
  - **A variable** — keep it after the run. Use a **`json`** typed variable and index into the
    result later with `{{ var.name.field }}` (see [Variables](#variables) and [Tokens](#tokens)).
- **Timeout (seconds)** *(advanced, optional)* — how long the script may run. Blank uses the script
  runner's default of 30 seconds.
- A non-zero exit code is recorded as an action error on the run. Path-traversal protection, the
  interpreter pick, and the execution timeout are reused from the existing script runner.
- **If the variable cannot take the result, the step fails.** That happens when the variable no
  longer exists, is a read-only constant, has a type the result does not fit (text into an
  `integer`), or is scoped to a node or source the event does not have. The script still ran; the
  run log and the Test panel show `script "…" ran, but its result was not stored in variable "…"`
  with the cause, and the run is marked failed. Later steps still run, as after any failed action.
  Before 4.17 this write failed without a word.

> The script itself does **not** send messages — store its output, then use a separate
> **Send a message** action to relay it.

### Summarize channels (AI) {#summarize-channels-ai}

Summarizes recent messages from one or more channels with an AI model, and keeps the summary for
later steps in the same run. It sends nothing over the mesh. Pair it with a **Schedule** trigger
and a **Notify** step to get, for example, a morning digest of overnight chat.

Set up the AI endpoint first, in **Global Settings → AI channel summaries** (admins only):

- **Base URL** — any OpenAI-compatible chat endpoint. Blank uses OpenAI
  (`https://api.openai.com/v1`). For a local model, use Ollama (`http://host.docker.internal:11434/v1`),
  LM Studio, or vLLM.
- **Model** — blank uses `gpt-4o-mini`.
- **API key** — blank for a local model that needs none. Only admins can read it back.

> **Privacy.** Each summary sends the chosen channels' messages, with sender names, to that
> endpoint. Use a local model if the messages must stay on your network.

Step fields:

- **Sources** and **Channels** — channels are matched by name on each source, as in
  **Send a message**. Meshtastic, MQTT and MeshCore channels work; Reticulum has no channels.

> **Permissions.** The summary can reach other people through a later step, so when you create,
> edit, import, duplicate, enable or **Run now** a rule, you must be able to read every channel it
> summarizes, on every chosen source. On Meshtastic and MQTT sources that means **Channel 0** read
> plus read on the channel itself; on MeshCore, read on the channel or **Node Details & DM**
> (`messages`) read. A channel name that does not exist on a source yet could match any channel
> there later, so it needs read on every channel of that source. Admins pass. Without the
> permission the request fails with `SUMMARIZE_CHANNEL_FORBIDDEN`, and the response lists each
> step, source and channel (`any` for a name that matched nothing).
- **Name the summary** — later steps read the summary as `{{ steps.NAME.output }}`. Defaults
  to `summary`.
- **Messages from** — **The last N hours** (default 24), or **Since this automation last ran**.
  "Since last ran" starts at the last *completed* run, so a failed request does not lose
  messages: the next run picks them up. The first run uses the hours.
- **Leave out automated messages** — on by default. Drops Meshtastic messages flagged as
  automated: auto-replies, bots, and MeshMonitor's own automations. MeshCore messages carry no
  such flag, so they are always included.
- **Skip when fewer than** — with fewer messages than this (default 1), no request is made and
  the run stops at this step, so the Notify step after it sends nothing. A scheduled run that
  skips writes no run-log row.
- **Extra instructions** *(advanced)* — added to the built-in prompt, e.g. "Use bullet points".
  Supports `{{ }}` tokens.
- **Summary length** *(advanced)* — asks the model to stay under this many characters. It is a
  request, not a cut.
- **Transcript limit** *(advanced)* — the most characters of chat sent to the model (default
  100,000, about 25k tokens). Past it, the oldest messages are left out. Lower it for a model
  with a small context window.

The run log records how many messages were summarized and the model, never the summary text. The
Test panel does not call the AI endpoint; give the step a sample output to try the steps after it.

Example — a daily digest at 08:00:

1. **Schedule** trigger, cron `0 8 * * *`.
2. **Summarize channels (AI)** — your source, channel `LongFast`, **Since this automation last
   ran**, named `summary`.
3. **Notify** — title `LongFast overnight`, body `{{ steps.summary.output }}`.

### Step results for this run

A step can hand its result to the steps after it without a variable. Set **Store result in** to
**This run only** and name the result. The name is yours: a lower-case letter, then lower-case
letters, digits or `_`, 32 characters at most, and unique within the automation.

| Token | Renders |
| --- | --- |
| `{{ steps.name.output }}` | What the script printed. JSON output renders as JSON |
| `{{ steps.name.output.a.b }}` | A dotted path into JSON output, array indexes included (`items.0.title`) |
| `{{ steps.name.ok }}` | `true` if the script ran, `false` if it failed. Empty if the step did not run |

Only **Run a script** can store a result this way for now.

**Worked example — a `/joke` responder.** No variable, and two people asking at once each get
their own joke.

1. **WHEN** *Message received*, **Text contains** `/joke`.
2. **THEN** *Run a script* — **Script** `joke.py`, **Store result in** *This run only*, name `joke`.
3. **THEN** *Send a message* — **Message** `{{ steps.joke.output }}`, with **Reply to the triggering
   message** ticked.

If `joke.py` prints `Why did the node cross the mesh?`, that line is the reply. If it prints
JSON such as `{"setup": "Knock knock", "by": "Bob"}`, use
`{{ steps.joke.output.setup }} — {{ steps.joke.output.by }}`. If the script fails or prints
nothing, the text renders empty and **nothing is sent** (below).

What to know:

- **It lasts one run.** Each run has its own results. Two runs of the same automation at the same
  moment never see each other's, and nothing is kept once the run ends. Use a variable when the
  value must outlive the run.
- **A step only sees results stored before it, on its own path.** A later step in the same rule
  can read it. A step in **another rule** cannot, even when that rule is listed first: rules run
  side by side. A **FINALLY** step can read a rule's result, but under **ANY**, **NONE** or
  **ALWAYS** that rule may not have run. The builder flags both: *always empty* (an error) when
  no step stores the name or that step does not run first, *may be empty* (a warning) when it
  runs first only some of the time. Neither stops a save.
- **Output is data, never a template.** `{{ … }}` text inside a script's output is sent as it is;
  it is not expanded. A script that echoes a mesh message cannot read your variables.
- **Size.** At most 64 KiB of one step's output is kept for the run. Longer output is cut and the
  step's run-log line says so. Cut JSON is kept as its text, so the whole-value token still
  renders but a dotted path into it is empty.
- **It is not logged.** The output is not written to run history or the live trace, and is not in
  the audit log. Only what you put in a message or notification leaves the run.
- **Not in Apprise URLs or waypoint keys.** Those fields take `{{ var.* }}` only, so a script's
  output (which can echo a mesh message) cannot pick where a notification goes.
- **Names, not positions.** References use the name you gave, so adding, removing or reordering
  steps does not break them. Export, import and duplicate keep the name.

### The empty-send rule

An action that would send **nothing** sends nothing. This holds for every automation, whether or
not it uses step results:

| Action | Held back when |
| --- | --- |
| **Send a message** (channel or DM, Meshtastic or MeshCore, every selected source and channel) | the text renders empty or to white space only |
| **Send a tapback** | the emoji is blank |
| **Send a notification** | the title **and** the body both render empty. A title with no body still goes |

The step is logged as *skipped* with the reason — in the run log, the live trace and the Test
panel — and the run still counts as completed. On MeshCore, a reply whose body is empty is held
back too, rather than sent as a bare `@[Name]:` mention.

The rule only ever removes a transmission. It adds no packets and changes no cooldown, rate limit
or self-origin check. **Broadcast a waypoint** and **Request data** are not covered: neither has a
message body, and a waypoint with no name is still a position worth sending.

### Airtime cutoff {#airtime-cutoff}

Engine rules honor the source's [Cutoff Airtime Utilization Threshold](/features/automation#airtime-cutoff),
the same verdict that pauses the built-in automations. While a Meshtastic source's Channel
Utilization is over its threshold (default `30%`), these actions send nothing on that source:

| Held back | Never held back (they send nothing on the mesh) |
| --- | --- |
| **Send a message**, **Send a tapback**, **Request data** (every op), **Broadcast a waypoint**, **Reboot the node** with a remote target. **Trace MeshCore paths on a schedule** checks too, but runs only on MeshCore, which has no reading, so it is never held back today | **Reboot the node** (local), **Manage the node**, **Send a notification**, **Run a script**, **Enable or disable an automation**, **Turn forwarding on or off**, **Pause**, **Do nothing**, **Set a variable** |

How it behaves:

- **Per target.** Each selected source is checked on its own, so a busy source holds back its send
  while a quiet one still sends. The run log then says *partly sent* and names the held-back sources.
- **The run goes on.** A held-back step is logged as *paused: airtime over cutoff* with the reading
  and the threshold, the later steps still run, and the run counts as completed.
- **Cooldown and rate limit are given back** when every step that counts was held back (*Do nothing*
  and *Pause* don't count either way). The rule can then fire again as soon as the channel clears,
  instead of waiting out a window in which it sent nothing. A run that did anything else (a
  notification, a script, a send on another source) keeps its stamp.
- **A held-back send is dropped, not queued.** Nothing replays it when the channel clears; the next
  event that fires the rule sends. Triggers that fire once per change (a geofence crossing, *left
  home*, a stale or declining-battery alert) have already moved on, so that alert is not sent again.
  A bridge rule that relays onto a busy Meshtastic source drops those relays the same way.
- **Set a variable** steps still run on every held-back run.
- **Run log stays short.** While every send of a rule is held back, the run log stores at most one
  row per rule every 10 minutes. The live trace still shows every run.
- **Run now ignores the cutoff.** You asked for the send, so it goes, and the run log adds an
  *airtime cutoff ignored (Run now)* line with the reading.
- **Test panel** shows *would be skipped now: airtime X% > Y%* and still shows the text that would
  be sent.
- **Only Meshtastic sources have a reading.** MeshCore, Reticulum and MQTT sources are never held
  back. A Meshtastic source with no reading yet is not held back either.
- **No per-rule opt-out.** Set the source's threshold to `0` to turn the cutoff off for that source.

A held-back **Broadcast a waypoint** does not use up its 30-minute floor, and a held-back scheduled
trace path stays due, so each goes out on the next run after the channel clears.

The empty-send rule and the protocol skips (for example a tapback on Reticulum) are checked first; the
cutoff is only asked about a send that would otherwise go out.

### Enable or disable an automation

In JSON mode, this action has the type `action.setAutomationEnabled`.

Turns another automation, or this one, on or off. It does the same thing as the enable switch on
the Automation Engine page, with no script, API token, or `curl` call. It sends nothing on the mesh.

- **Automation** — pick one from the list (shown by name, saved by id). Choose **Enter an id or
  template** to type an id instead, such as `{{ var.targetAutomation }}`.
- **Change** — **Set to** forces the state you pick in **New state** (**Enabled** or
  **Disabled**). **Toggle** flips whatever state the automation is in now.
- **New state** — shown for **Set to** only. In JSON mode, `enabled` also takes `true` / `false`,
  the strings `"true"` / `"false"`, or a `{{ }}` template that resolves to one of them.

What happens when it runs:

- The engine saves the new state and reloads its rules, as the enable and disable buttons do. If
  the automation already has that state, the engine writes nothing and skips the reload.
- An id that matches no automation fails the step with `no automation with id "…"` in the run
  log. The rest of the run still goes ahead, as it does for any failed action.
- The run log shows the target's id, name, mode, new state and old state on the step.
- **An automation that disables itself stops there.** Its later actions do not run, and the run
  log ends with a **run stopped** step that says why. Use this for a one-shot rule: do the work
  first, then disable itself as the last action.
- A rule this action disables will not fire for the event that is being handled, even if it
  listens for the same trigger and was due to run next.
- The [Test panel](/features/automation-engine#testing-dry-run) reports what would change, and fails an unknown id, but never
  changes any automation.

Common patterns:

- **Kill switch** — a Message trigger that matches `!quiet`, a condition that checks the sender
  is your admin node, then **Set to Disabled** on a noisy rule.
- **Time window** — a Schedule at `0 22 * * *` sets a chatty rule to **Disabled**, and a second
  Schedule at `0 7 * * *` sets it back to **Enabled**.
- **One-shot** — a rule that sends its reply, then disables itself.

### Turn forwarding on or off

In JSON mode, this action has the type `action.setSourceForwardingEnabled`.

Flips the [Forwarding](/features/automation-messages#forwarding) master switch of one source. Off stops
every forwarding rule on that source. On lets each rule follow its own checkbox again. The action
sends nothing on the mesh and does not reset the forwarding rate limit.

- **Source** — one Meshtastic or MeshCore source. It must be picked from the list. A `{{ }}`
  template is rejected, because the permission check below needs to know the source.
- **Change** — **Set to** forces the state in **New state** (**On** or **Off**). **Toggle** flips
  whatever state the source is in now.
- **New state** — shown for **Set to** only. In JSON mode, `enabled` also takes `true` / `false`,
  the strings `"true"` / `"false"`, or a `{{ }}` template that resolves to one of them.

**Permission.** Automations run as the system, so the check happens when you save. To create,
edit, import or duplicate an automation that holds this action, you need the per-source
**Automation** write permission on every source it targets, as well as the Automations
permission. Admins pass. Without it the save fails with `FORWARDING_SOURCE_FORBIDDEN`.

What happens when it runs:

- The new state is saved for that source and takes effect on the next incoming message. If the
  source already has that state, nothing is written.
- An id that matches no source fails the step with `no source with id "…"` in the run log.
- The run log shows the source's id, name, mode, new state and old state on the step.
- The [Test panel](/features/automation-engine#testing-dry-run) reports what would change but never changes the switch.

A common pattern is a time window: a Schedule at `0 22 * * *` sets a source to **Off**, and a
second Schedule at `0 7 * * *` sets it back to **On**.

::: warning Chatty triggers
On a Message trigger this action can flip the switch on every matching message. It sends nothing
itself, but give such a rule a cooldown, and do not let anyone who can message the node turn your
forwarding back on.
:::

> Take care with ids built from mesh input. With `{{ trigger.text }}` as the id, anyone who can
> message the node can switch your automations on and off. Pick the automation from the list, or
> gate the rule on the sender first.

Loop safety: turning an automation on or off raises no event, so no trigger can fire from it.
Rule A that toggles rule B can't set off rule B, and two rules can't toggle each other in a loop
through this action alone. The trigger's own cooldown and rate limit still apply.

### Broadcast a waypoint

In JSON mode, this action has the type `action.broadcastWaypoint`.

Creates a Meshtastic waypoint, keeps it up to date, and broadcasts it with the hop limit you
choose. Use it to publish a value that changes, such as a border wait time from a script, to a
bounded area of the mesh. Meshtastic only.

- **Send via source** — the Meshtastic radio that owns and sends the waypoint.
- **Waypoint key** — names the waypoint within this automation. Each run updates the same
  waypoint instead of making a new one, across runs and restarts. Use one key per waypoint. It
  takes `{{ var.* }}` templates only, so a mesh message can't create waypoints.
- **Latitude**, **Longitude**, **Name**, **Description**, **Expires after (hours)** — take
  `{{ }}` templates, so a [Run a script](#run-a-script) step with a result variable can fill
  them, for example `{{ var.wait.lat }}`. The name is cut to 29 bytes and the description to 99,
  the firmware limits.
- **Icon** — an emoji. **Channel #** — the device slot, 0-7.
- **Hop limit** — blank or **Inherit** uses the node's configured hop limit. A value is capped at
  that limit, so it can only shorten reach.
- **Only send when changed** — skip the send when the name, description, position, icon, expiry,
  channel and hop limit match what was last sent. Off by default: every allowed run sends.

What happens when it runs:

- The waypoint row is always updated, so the map shows the new values at once.
- **A waypoint goes out at most once per 30 minutes.** A run inside that window updates the
  waypoint and records a skip (`MIN_INTERVAL`) in the run log. The time of the last send is
  stored with the waypoint, so saving the automation or restarting MeshMonitor does not reset it.
- A change held back by the 30-minute limit still goes out on the next allowed run, even with
  **Only send when changed** on.
- A TX-disabled source records a skip, as **Send a message** does.
- The trigger's cooldown and rate limit still apply on top.

Airtime: every node within the hop limit rebroadcasts the waypoint. On a 30-node mesh at 3 hops
one send is about 30 transmissions, around 30 seconds of channel time at LongFast. At the
30-minute limit that is under 2 % of the channel per waypoint. Hop limit 0 is one transmission.

### Reboot the node

Reboots the physical device, for example to restart a flaky BLE bridge or MQTT proxy each night.

- **Reboot which node(s)** — the connected node(s) to reboot. Leave none to use the source that
  triggered the automation. A source is required for Schedule and System triggers. MQTT sources
  have no device and are left out.
- **Remote target node #** *(advanced; Meshtastic only)* — blank reboots the connected node. A
  node number or hex id (`!3ca956de`) reboots that remote node over the mesh by remote admin, so
  the target must have granted admin access. On a MeshCore source a remote target is skipped.
- **Reboot delay (seconds)** *(advanced; Meshtastic only)* — how long the device waits before it
  reboots. Default 10.

A reboot shows up as an uptime reset, so **A node reboots unexpectedly** fires for it like for any
other reboot.

### Set a variable / flag

Writes a **dynamic** [variable](#variables): **Set to value**, **Increment by**, **Raise flag**, or
**Clear / lower flag**. Read-only constants can't be written here.

### Do nothing

A no-op action. Use it so a rule contributes only its true/false outcome to a FINALLY combine step
without performing any action of its own.

### Pause

Waits a number of seconds (0–300) before the next action in the branch runs — a bounded, in-process
delay that serializes naturally with the sequential action executor, so later actions in the same
branch wait for it. Use it to space out a sequence, e.g. `Message trigger → Pause → Send a message`
to let a repeater finish transmitting before replying. The pause only lasts for this run and is not
durable across a restart; the dry-run [simulator](/features/automation-engine#testing-dry-run) resolves it instantly instead of
actually waiting.

## Variables

Variables are a separate, first-class management area on the Automation Engine page. A variable is
referenced everywhere as `{{ var.name }}` and participates in conditions, actions, and text
interpolation.

**Two roles** (a single `readonly` flag):

- **Constant** (`readonly`) — you set the value directly in the Variables UI (e.g.
  `lowBatteryThreshold = 20`). Automations may read it but never write it. This is the
  "thresholds / config" case.
- **Dynamic** — managed by automations at runtime via **Set a variable / flag** (flags, counters,
  last-seen values).

**Types:** `string`, `integer`, `float`, `boolean`, `flag`, and `json`.

- A **`flag`** is a boolean that **auto-clears after a configured duration**. It's the anti-spam
  primitive: *"have I already welcomed this node in the last 24 h?"* — raise the flag when you act,
  and a `Variable check` that the flag is **not** set gates the next run. Expiry is evaluated at
  read time, so it survives restarts.
- A **`json`** variable holds structured data — typically the captured output of a **Run a script**
  action — and is indexed with nested access (below).

**Scopes** decide what the value is keyed by:

| Scope | One value per… |
| --- | --- |
| `global` | the whole instance |
| `source` | source connection |
| `node` | physical node (shared across sources) |
| `sourceNode` | a (source, node) pair |

For scoped variables the key is resolved from the trigger context automatically — `node` /
`sourceNode` bind to the trigger's **subject node**, `source` / `sourceNode` to the trigger's
source. Schedule and system triggers have no subject node, so a node-scoped variable there needs an
explicit reference.

**MeshCore nodes.** MeshCore has no node number, so a `node` / `sourceNode` variable keys off the
node's **public key** instead: the sender of a MeshCore DM or room post, or the node of a MeshCore
*Node discovered / updated / silent / recovered* event. (Before 4.17 such a variable never saved on
a MeshCore trigger.) A MeshCore **channel** post has no sender key — every poster shares the
channel slot — so a node-scoped variable has nothing to key on there, and writing one fails the
step with `missing scope context`. Meshtastic values are untouched, and a MeshCore key can never
match a Meshtastic node number.

When you only need a value for the rest of the run, skip the variable: see
[Step results for this run](#step-results-for-this-run).

**Nested access:** for `json` variables (and any object value), index into fields with
`{{ var.name.a.b }}`. Referencing the whole variable renders it as JSON. Variable **names must be
dot-free identifiers** so the `name.path` split is unambiguous.

## Tokens

Text fields that support substitution (message body, DM-to, notification title/body, condition
values, the set-variable value) accept **double-brace tokens**:

| Token | Resolves to |
| --- | --- |
| `{{ trigger.* }}` | A field from the current trigger (e.g. `{{ trigger.text }}`, `{{ trigger.fromId }}`, `{{ trigger.hops }}`, `{{ trigger.value }}`, `{{ trigger.latestVersion }}`). The available fields depend on the trigger type |
| `{{ trigger.hopEmoji }}` | The message trigger's hop count as an emoji — `*️⃣` direct, `1️⃣`–`7️⃣` (`7️⃣` = 7 or more), or `#️⃣` when the message came in through an MQTT source. The source's **0-hop tapback** and **MQTT tapback** settings (Auto Acknowledge) replace `*️⃣` and `#️⃣`. Same mapping as the tapback's hop-count mode above. Blank when the hop count is unknown |
| `{{ trigger.viaMqttSource }}` | `true` when the message came in through an MQTT Bridge / MQTT Broker source rather than over RF — the `#️⃣` case. Distinct from `viaMqtt`, which is the packet's own relay flag |
| `{{ trigger.sourceId }}` / `{{ trigger.timestamp }}` | Available for every trigger; `timestamp` renders as a local date/time |
| `{{ var.name }}` | A user-defined variable; `{{ var.name.field }}` for nested `json` access |
| `{{ steps.name.output }}` / `{{ steps.name.ok }}` | The result a **Run a script** step stored for this run, and whether it ran; `{{ steps.name.output.field }}` for nested JSON. See [Step results for this run](#step-results-for-this-run) |
| `{{ NOW }}` | The current time, rendered as a local `YYYY-MM-DD HH:mm:ss` |

### Universal message tokens (Meshtastic + MeshCore) {#universal-message-tokens}

A **message** trigger (`trigger.message`) fires on both protocols, so these tokens are **standardized**
to mean the same thing on each — use them and your automation is portable:

| Token | Meshtastic | MeshCore |
| --- | --- | --- |
| `{{ trigger.senderLabel }}` | Node long/short name, else `!hex` id | Parsed sender name, else channel name, else pubkey/`channel-<idx>` |
| `{{ trigger.fromName }}` | Node long name → short name → id | Parsed sender name (from the `Name:` body prefix / resolved contact) |
| `{{ trigger.channelName }}` | Channel name (empty on a DM) | Channel name (empty on a DM / room post) |
| `{{ trigger.isDM }}` / `{{ trigger.isChannel }}` | Direct message / channel broadcast | Direct message / channel post |
| `{{ trigger.protocol }}` | `meshtastic` | `meshcore` |
| `{{ trigger.protocolShort }}` | `MT` | `MC` |

`{{ trigger.protocolShort }}` is the compact form of `{{ trigger.protocol }}` — sized for a short
tag prefix rather than a full sentence. Compose it with `{{ trigger.fromName }}` for a "who, and
which mesh" tag on a relayed message:

```
{{ trigger.protocolShort }}@{{ trigger.fromName }}: {{ trigger.text }}
```

renders as `MT@Alice: hello`. This is exactly the pattern the [MT↔MC Bridge
template](/features/automation-engine#template-gallery) uses — see [Recipe — Meshtastic ↔ MeshCore
bridge](/features/automation-engine-recipes#recipe-mt-mc-bridge).

`{{ trigger.senderLabel }}` is the **"just works" label for addressing a reply** — it always resolves
to something usable. Prefer it (or `{{ trigger.fromName }}`) over the **raw identity** tokens:

- `{{ trigger.from }}` / `{{ trigger.fromId }}` are **raw identity**: on Meshtastic the node number /
  `!hex` id; on MeshCore the sender's full 64-hex public key — or, for a channel message (which carries no
  per-sender key on the wire), the synthetic `channel-<idx>` slot key, **not** a sender identity.
  A MeshCore DM carries only a 12-hex key prefix on the wire; MeshMonitor swaps in the full key from
  the contact list. A DM from a sender that is not in the contact list keeps the 12-hex prefix, so a
  full-key **is one of** list will not match it until the contact is known.

### MeshCore route: `{{ trigger.route }}` and `{{ trigger.routeNames }}` {#meshcore-route}

On a MeshCore **message** trigger these show the relays the message came through, not only how many
(`{{ trigger.hops }}`). They read like Auto-Acknowledge's `{ROUTE}` and `{ROUTE_NAMES}`:

| Token | Example |
| --- | --- |
| `{{ trigger.route }}` | `a3→7f` |
| `{{ trigger.routeNames }}` | `Hilltop→7f` |

- Both show `direct` for a message heard with 0 hops, and are **empty** when the route is unknown
  (`{ROUTE}` shows `—` there). Room posts carry no route. Both are empty on Meshtastic and Reticulum.
- A relay MeshMonitor does not know stays as its hash. When several relays share a hash, the name is
  a best guess, as for [`{ROUTE_NAMES}`](/features/meshcore#route-tokens).
- A long route uses a lot of a MeshCore message. `route` is the shorter of the two.
- A **Run a script** step gets them as `MM_ROUTE` and `MM_ROUTE_NAMES`.

### MeshCore packet hash — `{{ trigger.packetHash }}`

On a MeshCore **message** trigger, `{{ trigger.packetHash }}` is the MeshCore **packet hash** of the
frame the message arrived in: 16 uppercase hex characters (e.g. `3A24AED15A9CB70A`), computed the
same way as the MeshCore firmware and the reference packet-capture tool. MeshCore analyzers key
packets on it, so it links a received message to its packet page:

```
https://map.meshcore.com.hr/#/packets/{{ trigger.packetHash }}
```

That map looks packets up without regard to case, so the uppercase hash works as-is.

- **MeshCore only.** Empty on Meshtastic (use `{{ trigger.packetId }}` there).
- **Channel messages:** exact. MeshMonitor decrypts the raw frame with the channel's key and only
  takes the hash when the frame decrypts to this exact message. Messages from an MQTT-ingested
  MeshCore source are exact too — the hash comes from the raw bytes on the wire.
- **Direct messages:** **best-effort.** A DM is encrypted with the sender's key, which the companion
  never hands out, so MeshMonitor matches the frame by the sender's 1-byte hash and the hop count.
  Two DMs from senders sharing that byte, in the same second or two, could swap hashes.
- **Empty** when the raw frame couldn't be matched: room-server posts, messages the device
  queued while MeshMonitor was disconnected (they arrive with no raw frame), channel frames that
  didn't verify, and our own outbound messages.

### Node discovered and updated

**A new node is discovered** fires once, the first time a source hears a node **live** and has no
row for it. It fires *instead of* **A node is updated** for that packet, never both. There is no
permanent memory: delete a node and hear it again, and it is discovered again.

Device syncs never count, so a reconnect does not fire it for every node:

- **Meshtastic.** The NodeDB the radio sends on connect is stored silently. Firmware 2.8 also
  replays cached positions to the client on reconnect and about once an hour; those keep their
  original receive time, so anything received more than 2 minutes ago does not count.
- **MeshCore.** The contact list loaded on connect (from the database and the companion) is stored
  silently, as are adverts that arrive while it loads. After that, a live advert from an unknown
  key, or a reply to a **Discover** sweep, is a discovery. When the first advert carries no name,
  the trigger waits until the name arrives, so `{{ trigger.name }}` is set.

On MeshCore, **A node is updated** fires only when the name, position, node type, or path changes.
A re-advert that changes nothing does not fire it. `{{ trigger.changed }}` lists the fields:
`name`, `latitude`, `longitude`, `advType`, `outPath`, `pathLen`.

MeshCore nodes have no node number, so `{{ node.* }}` is empty for them. Use the `trigger.*` tokens
below instead. Cooldowns keyed per node use the public key.

### Node triggers — MeshCore node details

Both node triggers carry these on a MeshCore source. All are empty on Meshtastic, where the
`{{ node.* }}` tokens do the same job.

| Token | Value |
|-------|-------|
| `{{ trigger.publicKey }}` | The node's public key. |
| `{{ trigger.name }}` | The node's name. |
| `{{ trigger.roleName }}` | `Companion`, `Repeater`, `Room Server` or `Sensor`. Empty when the node type is unknown. |
| `{{ trigger.hops }}` | How many repeaters the advert that caused the event passed through. `0` means the source heard it direct. |
| `{{ trigger.routeHops }}` | Hop count of the route this source has stored for the node, the one it would send on. Empty when no route is stored (sends flood). |
| `{{ trigger.lastHeard }}` | When this source last heard the node, in epoch milliseconds — the same unit as on **Node silent**. |
| `{{ trigger.ageMinutes }}` | Whole minutes since this source last heard the node. `0` means just now. Empty when the last-heard time is unknown. |

**`hops` and `routeHops` are different numbers.** `hops` describes one received advert: the path
that packet took to reach you. `routeHops` describes the stored route for sending to the node, which
is learned separately and can be shorter, longer, or missing. MeshMonitor never fills one from the
other.

`{{ trigger.hops }}` is **empty** whenever no advert caused the event: a path change, a reply to a
**Discover** sweep, or a contact re-read. It follows the same rule as `{{ trigger.packetHash }}`
below, and comes from the same raw frame. If that frame is missing, the token is empty.

**MeshCore has no short name.** There is no `{{ trigger.shortName }}`, and `{{ node.shortName }}` is
empty on MeshCore. A template that uses either renders an empty string there; it does not fail. Use
`{{ trigger.name }}`.

**Use `ageMinutes` for "Last heard" text, not `lastHeard`.** `{{ trigger.lastHeard }}` is a raw
timestamp for scripts and webhooks; in a message it prints a 13-digit number.
`{{ trigger.ageMinutes }}` is the MeshCore match for `{{ node.ageMinutes }}` on Meshtastic and uses
the same rounding: nearest minute, never below `0`. A node heard for the first time reads `0`.

`roleName`, `name`, `hops`, `routeHops` and `ageMinutes` are also offered as fields in **Number
comparison** and **Text comparison** conditions, for example "only notify when `roleName` equals
`Repeater`". A number condition on an empty `hops`, `routeHops` or `ageMinutes` is false.

Example notification body:

```text
New {{ trigger.roleName }}: {{ trigger.name }} ({{ trigger.hops }} hops)
Last heard: {{ trigger.ageMinutes }} m
https://map.meshcore.com.hr/#/packets/{{ trigger.packetHash }}
```

### Node triggers — originating packet

Both node triggers expose the packet that caused the event:

| Token | Protocol | Value |
|-------|----------|-------|
| `{{ trigger.packetId }}` | Meshtastic | Id of the received packet that caused the event, as an unsigned 32-bit number. |
| `{{ trigger.packetHash }}` | MeshCore | Hash of the advert that caused the event, in the same 16-hex format as on the message trigger. Use it to link to `https://map.meshcore.com.hr/#/packets/{{ trigger.packetHash }}`. |

Each token is **empty** on the other protocol, and empty whenever no single packet caused the event:
device syncs, manual edits, merges, and other bookkeeping updates. On MeshCore, path changes and
**Discover** replies are not adverts, so `{{ trigger.packetHash }}` is empty for them too.
MeshMonitor never fills these from an earlier packet.

`{{ trigger.packetHash }}` comes from the raw frame the companion logs just before it reports the
advert. If that frame is missing, the token is empty.

### In-builder validation

Token-bearing fields render with live highlighting so typos surface immediately:

- A **recognized** token is shown **blue**.
- An **unrecognized** token (a typo like `{{ trigger.lastestVersion }}`, or an unknown variable) is
  shown **red with a wavy underline**, and is also listed inline below the field
  ("Unrecognized token(s): … — check for typos").

Recognition is built from the trigger's token set plus your known variable names. It's a
**non-blocking hint** — it won't stop you saving, so a valid-but-unenumerated token is never
falsely rejected.

`{{ steps.* }}` tokens are checked against the steps that run **before** the field's own step:
*always empty* (red) when no step stores that name or it does not run first, *may be empty*
(amber) when it runs first on only some paths — see
[Step results for this run](#step-results-for-this-run).

### Substitutions help drawer

A **`?`** button at the top of the builder opens a docked, non-modal **Substitutions** sidebar that
stays open while you edit. It lists every `{{ trigger.* }}` token for the current trigger type (and
the rest), plus `{{ var.* }}`, the `{{ steps.* }}` results this automation's steps store, and
`{{ NOW }}`, so you can author tokens without leaving the field.

</div>
