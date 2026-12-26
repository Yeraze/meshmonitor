# Analysis & Reports

The **Analysis & Reports** workspace is a global, cross-source analytics page that runs analytical reports against the telemetry, position, and routing data MeshMonitor has collected from every source you can read. It lives at `/reports` and is linked from the bottom of the dashboard sidebar (right under *Map Analysis*).

Three reports are currently bundled with the workspace: **Solar Monitoring Analysis**, **NodeInfo Enrichment**, and **ok_to_mqtt Violations** — see below. The card-grid landing page is designed to host additional reports over time without changing the routing or navigation surface.

A fourth report, **[Mesh Issues Analysis](./mesh-issues)**, lives alongside these but is documented on its own page rather than below — it's a scheduled, passive health report (zero packets sent) covering routing, RF adjacency, and node-flag problems, with its own settings section in Global Settings rather than an on-page run control.

A fifth report, **[Coverage Report](./coverage-report)**, also lives alongside these on its own page — a passive, measured coverage map built from position packets your Meshtastic radios, MeshCore radios, and opt-in MQTT gateways already received, with filters over time range, sender, receiver, hops, and signal metric, and its own retention setting in Settings rather than an on-page run control.

A sixth report, **[Traceroute Explorer](./traceroute-explorer)**, lists every stored traceroute across your sources on a linked map and table, with filters for result, transport, node and hop count. It is read-only and sends no packets.

## Solar Monitoring Analysis

Identifies solar-powered nodes by analyzing battery and voltage telemetry over a configurable lookback window and looking for the characteristic morning-low → afternoon-peak charging curve, followed by overnight discharge.

### What gets analyzed

For every node in your permitted sources, the report scans the following telemetry types over the lookback window:

- `batteryLevel` (preferred when ≥ 3 readings/day are present)
- `voltage`
- `ch1Voltage`, `ch2Voltage`, `ch3Voltage` (INA voltage channels)

A daily pattern is recorded when the metric shows:

- A morning low (06:00–10:00 UTC) and an afternoon peak (12:00–18:00 UTC)
- Sufficient daily variance (≥ 10% for battery, ≥ 0.3 V for voltage) **or** a "high-efficiency" candidate that stays above 90% / 4.1 V with smaller swings
- A peak hour between 10:00 and 18:00 UTC and a sunrise hour ≤ 12:00 UTC

A node becomes a **solar candidate** when at least 50% of its analyzed days show a pattern (33% for high-efficiency candidates that consistently stay above 98%).

### Manual classification

Detection needs a visible charge and discharge cycle. A node whose panel and battery bank far outsize its load can sit near full all day and never show one, so it is never detected. You can tell MeshMonitor what you already know:

- **Mark as solar** — in the **Manual solar classification** panel, pick a node and click **Mark as solar**. The node appears in the report with a **Marked solar** tag even if detection found nothing. Its score then reads `0` and its patterns are empty, because your flag is the only evidence; its battery or voltage chart still renders. A marked node with no telemetry in the window is listed with an empty chart, so you can see the flag took effect.
- **Not a solar node** — expand a detected node's card and click **Not a solar node**. It drops out of the report and the forecast.
- **Use auto-detection** — every classified node is listed in the panel. Clear one to hand the node back to detection.

The picker offers only nodes that reported battery or voltage telemetry in the lookback window, since those are the only ones a flag can chart.

A classification belongs to the **physical node**, not to a source: a node marked solar is solar on every source that hears it. Changing a classification needs the **Settings: write** permission. Viewers without it still see the classifications for nodes on sources they can read.

### Running the report

1. Open the dashboard, click **Analysis & Reports** in the sidebar.
2. Click the **Solar Monitoring Analysis** card.
3. Set the **Lookback (days)** between `1` and `90` (default `7`) and click **Run analysis**.
4. *(Optional)* Click **Run forecast** to project battery state across the next few days from the Open-Meteo sunlight forecast at each node's location.

The summary row shows the lookback window, total nodes analyzed, solar nodes detected, average charging hours per day, average overnight discharge hours per day, and how many solar nodes have sunlight data.

### Per-node card

Each detected node renders an expandable card with:

- **Solar score** (% of analyzed days that showed a clear pattern)
- **Average charge / discharge rates** (per hour)
- **Detected metrics** (`battery`, `voltage`, INA channel names)
- **Insufficient solar warning** when projected daily charging cannot keep up with overnight discharge
- A **Recharts** time-series chart showing:
    - Battery / voltage line
    - Sunlight area overlay (W/m², right axis): the hourly Open-Meteo sunlight at the node's own grid cell, when Solar Monitoring is on and you can see the node's position
    - Reference levels: green at 100% / 4.2 V (full), yellow at 50% / 3.7 V (nominal), red at 20% / 3.3 V (low)
    - **Forecast simulation** as a mauve dashed extension when *Run forecast* has been triggered
- A **sunlight forecast** table once *Run forecast* has run: each forecast day's insolation (Wh/m²) against the node's own recent average, flagged **Low** under 75%
- A **Recent daily patterns** table (date, sunrise / peak / sunset times and values, rise, fall, charge rate /h, discharge rate /h)

### Forecast simulation

The forecast runs per node. For each solar node it sums the hourly sunlight at the node's grid cell into a daily insolation (Wh/m²), and compares each forecast day (today and later; Open-Meteo stores two forecast days) with the average of that cell's stored past days. A node needs at least 3 full past days of sunlight data; nodes with less, or whose position you cannot see, are counted but not forecast. Each day is flagged **Low** below 75% of the node's average. The report then simulates the node's battery across those days with its measured charge and discharge rates:

- **Sunrise** point: battery after the overnight discharge
- **Peak** point: battery after the daylight charge (modulated by `forecast_factor = forecast_wh_m2 / avg_historical_daily_wh_m2`, clamped 0–1.5)
- **Sunset** point: battery after a small afternoon drain

Nodes whose simulated minimum drops below `50%` (battery) or `3.5 V` (voltage) are listed as **Nodes predicted at risk** so operators can intervene before they go offline.

Solar Monitoring must be on in **Global Settings → Solar Monitoring**, and a few days of sunlight must be stored, before the forecast has data. See the [Solar Monitoring guide](./solar-monitoring) for set-up details.

## NodeInfo Enrichment

Scans every node visible on more than one source for blank NodeInfo fields — Long Name, Short Name, Hardware Model, Role, MAC Address, Public Key, Firmware — that another source's record for the same physical node can fill, and lets you copy the missing data across sources. It generalizes the per-node "Copy NodeInfo" dialog (available from the node detail panel) into a batch view spanning every source you can read.

### What gets analyzed

For every node seen on two or more of your permitted sources, the report checks the fields above for blanks. Each row in the report table is one **(node, target source)** pair — a specific source's record for a specific node that is missing at least one field — and lists:

- The **fillable fields** for that row (only the ones actually blank on the target and present on the donor)
- The **donor source**: whichever other source holds the most complete record for that node. Completeness is ranked by number of non-blank fields, with the most recently updated record winning ties.

### Running the report

1. Open the dashboard, click **Analysis & Reports** in the sidebar.
2. Click the **NodeInfo Enrichment** card.
3. Review the summary tiles — **Nodes**, **Targets**, **Fillable fields** — above the table.
4. Click anywhere on a row to preview the copy in the standard **Copy NodeInfo** dialog: the row's donor source is preselected, its fillable fields are pre-checked, and the current vs. incoming value of every field is shown side by side. You can adjust the field selection or switch donors before confirming — note that unlike the row's Fix button, fields you check by hand in the dialog may overwrite existing values.
5. Click **Fix** on a row to apply just that (node, target source) pair, or **Fix All** to apply every row currently listed.
6. Click **Refresh** to re-run the analysis, e.g. after applying fixes or after new NodeInfo has arrived over the mesh.

### Applying fixes

Applying a row is **fill-blanks-only**: it writes only the fields that are currently empty on the target source's record and never overwrites a field that already has a value — even if the analysis backing the row has gone stale since the page loaded. This makes Fix and Fix All safe to click at any time.

An **Also push to device NodeDB** toggle (default off) sits above the table. When enabled, each node that gets enriched also receives the same NodeInfo-exchange nudge as the manual Copy NodeInfo dialog's push option (`sendNodeInfoRequest` on the node's channel). This generates mesh traffic, so leave it off if you only want to update MeshMonitor's own database. Fix All paces these requests the same way a scheduled Auto-Enrichment run does: at most 25 go out now, 30 seconds apart. When Auto-Enrichment is enabled with its push on, the rest wait in the Auto-Enrichment queue (capped at 1,000 entries, oldest dropped first) for later runs. Otherwise nothing would ever send them, so they are not queued and not sent; their fields are still copied. The result message says how many are going out now, how many are queued, how many were not sent, and how many queued requests were dropped to stay under the queue limit.

Because a row reflects only its single best donor, fixing it can uncover further blanks: if that donor didn't have every missing field, the row disappears but the node may resurface with a different (partial) donor on the next analysis. Click **Refresh** (or re-run the report) until the table drains to fully converge a node across all sources.

### Scheduled runs (Auto-Enrichment)

To run **Fix All** on a schedule, use **Settings → Auto-Enrichment**. It is off by default. Pick one of two schedules:

- **Fixed interval**: run every N hours. MeshMonitor floors any interval at 1 hour.
- **Cron expression**: run on a cron expression. MeshMonitor rejects an expression that can fire more often than once an hour.

A scheduled run applies rows the same way as **Fix All**, so it fills blanks only and never overwrites a value. If you turn on **Also push corrections to the device NodeDB**, each run sends at most 25 NodeInfo requests, 30 seconds apart. Extra nodes wait for the next run. Use **Run now** to start a run by hand.

MeshMonitor stores the time of the last run in its database. A restart or a settings save does not start a run early.

## ok_to_mqtt Violations

Reviews `ok_to_mqtt` violation history across every MQTT source you can read, so you can find
which gateways on your mesh are relaying opted-out traffic without needing to enable the [MQTT
Packet Monitor](./packet-monitor#mqtt-sources) on any of them. See [`ok_to_mqtt` violation
detection](./packet-monitor#ok-to-mqtt-violation-detection) for what the bit means and why a
violation is almost always a gateway misconfiguration, not malicious intent.

This report is **cross-source**: a single run scans every MQTT source you have permission to
read and aggregates the results into one gateway list. Because a scan spans multiple sources, it
does not run automatically — pick a window and click **Run report**.

### What gets analyzed

The report distinguishes two kinds of evidence, with different time horizons, and is explicit
about which one you're looking at:

- **Confirmed violations** come from a durable record kept for up to 90 days: a gateway
  relayed a packet whose `ok_to_mqtt` bit was explicitly clear and the gateway was not the
  packet's originator. This is proof.
- **Suspected violations** ("unreadable bit") are packets whose `ok_to_mqtt` bit could not be
  read at all — usually because MeshMonitor has no channel key to decrypt them. These come from
  the [MQTT Packet Monitor's capture log](./packet-monitor#capture-opt-in-and-retention), which
  by default only reaches back 24 hours and must be enabled to contribute anything. A suspected
  count is **not** proof of a violation — it only means the bit couldn't be evaluated either way.
  Suspected rows are included only when you turn on **Include unproven (unreadable bit)** (off
  by default), and the report shows a separate Suspected column and an on-screen note about the
  shorter horizon whenever it's on.

### Running the report

1. Open the dashboard, click **Analysis & Reports** in the sidebar.
2. Click the **ok_to_mqtt Violations** card.
3. Set the **Window** — either a preset (24 h / 7 days / 30 days / 90 days) or an explicit
   From/To date range — and optionally check **Include unproven (unreadable bit)**.
4. Click **Run report**.

### Gateway summary table

One row per offending gateway, identified by its raw `!hexid` rather than a friendly name —
resolving names would mean an extra request per source for a cosmetic label, so the report
doesn't do it. Columns: **Gateway**, **Confirmed** violation count, **Suspected** count (only
shown when the unproven toggle is on), distinct **Originators** affected, which **Sources** saw
the gateway, a **Broker** badge (see below), and **First seen** / **Last seen** timestamps. The
table is sortable by gateway, confirmed count, originators, and last seen, and paginated.

### Private-broker false positives

Meshtastic firmware only drops a relayed packet whose `ok_to_mqtt` bit is clear when the
gateway's configured broker is a **public** address — a broker on a private network
(`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, or
`127.0.0.1` exactly) relays every packet regardless of the bit, by design. Firmware also
essentially never enforced this drop at all, on any broker, before version 2.7.20.

Because MeshMonitor sees the relay either way, every row here used to look like the same kind of
violation whether the gateway's broker was private (expected), public (a real violation), or
unknowable (a hostname-configured broker, which can't be classified from the address string
alone). Each row and gateway is now badged with what can actually be determined about the
**observing source's** configured broker:

- **Expected — private broker**: every source that saw this gateway relay the packet is
  configured against a literal private address. Not a violation — this is firmware behaving
  correctly.
- **Confirmed — public broker**: at least one observing source is the public default server or
  another literal non-private address. No legitimate reason for that broker to have relayed an
  opted-out packet — this is a genuine violation.
- **Unverified — hostname broker**: at least one observing source is configured with a hostname
  rather than a literal IP, which MeshMonitor can't classify from the address string the way
  firmware's own address parser can't either. Not proven either way.

A **Hide expected (private broker)** filter on the report hides the `Expected` rows and updates
the on-screen counts accordingly; it's a client-side toggle over already-loaded results, so it
takes effect immediately without re-running the scan.

### Drill-down

Click a gateway row to expand it into that gateway's individual violating packets — time,
source, originator, channel, port, packet ID, bitfield, MQTT topic, and the same **Broker**
badge described above (per-packet, not combined across sources) — sortable and paginated
independently of the summary table.

### Result caps

A single scan returns at most 2,000 rows. When a scan hits that ceiling, the report shows the
count as `2,000+` instead of a number it can't vouch for, and paging is limited accordingly. If
you sort **ascending** on a capped scan, be aware the retained rows are the highest-count /
most-recent ones — an ascending sort over a capped result does **not** show the true bottom of
the full window. Narrowing the window (or the set of sources) is the reliable way to see the
rest; this limitation is tracked as [#4330](https://github.com/Yeraze/meshmonitor/issues/4330).

### CSV export

Both the gateway summary and an individual gateway's drill-down can be exported to CSV. Exports
cover the whole filtered result set, not just the page you're viewing — but they're subject to
the same 2,000-row cap as the on-screen scan. If a matching set is larger than what was exported,
the report tells you how many rows were exported versus how many matched, rather than silently
truncating the file.

### Empty is good news

No violations in the selected window means no gateway on your mesh was caught relaying
opted-out traffic — that's the expected, healthy outcome. Detection is also **forward-only**: it
only covers traffic received after upgrading to a MeshMonitor version with this feature, so a
freshly upgraded install should expect an empty report until new MQTT traffic arrives.

## Firmware Status

**Admin only.** A read-only table of the firmware on each Meshtastic (TCP) and MeshCore source's own radio, the device MeshMonitor connects to directly. Mesh nodes heard over the air are not listed. Added in [#4943](https://github.com/Yeraze/meshmonitor/issues/4943), Phase 1. Nothing in this report sends anything to a radio.

### Columns

Device · Source · Protocol · Hardware · Role (MeshCore) · Installed · Latest · Channel · Status · Update.

### How "update available" is decided

- **Meshtastic:** the installed version is compared with the newest [meshtastic/firmware](https://github.com/meshtastic/firmware/releases) release on that source's channel, the same list the OTA panel uses. A source on the **custom** or **local** channel has no release list, so it shows *Unknown*.
- **MeshCore:** MeshCore tags releases per role (`companion-v…`, `repeater-v…`, `room-server-v…`). The radio's reported version is compared with the newest [meshcore-dev/MeshCore](https://github.com/meshcore-dev/MeshCore/releases) release for **its role**.
- If the version is missing or can't be read, the role isn't known, no release is found, or the source isn't connected, the row says **Unknown** with the reason. It never claims *Up to date* when it can't tell.

### 2.8 upgrade progress

Below the table, the report counts the Meshtastic nodes heard in the last 7 days on all sources. A node heard on several sources counts once. Added in [#6950](https://github.com/Yeraze/meshmonitor/issues/6950).

- **2.8 or newer:** the node reported such a version, its node number comes from its public key (firmware 2.8 and later work that way), or a radio verified a signature from it.
- **Of those, signing packets:** one of your radios has verified a signature from the node. Nodes sign only with the *Balanced* or *Strict* packet signature policy.
- **Older than 2.8:** the node reported an older version, or its node number does not come from its public key.
- **Unknown:** no version and no public key.

The same check fills in **Firmware** in the node details when a node never reported a version, and drives the **Firmware 2.8+** node filter. It shows which identity a node uses, not its exact version. In rare cases a 2.8 node that could not read its old settings keeps its old number and counts as older.

![Node details with inferred firmware](/images/features/6950-inferred-firmware.png)

### Release channel (per source)

Each source has its own channel. For Meshtastic it is the channel chosen in that source's **Configuration → Firmware Updates** panel. For MeshCore, pick **Stable** or **Alpha (prereleases)** in the row's Channel column; a MeshCore source that inherits a Meshtastic-only channel (nightly, custom or local) follows stable. A source you have not set uses the install-wide channel from before channels became per source (stable if none).

### Updating

Meshtastic rows link to the source's OTA panel ("OTA update" where the board supports it, otherwise "Details"). MeshCore rows say "Manual": a MeshCore update is started from a repeater's or room server's remote console ([Firmware update](/features/meshcore-remote-admin#firmware-update)) and finished near the node, or flashed over USB with the MeshCore web flasher. Companions have no over-the-air update.

### When releases are checked

The release lists refresh on the existing firmware check: 30 seconds after start, then every 6 hours (`FIRMWARE_CHECK_ENABLED`, `FIRMWARE_CHECK_INTERVAL`). Requests use ETags, so an unchanged list costs GitHub nothing. **Check for updates** refreshes both lists at once.

## Permissions

### Solar Monitoring

Both solar endpoints are scoped to the requesting user's permitted source IDs:

- Admins see all enabled sources
- Non-admin users see sources where they hold `nodes:read`
- An optional `?sources=id1,id2` query param restricts the analysis further (intersected with permitted IDs)
- The sunlight overlay and forecast use the same position visibility as the map: a node whose position you cannot see gets no sunlight data, and is not forecast

### NodeInfo Enrichment

- **Analysis** (`GET /api/nodes/enrichment/analysis`) only ever computes over sources the caller holds `nodes:read` on — admins see every source, anonymous/unauthenticated callers see none (an empty, but never a `403`, response).
- **Applying** (`POST /api/nodes/enrichment/apply`) requires `nodes:read` on the donor source and `nodes:write` on every target source referenced by the request. A single missing grant rejects the whole batch with `403 FORBIDDEN` — partial application of an under-permissioned batch never happens.

### ok_to_mqtt Violations

Both endpoints (`GET /api/analysis/mqtt-violations/gateways` and `/packets`) scope every scan to
the MQTT sources the requesting user holds `packetmonitor:read` on — the same permission that
gates the [MQTT Packet Monitor](./packet-monitor#mqtt-sources) itself. Admins see every enabled
source; a user with no source permissions (including signed-out/Anonymous, if that permission
was revoked) gets a `200` response with an empty source list rather than an error, which the
report renders as "no sources available to you" instead of "no violations found" — the two are
distinguishable without an extra request.

The page itself is publicly routable for all three reports; only the underlying data is gated.

## API

### Solar Monitoring

Two endpoints under the existing `/api/analysis/*` namespace:

- `GET /api/analysis/solar-nodes?lookback_days=N&sources=…`
- `GET /api/analysis/solar-forecast?lookback_days=N&sources=…`

See the [REST API reference](https://github.com/Yeraze/meshmonitor/blob/main/docs/api/REST_API.md) for the full request/response shapes.

### NodeInfo Enrichment

Two endpoints under `/api/nodes/enrichment/*` (also mirrored at `/api/v1/nodes/enrichment/*`), using the standard `{ success, data }` response envelope:

- `GET /api/nodes/enrichment/analysis` — returns `{ nodes: [...], summary: { nodeCount, targetCount, fieldCount } }`.
- `POST /api/nodes/enrichment/apply` — body `{ items: [{ nodeNum, targetSourceId, donorSourceId }], pushToNodeDb? }`, returns `{ applied: [...], totalFieldsCopied, pushesSentNow, pushesQueued, pushesDropped, pushesNotSent }`. With `pushToNodeDb`, the pushes are paced (see above) and sent in the background, so each item's `pushedToDevice` is `false`; the `pushes*` counts say what happened to them. If the pushes cannot be scheduled at all, the copy still succeeds and the response carries `pushError: "PUSH_SCHEDULING_FAILED"`.

Error codes: `INVALID_REQUEST` / `INVALID_ITEM` (400, malformed request body), `FORBIDDEN` (403, missing `nodes:read`/`nodes:write` — includes a `missing` list), `ENRICHMENT_ANALYSIS_FAILED` / `ENRICHMENT_APPLY_FAILED` (500).

### ok_to_mqtt Violations

Two endpoints under `/api/analysis/*`, using the standard `{ success, data }` response envelope:

- `GET /api/analysis/mqtt-violations/gateways` — the gateway summary, paginated with `limit`/`offset`, sortable via `sort`/`dir` (`violationCount`, `lastSeen`, `distinctOriginators`, `gatewayId`).
- `GET /api/analysis/mqtt-violations/packets?gateway=!hexid` — one gateway's drill-down, sortable via `sort`/`dir` (`timestamp`, `fromNode`, `gatewayId`).

Both accept `lookbackDays` (1–365) or an explicit `since`/`until` (epoch ms) window, an
`includeUnknown` flag to fold in suspected rows, and an optional `sources` filter. Both responses
cap a single scan at 2,000 rows and echo the resolved window and source list, so the client can
tell "no violations in this window" apart from "no sources you can read" and can detect when the
2,000-row cap was hit.

Error codes: `INVALID_RANGE` (400, `since` after `until`), `INVALID_SORT_FIELD` / `INVALID_SORT_DIRECTION` (400), `MQTT_VIOLATIONS_FETCH_FAILED` (500).

## Related

- [Mesh Issues Analysis](./mesh-issues) — the scheduled, passive routing/RF/node-flag health report that shares this workspace
- [Coverage Report](./coverage-report) — the passive, measured RF coverage map that shares this workspace
- [Solar Monitoring](./solar-monitoring) — Open-Meteo sunlight that powers the overlay and the forecast factor
- [Packet Monitor](./packet-monitor#ok-to-mqtt-violation-detection) — how `ok_to_mqtt` violation detection works, including the per-packet badge in the MQTT Packet Monitor that this report complements
- [Map Analysis](./map-analysis) — cross-source map / coverage workspace at `/analysis`
- [Analytics](./analytics) — analytics dashboards in the per-source view
