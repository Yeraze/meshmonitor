# Embedded MQTT Broker & Bridge

::: tip Added in 4.6
The embedded MQTT broker and bidirectional bridges shipped in MeshMonitor 4.6 (PR [#3053](https://github.com/Yeraze/meshmonitor/pull/3053), follow-up client-proxy bridge in PR [#3054](https://github.com/Yeraze/meshmonitor/pull/3054), resolving [issue #3003](https://github.com/Yeraze/meshmonitor/issues/3003)). **Standalone bridges** (no parent broker required) were added in a later release ([issue #3134](https://github.com/Yeraze/meshmonitor/issues/3134)).
:::

::: tip Setting one up?
The [MQTT Setup Guide](/features/mqtt-setups) walks through the common setups step by step: one node to an upstream server, several nodes, and one node to several servers. To pick a root topic for a server, see [Finding a root topic](/features/mqtt-setups#finding-a-root-topic). This page is the reference for every option.
:::

MeshMonitor can run its own MQTT broker inside the same container, so your Meshtastic devices (and any other MQTT clients on your network) can publish directly to MeshMonitor — and MeshMonitor can relay that traffic, with **filtering rules**, to public upstream brokers like `mqtt.meshtastic.org`.

## What problem does this solve?

Public Meshtastic brokers aggregate nodes across an entire country or continent. When a device subscribes to a broad topic (`msh/CA`, `msh/US`) with downlink enabled, its nodeDB and the RF mesh get polluted with packets from nodes hundreds of kilometres away. Per-device workarounds (narrow topics, `ignoreMqtt`) are incomplete and require firmware-version-specific config on every node.

The embedded broker shifts this fight to the server, where MeshMonitor already has full nodeDB context. You point your devices at MeshMonitor's local broker, let MeshMonitor bridge to whatever public upstreams you want, and apply filters (topic patterns, channel/node/portnum allow-block lists, **geographic bounding boxes**) at the bridge instead of on the device. The local mesh stays clean regardless of firmware version.

## Two source types

The feature adds two new source types in **Dashboard → Sources → Add Source**: an `mqtt_broker` that **accepts** MQTT connections (a server), and an `mqtt_bridge` that **opens** an MQTT connection (a client). They can run together, separately, or in any combination — picking the right one (or both) is the most common configuration question, so the rest of this section walks through each in detail and ends with a side-by-side feature matrix.

### `mqtt_broker` — accept connections from devices and other MQTT clients

A self-contained MQTT broker, backed by [Aedes](https://github.com/moscajs/aedes) (a pure-Node, MQTT 3.1.1 broker, MIT-licensed). MeshMonitor opens a TCP port (default `1883`), advertises shared username/password authentication, and accepts MQTT 3.1.1 clients that connect to it.

**What it does**

- Listens on `0.0.0.0:<port>` (configurable; defaults to the IANA-registered MQTT port `1883`).
- Authenticates every CONNECT with a single shared username/password pair (default-deny: connections without configured credentials are rejected).
- Decodes [`ServiceEnvelope`](https://github.com/meshtastic/protobufs/blob/master/meshtastic/mqtt.proto) packets from any client that publishes under its `rootTopic` (default `msh`), and ingests decodable payloads (NodeInfo, Position, TextMessage, Telemetry, and a node's own map report) into the database under this source's `sourceId`. Other clients subscribed to the broker still see the raw byte-for-byte publish, so devices can fan out to each other over MQTT just like they would on a public broker.
- Optionally rewrites `hop_limit` on every Meshtastic packet it delivers to a connected radio — a **clamp** that only lowers it and a **raise** that only increases it, both off by default (see [Hop limit on delivery](#hop-limit-on-delivery)). The usual setting is a clamp at `0`, matching `mqtt.meshtastic.org`'s behavior so MQTT-bridged packets don't trigger RF re-broadcasts.
- Generates a synthetic gateway identity (`nodeNum`, `!nodeId`, longName, shortName) at create time so its publishes look like they're coming from a real node to upstream brokers.

**When to use a broker**

- You want **multiple devices** to share a single set of MQTT credentials and converge on MeshMonitor instead of each holding its own upstream credentials.
- You want **other LAN clients** (Home Assistant, Grafana, custom scripts) to subscribe to the same Meshtastic traffic without setting up a separate broker.
- You need **server-side ingestion** of locally-published traffic — every NodeInfo / Position / Telemetry your devices publish via MQTT lands in the database under this source's `sourceId`, with no extra wiring.

### `mqtt_bridge` — open a connection to an upstream broker

A long-lived MQTT client, backed by [MQTT.js](https://github.com/mqttjs/MQTT.js). MeshMonitor opens a connection out to one upstream MQTT server (`mqtt.meshtastic.org`, a regional community broker, your own private one), subscribes to a list of topics, and decodes whatever comes back.

**What it does**

- Connects to one upstream URL (`mqtt://…` for plain TCP, `mqtts://…:8883` for TLS) with optional username/password.
- Subscribes to a configured list of upstream topics (MQTT wildcards: `+` single-segment, `#` multi-segment tail).
- Decodes inbound `ServiceEnvelope` packets and ingests them into the database under this bridge's `sourceId` — so traffic the bridge receives from upstream shows up as its own MeshMonitor source.
- Applies an **independent downlink filter pipeline** before ingestion and republish:
  - **Topic patterns** — allow / block lists
  - **Channel name** — allow / block lists
  - **Node ID** — allow / block lists (`!xxxxxxxx`)
  - **PortNum** — allow / block lists ([Meshtastic PortNum enum](https://github.com/meshtastic/protobufs/blob/master/meshtastic/portnums.proto))
  - **Geographic bounding box** — drop position packets whose `latitude_i / 1e7, longitude_i / 1e7` falls outside `{ minLat, maxLat, minLng, maxLng }`. Applied before republish so out-of-area positions never reach the local broker (when attached) or are injected into a device (when used as a client-proxy target).
- Optionally rewrites topics on republish via `downlinkTopicRewrite` / `uplinkTopicRewrite` ([Topic rewriting](#topic-rewriting)) for bridging between meshes that publish under different MQTT roots.
- Surfaces broker ACL state — if the upstream rejects authentication or denies your subscriptions, the bridge status shows `permissionMessage` so you know why traffic isn't flowing.
- 60-second `(topic, packetId)` echo suppression on both directions prevents bridge feedback loops.

**Two modes — with or without a parent broker**

A bridge can run in either of two configurations, picked when you create it ("Parent broker (optional)" dropdown):

1. **Attached to a parent `mqtt_broker`** (the default before the standalone option was added). In this mode the bridge is bidirectional:
   - **Downlink** (upstream → local broker): ingests, applies the downlink filter pipeline, and republishes raw bytes onto the parent broker so locally-connected devices see the same wire format.
   - **Uplink** (local broker → upstream): listens to the parent broker's `local-packet` event, applies an independent **uplink filter pipeline** (same filter shapes as downlink), and publishes raw bytes to the upstream broker.
2. **Standalone** — no parent broker. The bridge runs as a pure MQTT client. Downlink still ingests; there's no local republish (no local broker to republish to) and no uplink event source. The bridge can still **act as a client-proxy target** for a `meshtastic_tcp` source's `mqttLink`: device traffic flows `device → MeshMonitor → bridge.publish() → upstream`, with no embedded broker in between.

**When to use a bridge**

- **Attached**: you have an embedded broker hosting one or more local devices and you want their traffic to fan out upstream — and/or you want upstream traffic from a curated topic set to reach those devices.
- **Standalone, monitoring**: you want to watch what flows on an upstream broker (e.g. `mqtt.meshtastic.org` for a regional area) without hosting any local MQTT clients. The bridge subscribes, ingests, and persists; that data shows up as its own source in the sidebar.
- **Standalone, client-proxy target**: you have a Meshtastic device in `proxy_to_client` mode and you want its MQTT traffic forwarded straight upstream without an intermediate embedded broker. The Meshtastic source's `mqttLink` points at the bridge directly. This is the **MQTT-client-proxy** use case ([issue #3134](https://github.com/Yeraze/meshmonitor/issues/3134)).

**Direction — bridge `mode` dropdown**

Independent of the attached/standalone choice, every bridge has a **Mode** dropdown that controls which direction(s) it talks to the upstream broker:

| Mode | Upstream `SUBSCRIBE` | Uplink `PUBLISH` | Use case |
|---|---|---|---|
| `bidirectional` (default) | Yes | Yes | Default behavior — full round-trip bridging. |
| `publish_only` | **Skipped** entirely — never sends a `SUBSCRIBE` packet, and `SUBACK`-denied warnings are suppressed | Yes | Public/curated brokers (e.g. `mqtt.meshtastic.org`) that accept `PUBLISH` from gateways but ACL-reject `SUBSCRIBE`. Stops the `permission-denied` log spam without losing the publish path. |
| `subscribe_only` | Yes | **Refused** — the parent broker's `local-packet` listener is never bound, and explicit `publish()` calls throw `subscribe_only — publish refused` | Read-only monitoring of an upstream feed where you must not echo any local traffic outbound. |

The field is stored in the bridge's `config.mode` JSON field; omitting it (or storing `bidirectional`) preserves pre-existing behavior so older rows keep working without migration.

### Broker vs Bridge — feature matrix

| Capability | `mqtt_broker` | `mqtt_bridge` (attached) | `mqtt_bridge` (standalone) |
|---|---|---|---|
| **Role** | MQTT server — accepts connections | MQTT client — opens one connection | MQTT client — opens one connection |
| **Opens a TCP listener port?** | Yes (configurable, default `1883`) | No | No |
| **Connects to an upstream broker?** | No (it _is_ the broker) | Yes (one per bridge) | Yes (one per bridge) |
| **Locally-connected MQTT clients (devices, LAN apps)?** | Yes, many | Via the parent broker | No |
| **Multiple upstream brokers?** | n/a | Yes — N bridges, each independent | Yes — N bridges, each independent |
| **Per-source filter pipeline (topic / channel / node / portnum / geo)?** | No (broker is dumb relay) | **Yes** — downlink _and_ uplink (geo is downlink only) | **Yes** — downlink only; a node linked straight to it skips the uplink filters |
| **Topic rewriting (cross-root bridging)?** | No | **Yes** — `downlinkTopicRewrite` + `uplinkTopicRewrite` ([details](#topic-rewriting)) | No (requires parent broker) |
| **Server-side ingestion of decoded packets?** | Yes — under broker `sourceId` | Yes — under bridge `sourceId` (downlink) | Yes — under bridge `sourceId` (downlink) |
| **Echo suppression (no feedback loops)?** | n/a | Yes (60s `topic+packetId` cache; never uplinks another bridge's downlink unless **Relay traffic from other bridges** is on) | Yes |
| **Hop-limit rewrite on delivery?** | Yes — clamp `0`–`7` and/or raise `1`–`3` ([details](#hop-limit-on-delivery)) | n/a | n/a |
| **Synthetic gateway identity for outbound publishes?** | Yes (auto-generated at create) | Inherited from parent broker | n/a (no outbound until used as proxy target) |
| **Default-deny authentication on the listener?** | Yes | n/a | n/a |
| **Can serve as a `mqttLink` client-proxy target?** | Yes | Yes | **Yes** — primary use case |
| **TLS / WSS?** | Plain TCP only in v1 | `mqtts://` upstream supported | `mqtts://` upstream supported |
| **Survives a sibling source restart?** | Independent — broker keeps listening if a bridge restarts | Detaches if parent broker stops; reattaches when it comes back | Independent — runs without any sibling |
| **Status fields on `/api/sources/:id/status`** | `listening`, `clientCount`, `packetsIn`, `packetsIngested`, `packetsDropped`, `lastError` | `upstreamConnected`, `parentBrokerAttached`, `downlinkIn`, `downlinkIngested`, `downlinkRepublished`, `uplinkOut`, downlink/uplink drop counters, `uplinkOkToMqttDrops`, `uplinkAutomationDrops`, `uplinkAuthStoppedDrops`, `authStopped`, `authStoppedGatewayCount`, `permissionMessage` | Same as attached, but `parentBrokerAttached: false` and `uplinkOut` stays at 0 |
| **Required pair?** | Standalone — no bridge required | Requires a sibling `mqtt_broker` | None |

### Use-case recipes

- **"Filtered window onto the public Meshtastic broker."** Create one **standalone bridge** to `mqtt://mqtt.meshtastic.org` with a topic pattern and geo bbox that matches your region. No broker needed. You get a sidebar source whose nodes / messages / positions are sourced from upstream, filtered before ingestion.
- **"My devices on the LAN should fan out to each other, plus selectively reach a public broker."** Create one **broker** + one **attached bridge**. Devices connect to the broker (direct TCP or client-proxy). The bridge applies a filter pipeline in both directions and forwards the selected slice upstream.
- **"My BLE-only node should publish MQTT through MeshMonitor straight to a public broker, no embedded broker required."** Create one **standalone bridge** pointed at the public broker. On the Meshtastic source, set `mqttLink → <bridge>` with the **Quick configure from a MeshMonitor MQTT source** dropdown on Device Configuration → MQTT Module. (The **Bridge MQTT proxy to** field under Sources → Edit lists only embedded brokers.) Note that a node linked straight to a bridge skips the bridge's uplink filters and `ok_to_mqtt` check; only **Don't uplink MeshMonitor automation traffic** applies. Use a broker with an attached bridge if you need filtering. Enable `proxy_to_client_enabled` on the firmware. Device Configuration → MeshMonitor (over BLE/serial) → bridge → upstream.
- **"Same as above, plus I want a Home Assistant box on the LAN to subscribe to my devices."** Create one **broker** + one **attached bridge**. Devices use client-proxy mode pointing at the broker; Home Assistant subscribes to the broker on port 1883. Bridge handles the upstream fan-out.
- **"Two upstream brokers, one regional and one global, with different filters per upstream."** Create one **broker** + **two attached bridges**, each with its own topic/geo/portnum rules. Devices publish once; each bridge independently decides what to forward. Each bridge uplinks only traffic that started on your side, never what the other bridge brought down (see [Bridges do not relay each other](#bridges-do-not-relay-each-other)).
- **"Cross-mesh routing between two MQTT roots (e.g. our LA mesh on `msh/US/LA` and the Houston mesh on `msh/US/TX`)."** Create one **broker** + one **attached bridge** to the foreign upstream. Set the bridge's downlink rewrite `msh/US/TX → msh/US/LA` and uplink rewrite `msh/US/LA → msh/US/TX` so the foreign-root traffic appears under your local root (and vice versa). See [Topic rewriting](#topic-rewriting) below for the details and caveats (PSK match, hop-limit cap, loop suppression).

## Three ways a device can reach MQTT through MeshMonitor

| Path | Firmware setup | MeshMonitor setup | When to use |
|---|---|---|---|
| **Direct TCP to broker** | `mqtt.enabled = true`, `address = <host>:1883`, `proxy_to_client_enabled = false`, credentials match | Create an `mqtt_broker` source; expose port 1883 in `docker-compose.yml` | Devices with reliable WiFi/Ethernet that can reach the MeshMonitor host on the LAN |
| **Client-proxy → broker** | `mqtt.enabled = true`, `proxy_to_client_enabled = true`, credentials/address still set on firmware (mostly decorative in proxy mode) | Create an `mqtt_broker` source; set the Meshtastic source's `mqttLink` to the broker (Sources → Edit → "Bridge MQTT proxy to") | Devices without WiFi (Serial/BLE-attached), behind NAT, or on networks where port 1883 isn't reachable — and you also want **other LAN clients** to subscribe to the embedded broker |
| **Client-proxy → standalone bridge** | Same firmware setup as above (`proxy_to_client_enabled = true`) | Create a **standalone** `mqtt_bridge` (no parent broker); link the Meshtastic source to the **bridge** with **Quick configure** on Device Configuration → MQTT Module | Same connectivity scenarios as client-proxy → broker, but you don't need a local broker — device traffic goes straight upstream through the bridge ([issue #3134](https://github.com/Yeraze/meshmonitor/issues/3134)) |

In proxy mode, the firmware uses Meshtastic's [`MqttClientProxyMessage`](https://github.com/meshtastic/protobufs/blob/master/meshtastic/mesh.proto) protocol: the device hands every outbound publish off as a `FromRadio.mqttClientProxyMessage` over its existing TCP/serial connection to MeshMonitor, and MeshMonitor publishes on its behalf. Inbound messages from the linked target (broker or bridge) are wrapped as `ToRadio.MqttClientProxyMessage` and injected back to the device. This is the same mechanism the Meshtastic mobile apps use when proxying.

The Device Configuration → MQTT **Quick Configure** dropdown lists both brokers and bridges with type tags so you can pick either in one click; for bridges it parses the upstream URL into the firmware's MQTT address field so the device's local config reflects where its traffic is actually going.

## Quick setup

### 1. Create the broker source

In **Dashboard → Sources → Add Source**, pick **Embedded MQTT Broker (devices connect here)** and fill in:

| Field | Notes |
|---|---|
| Name | Anything — shows in the sidebar |
| Listener port | Default `1883` ([IANA-registered MQTT port](https://www.iana.org/assignments/service-names-port-numbers/service-names-port-numbers.xhtml?search=mqtt)) |
| Username / Password | Shared credential for all clients |
| Root topic | Default `msh` — must match what your devices publish under |
| Hop limit on delivery | Two knobs, both off by default. **Cap forwarded hop count** lowers `hop_limit` to at most a chosen `0`–`7` (a cap of `0` is zero-hop injection, matching [Meshtastic's public broker](https://meshtastic.org/docs/software/integrations/mqtt/)). **Raise hop count for backhaul** increases it to at least `1`–`3` on Position/Telemetry/NodeInfo/NeighborInfo, bypassing firmware hop scaling. See [Hop limit on delivery](#hop-limit-on-delivery) below. |

Save. MeshMonitor will start the broker; you'll see `MQTT broker listening on 0.0.0.0:1883` in the container logs and a new source card in the sidebar.

If you plan to use the **direct-TCP path**, make sure your `docker-compose.yml` exposes port 1883:

```yaml
services:
  meshmonitor:
    ports:
      - "8080:3001"
      - "1883:1883"  # Embedded MQTT broker
```

The [Docker Configurator](/configurator) has a one-click checkbox for this under section 8.

### 2. (Optional) Add bridges to public upstreams

For each upstream broker (e.g. `mqtt.meshtastic.org`, regional community brokers), pick **MQTT Bridge (forward to/from an upstream broker)** in Add Source:

| Field | Notes |
|---|---|
| Parent broker (optional) | Pick the `mqtt_broker` source from step 1 to make this an **attached** bridge, or leave as **"None — standalone client proxy"** for a pure upstream client. See [Two source types](#two-source-types) for which to pick. |
| Upstream URL | `mqtt://mqtt.meshtastic.org:1883` (or `mqtts://mqtt.meshtastic.org:8883` for TLS) |
| Username / Password | Whatever the upstream needs (e.g. `meshdev / large4cats` for `mqtt.meshtastic.org`) |
| Upstream topics | One per line, MQTT wildcards allowed (e.g. `msh/US/FL/#`) |

The Add Source form holds only these connection basics. Mode, forwarding, **Block specific topics** (drop publishes matching patterns such as `msh/CA/QC/#`), **Restrict to geographic bounding box** (drop position packets outside the box) and topic rewrites are on the bridge's **Settings** page, under **MQTT Bridge Configuration**. The **Bridge settings** button in the form opens it.

Once the bridge exists, its **Settings** page has a **Broker preset** chooser above the Upstream URL:

| Preset | Upstream URL | Username / Password |
|---|---|---|
| Meshtastic Official | `mqtt://mqtt.meshtastic.org:1883` | `meshdev` / `large4cats` |
| Meshtastic Official (TLS) | `mqtts://mqtt.meshtastic.org:8883` | `meshdev` / `large4cats` |
| Custom… | leaves the fields as typed | |

Choosing one only edits the form; nothing is saved until you press Save. It fills the username and password only when they are empty. If a password is already stored for the bridge, the password field stays blank (blank means "keep the stored one") and a note gives you the public password to type in. Topics, mode and filters are not touched. The same chooser is on the device MQTT settings; see [Broker Preset](/features/device#broker-preset).

#### Saved presets

An admin can save any broker as a preset and reuse it in every MQTT form: the bridge **Settings** page, the device MQTT settings, and remote admin. Under the built-in chips, admins get two buttons:

- **Save as preset** saves the form's current host, port, TLS, login and root topic under a name. The bridge form never shows a stored password, so type it into the dialog if the preset should include it.
- **Manage saved presets** edits, renames, duplicates and deletes them.

Saved presets appear in a second row, **My saved presets**. Picking one fills the broker address, TLS and login, the same as a built-in preset. If the preset has a root topic, it also fills the device's root topic, or sets the bridge's subscription to `<root>/#`.

Presets are copied in, not linked. Editing or deleting a preset changes no source or radio that already uses its values; pick it again to apply the new ones.

Only admins see a preset's username and password. Anyone else who can edit a source or a device's config sees the preset without its login. When they pick it, the login fields stay blank and a note says the login is added when they save: the server copies it in, but only if the address still points at the preset's host, port and TLS setting. Once a password is written to a radio, anyone who can read that device's MQTT config can read it, as with any device MQTT password.

Sources for the official broker: the [MQTT module docs](https://meshtastic.org/docs/configuration/module/mqtt/#mqtt-module-config-client-availability) list `mqtt.meshtastic.org`, `meshdev` and `large4cats` as the defaults; the firmware uses port 1883, or 8883 when TLS is on. A new preset needs its operator's consent.

A standalone bridge is the right starting point when you have **no embedded broker** (pure upstream monitoring) or when you plan to wire a Meshtastic source's `mqttLink` directly at the bridge for client-proxy traffic — both are also covered in [Use-case recipes](#use-case-recipes) above.

#### Scope your subscriptions

The **Upstream topics** you subscribe to decide how much traffic MeshMonitor takes in. On a public broker, a broad topic is a firehose. MeshMonitor can usually keep up; the radios behind it and your node list often cannot.

Meshtastic topics narrow from left to right: `msh/<region>/<state>/<city>/…`. Subscribe as deep as you can.

| Topic | What you get |
|---|---|
| `msh/#` | Every node on the broker, worldwide. Never use this on a public broker. |
| `msh/US/#` | Every US node: thousands. |
| `msh/US/NY/#` | One state: hundreds to low thousands. |
| `msh/US/NY/NY/#` | One city. About right for a city operator. |

- **Pick the narrowest topic that still covers your community.** You can list several narrow topics, one per line.
- **It matters most with a parent broker and radios behind it.** Filters (block topics, bounding box) run after the subscription, so a broad subscription still means more to decode, more nodes in the node list and more position history, and anything that passes the filters can be handed to your radios.
- **Public brokers zero-hop what they deliver.** `mqtt.meshtastic.org` sends every packet with `hop_limit` 0, so it stays off the air locally unless you raise it. See [Raising packets from mqtt.meshtastic.org](#raising-packets-from-mqtt-meshtastic-org).

Operators of a private broker on their own network can subscribe to `msh/#` safely; nothing here is enforced.

#### Map reports fill in node details

Nodes with **Map Reporting** on publish an unencrypted map report to `<root>/2/map/` about once an hour. It carries the node's long and short name, role, hardware model, firmware version and a reduced-precision position. MeshMonitor uses a map report to fill in that node's details, so a new source shows names without waiting up to three hours for each node's NodeInfo.

- **Your topics must cover the map topic.** A topic like `msh/US/NY/NY/#` already does. If you list narrower topics such as `msh/US/NY/NY/2/e/LongFast/#`, add `msh/US/NY/NY/2/map/` too. A broker source takes every topic under its root, so it needs no change.
- **Only a node's own report counts.** A map report that one gateway relays for another node is skipped.
- **Fresher data wins.** A newer NodeInfo replaces the names. A map report never replaces a position heard after it, or a more precise position less than 24 hours old.
- **The usual filters apply.** The ignore list, bounding box and auto-delete by distance treat a map report like a position packet.

### 3. Configure your Meshtastic devices

**Direct TCP path** — On the device (via MeshMonitor's Device Configuration → MQTT tab, the Meshtastic mobile app, or the CLI):

| Field | Value |
|---|---|
| Enabled | true |
| Address | `<MeshMonitor host LAN IP>:1883` |
| Username / Password | Same as set on the broker source |
| Root | Same as set on the broker source (default `msh`) |
| `proxy_to_client_enabled` | **false** (firmware opens the TCP socket itself) |

**Client-proxy path** — On the device:

| Field | Value |
|---|---|
| Enabled | true |
| Address | Decorative in proxy mode, but conventionally set to the broker (or bridge upstream) hostname |
| Username / Password | Decorative in proxy mode |
| `proxy_to_client_enabled` | **true** (firmware hands every publish off via the TCP API) |

Then link the Meshtastic source in MeshMonitor to its target. **Device Configuration → MQTT Module → Quick configure from a MeshMonitor MQTT source** lists both embedded brokers and bridges; **Dashboard → Sources → Edit → Bridge MQTT proxy to** lists embedded brokers only. The **Quick Configure** dropdown on the Device Configuration → MQTT page does all three of these things (firmware flag, firmware fields, source link) in one pick and one **Save**, and shows the target type next to the name. Nothing is written until you save; **Dismiss** undoes the pick.

- Picking a **broker** routes the device's MQTT traffic into the embedded broker (and from there, optionally onward via any attached bridge). Other LAN clients connected to the broker also see this traffic.
- Picking a **bridge** (typically a standalone one) routes the device's MQTT traffic straight to that bridge's upstream connection with no embedded broker in between. Useful when you have no other local MQTT clients.

In both cases MeshMonitor forwards `FromRadio.mqttClientProxyMessage` payloads to the target's MQTT layer, and injects the target's inbound MQTT traffic back to the device as `ToRadio.MqttClientProxyMessage`.

If `proxy_to_client_enabled` is on but no `mqttLink` is set, a yellow warning banner appears on the Device Configuration → MQTT page and an **MQTT not linked** badge on the source's dashboard card — without the link, proxy traffic from the firmware is dropped and the node gets nothing from the broker. See [Why don't I see MQTT traffic?](#why-no-mqtt-traffic).

## Topic rewriting

::: tip Added in 4.7
Bridge **topic rewriting** ships in 4.7 ([issue #3166](https://github.com/Yeraze/meshmonitor/issues/3166)), driven by [discussion #3159](https://github.com/Yeraze/meshmonitor/discussions/3159) — operators bridging between meshes that publish under different MQTT root topics.
:::

By default an `mqtt_bridge` is a byte-for-byte relay — it republishes inbound traffic to the parent broker on the same topic, and forwards outbound traffic upstream on the same topic. That works when both ends use the same root, but breaks when the two ends use different roots (e.g. your LA mesh publishes under `msh/US/LA` while the Houston public mesh uses `msh/US/TX`). Locally-attached LA devices subscribe to `msh/US/LA/#`, so they never see `msh/US/TX/...` republishes — the traffic is ingested into the database fine, but never crosses to RF.

**Topic rewriting** adds a literal prefix-replacement step on each direction of the bridge:

| Field | Direction | Effect |
|---|---|---|
| `downlinkTopicRewrite` | upstream → parent broker | Republish an inbound topic on the parent broker under a different prefix, so locally-subscribed devices see it. |
| `uplinkTopicRewrite` | parent broker → upstream | Publish a parent-broker topic upstream under a different prefix, so the foreign mesh sees your local traffic. |

Each rule is `{ from, to }` — literal prefix match (no MQTT `+` / `#` wildcards), trailing slashes normalized away. Configured in the **MQTT Bridge Configuration** section at the top of the bridge source's **Settings** page (select the `mqtt_bridge` source in the sidebar → **Settings** → **Topic rewrites**). The per-source bridge edit modal is slimmed to connection basics and has a **Bridge settings** button that opens this section, which hosts the full set of bridge controls (Connection, Forwarding, Subscribe, Publish + advanced topic filter, and Topic rewrites). Equivalent fields are also accepted via the source API on the bridge itself (`PUT /api/sources/<bridgeId>` with `config.downlinkTopicRewrite` and `config.uplinkTopicRewrite`).

### Example — LA ↔ TX cross-mesh bridge

Local mesh on `msh/US/LA`, Houston public mesh on `mqtt.meshtastic.org` under `msh/US/TX`. Operator wants the two meshes to see each other's traffic on RF.

1. Run the embedded broker with `rootTopic = msh/US/LA` (or `msh`).
2. Create an attached `mqtt_bridge` to `mqtt://mqtt.meshtastic.org` subscribed to `msh/US/TX/#`.
3. Configure the rewrite rules:

```yaml
downlinkTopicRewrite:
  from: msh/US/TX        # foreign root
  to:   msh/US/LA        # local root — what LA devices subscribe to
uplinkTopicRewrite:
  from: msh/US/LA        # local root — what LA devices publish under
  to:   msh/US/TX        # foreign root — what Houston subscribers see
```

4. Optionally pair with a **geographic bounding box** in the downlink filter to drop TX traffic from outside the area you care about, and a **hop-limit cap of `0`** on the broker to keep the bridged packets from triggering extra RF hops.

Filters run on the original (pre-rewrite) topic; the rewrite only changes what gets published. Ingestion records and the bridge's `local-packet` event also use the original topic, so dashboards stay accurate.

### Several rules per direction

Since [issue #6516](https://github.com/Yeraze/meshmonitor/issues/6516) a direction can hold up to **8** rules. Use **Add rule** under **Topic rewrites** (or under **Bridge topic rewrites** in the parent broker's settings). Through the API, `downlinkTopicRewrite` and `uplinkTopicRewrite` each take a single `{ from, to }` or a list of them. The editors save a single rule as a plain object, so an older MeshMonitor can still read it, and write a list only when there are two or more rules.

- **Downlink** uses the rule with the **longest** matching `from`. Only one rule applies, so rules never chain (`a → b` then `b → c` does not happen). Two `from` values may share a `to`, which merges several upstream branches into one local prefix. A downlink `from` may appear only once.
- **Uplink** may repeat a `from`, so one local prefix can feed several upstream branches. By default a local packet goes upstream **once**, to the **first** matching rule in list order: the *primary*, which the editor labels. Turn on **Send uplink to every matching rule** (`uplinkRewriteFanOut: true`) to publish it once to **every** matching rule instead. Each copy keeps its own entry in the echo cache, so loop suppression still holds for every branch.

::: warning Fan-out multiplies upstream traffic
With fan-out on, each local packet is published upstream once per matching rule. Gateways on those upstream branches may downlink every copy onto their own meshes. Leave it off unless each branch really needs your traffic.
:::

Example: pull two branches of one upstream into one local prefix, over one connection.

```yaml
subscriptions: [root/branch_1/#, root/branch_2/#]
downlinkTopicRewrite:
  - { from: root/branch_1, to: msh/local }
  - { from: root/branch_2, to: msh/local }
uplinkTopicRewrite:
  - { from: msh/local, to: root/branch_1 }   # primary
  - { from: msh/local, to: root/branch_2 }   # used only with fan-out on
uplinkRewriteFanOut: false
```

For **uplink**, the local prefix must sit under the parent broker's **root topic** (`msh` above). The broker hands a bridge only packets published under its root, so local traffic on a prefix like `local_branch` is never sent upstream. Downlink to such a prefix still works.

A packet cross-posted to both upstream branches lands on the same local topic, and the downlink echo cache republishes it only once. Two separate bridges would deliver it twice.

### Loop suppression

Echo suppression is keyed on the **post-rewrite** topic — so an inbound TX packet republished to the parent broker as `msh/US/LA/...` is recorded under that rewritten topic. When the parent broker re-emits the same packet through the uplink path, the bridge sees `msh/US/LA/...` + the same packetId in the downlink echo cache and suppresses the uplink. The reverse direction works the same way. The 60-second `(topic, packetId)` cache covers it.

The bridge records the echo **before** it hands the packet to the broker, because the broker passes the packet back to the uplink side at once. Before 4.17.1 it recorded it afterwards, and a bridge could send its own downlinked packet back upstream once. A bridge also never sends the same packet upstream, or hands the same packet to the broker, twice within that minute.

### Caveats

::: warning Read before deploying
- **PSKs must match.** Topic rewriting moves bytes, not encryption. If the two meshes use different channel PSKs, the relayed packets arrive at devices on the other side as undecodable noise.
- **Filter the firehose first.** Without a topic block-list, channel allow-list, portnum allow-list, or **geographic bounding box** in the downlink filter, dropping the entire `msh/US/TX/#` into a local mesh can saturate RF.
- **Pair with a hop-limit cap of `0`** on the broker. Without it, inbound foreign-mesh packets arrive carrying their original `hop_limit` and devices on the receiving side will re-broadcast them over RF — re-flooding the foreign mesh's traffic across your local airwaves. Enabling the *raise* here does that on purpose; don't. If the same broker also has a trusted bridge you *do* want raised, tick **Skip raise on packets from this bridge** on the foreign one (see [below](#skip-raise-for-one-bridge)).
- **Standalone bridges cannot rewrite.** A bridge without a parent broker has no parent-broker republish path (downlink) and no `local-packet` event source (uplink), so rewriting would silently do nothing. The validator rejects rewrite fields on standalone bridges.
- **No wildcards.** `from` / `to` are literal prefixes only. `msh/US/+` is rejected by the validator.
- **At most 8 rules per direction.** Each extra downlink rule can pour another upstream region into a prefix that reaches RF, so filter and clamp hop limits as above.
:::

## Bridges do not relay each other

The bridge's **MQTT Bridge Configuration** has a **Forwarding** group with these options:

![Bridge Forwarding options](/images/features/5013-mqtt-bridge-forwarding.png)

When two or more bridges share one parent broker, each upstream's traffic lands in the broker, and the broker offers every packet to every bridge's uplink. Before 4.17.1 that meant upstream A's packets were published to upstream B (and, in per-gateway mode, under the foreign gateway's client ID). Two upstreams that already share traffic could then pass the same packet back and forth without end.

Now a bridge **does not uplink a packet another bridge on the same broker brought down** in the last minute. It still uplinks everything that started on your side: your nodes, client-proxy devices and other local MQTT clients. Each skipped packet adds one to `uplinkBridgeRelayDrops` in `/api/sources/:id/status`, shown on the bridge's **Settings → MQTT Bridge Configuration** page as **Not relayed so far**.

To relay one upstream into another on purpose, tick **Relay traffic from other bridges** on the bridge that should carry it (stored as `relayOtherBridges: true`). Off by default. Even then, a bridge never sends the same packet upstream twice within a minute, so two bridges cannot loop a packet between them.

## Lookup-only bridges: NodeInfo from a wide feed {#lookup-only}

Your radios' broker can stay on a narrow city topic while MeshMonitor still learns the names, hardware, role and public key of nodes your radios hear over RF. Add a standalone bridge (no parent broker) on a wider topic, such as a country root like `msh/CA/#`, and turn on **Lookup-only** in its **Settings → MQTT Bridge Configuration** (stored as `lookupOnly: true`).

A lookup-only bridge:

- **Stores NodeInfo only.** It keeps `NODEINFO_APP` packets and the identity fields of a node's own `MAP_REPORT_APP`. It drops text messages, positions (including a map report's position), telemetry, traceroutes and everything else, so no chat is stored and the database stays small.
- **Sends nothing.** It never uplinks or republishes, whatever **Mode** says, and it must be standalone.
- **Stays out of every view.** Its nodes do not appear in node lists, maps, the Dashboard, unified pages, reports or the packet monitor. It raises no notifications, wakes no automations, and runs no aircraft detection. The Dashboard sidebar still lists it with a **Lookup-only** badge, and **Settings** opens its configuration.
- **Is a donor only.** **Copy NodeInfo** lists it, marked **Lookup-only MQTT reference**, with the age of its row. NodeInfo Enrichment (and Auto-Enrichment) may use it to fill blank fields on your other sources. Real sources always rank before lookup-only sources as donors. Among lookup-only donors, the freshest row ranks first, then the one with more filled fields. The report, the Enrichment page and the Copy NodeInfo dialog show the donor's age, and hover text names which of your sources hold each value. It is never a copy or enrichment target, and it never creates a node on another source: only a node one of your sources already holds is filled.
- **Needs agreement on a key.** A lookup-only key is copied only when every lookup-only source (and every broker of one source) that holds a key for the node has the same key. If they differ, MeshMonitor skips the key and `hasPKC`, in auto and manual copies alike, flags the node, and reports `LOOKUP_ONLY_KEY_CONFLICT`. The check spans all lookup-only sources, including ones you cannot read.
- **Never replaces a public key.** A key learned from MQTT is not authenticated. A copy from a lookup-only source fills a blank key, but skips the key on a node that already has one, even when you pick the field by hand, and says so. Other blank fields still copy. To take the feed's key, delete the node (or clear its key) first.

**Additional brokers.** A lookup-only bridge can listen to up to 3 more upstream brokers besides its main one. Turn on **Lookup-only** and use **Additional brokers** in the bridge settings. All brokers share the source's topic list, connect subscribe-only, and feed one source. The form rejects more than 3, duplicate brokers and bad URLs. Passwords follow the main upstream's rules: they stay hidden, and a blank field keeps the saved value. Source status shows each broker's connection state without its URL. MeshMonitor stores one public key per node and broker, so it can spot two brokers that disagree. If a second broker delivers the same NodeInfo (same sender and packet ID) within 10 minutes, MeshMonitor does not ingest it again, but it still records that broker's key.

**Retention.** **Keep nodes for (days)** (`lookupRetentionDays`, 1 to 30, default 7) deletes this source's node rows, and anything stored for them on this source, once the feed has not updated them for that many days. The sweep runs hourly (first run 10 minutes after start) and visits each lookup-only source at most every 6 hours. Each visit deletes in batches until no old rows remain, for up to about a minute; if rows remain, the next hourly run continues. The time of the last sweep is saved in the database (`lookupRetentionLastRunAt`), so a restart or a settings save does not start an extra sweep. Only the lookup-only source's own rows are deleted.

Turning **Lookup-only** on for a bridge that already holds data asks you to confirm first: the next sweep deletes every node older than the retention window, with its messages, telemetry and traceroutes on this source.

**Scope warning.** A wide feed costs CPU and disk: Meshtastic measures `msh/US` alone at about 100 messages a second. The form warns, next to the topic list, when a topic is wider than one country: fewer than two fixed levels before the first wildcard (`#`, `msh/#`, `msh/+/#`), or exactly `msh/US/#` or `msh/EU_868/#`. It is a warning only; the save still goes through. `msh/CA/#` and `msh/US/TX/#` do not warn.

**Mesh impact.** None. A lookup-only bridge sends no packets, and enrichment from it writes only to MeshMonitor's database. Pushing a filled node to a radio stays the separate, opt-in **Push to device NodeDB** option.

## Keep automation traffic off the upstream broker

When a node has **OK to MQTT** turned on (`config.lora.config_ok_to_mqtt`), the firmware sets the `ok_to_mqtt` bit on every packet MeshMonitor sends through it. MeshMonitor cannot clear the bit on a single packet, so auto-acknowledge tapbacks and other automated replies get published upstream along with your own messages. This is by design: Meshtastic treats `ok_to_mqtt` as the node owner's privacy choice, and declined a per-packet override ([meshtastic/firmware#11994](https://github.com/meshtastic/firmware/issues/11994)).

Turn on **Don't uplink MeshMonitor automation traffic** in the bridge's **MQTT Bridge Configuration** section (stored as `dropAutomationUplinks: true`) to stop that. The bridge then skips any uplink packet that MeshMonitor's own automations sent:

- Auto-acknowledge (tapbacks and text replies), auto-responder, auto-welcome, auto-ping
- Scheduled auto-announce and its NodeInfo broadcasts
- Timer and geofence triggers
- Automation Engine actions (send message, tapback, node requests)
- Scheduled requests: auto-traceroute, key-repair NodeInfo exchanges, remote LocalStats, telemetry auto-retry, auto-favorite NeighborInfo, auto-enrichment NodeInfo pushes, waypoint rebroadcasts

Messages and requests you send by hand (the UI, the v1 API, the **Send Announcement** button) are not affected.

The packets still go out over LoRa and to the local broker, so nearby nodes and locally connected devices still see them. Only the upstream publish is skipped. Each skipped packet adds one to `uplinkAutomationDrops` in `/api/sources/:id/status`; the **MQTT Bridge Configuration** section shows it next to the `ok_to_mqtt` drop count.

The setting is off by default, so upgrading changes nothing.

::: warning Limits
- **Only this bridge's uplink.** If a node's own MQTT module publishes straight to the upstream broker, MeshMonitor never sees that publish and cannot stop it. No firmware fix is coming; to keep automation traffic off that path, turn off **OK to MQTT** on the node or uplink through this bridge instead of the node's own MQTT module.
- **Only MeshMonitor's own automations.** Other phone-API clients (the Android and Apple apps) still follow the node's setting.
- **Matched by sender and packet id for 30 seconds.** MeshMonitor remembers each automated send's id for 30 seconds (at most 512 per source). A copy that reaches the bridge later than that is uplinked as usual.
- **Admin packets are not tagged.** Remote-admin sends (favorite, ignore, reboot) are not covered.
:::

## Hop limit on delivery

::: tip Added in 4.6.3, extended in 4.14, split into raise + clamp in 4.17
The **Zero-hop injection** toggle shipped in 4.6.3 ([#3084](https://github.com/Yeraze/meshmonitor/issues/3084)). In 4.14 it became a numeric **hop-limit override** ([#4081](https://github.com/Yeraze/meshmonitor/issues/4081)). In 4.17 that single "set `hop_limit` to N" knob was split into two independent ones — a **clamp** that only lowers ([#5190](https://github.com/Yeraze/meshmonitor/issues/5190)) and a **raise** that only increases ([#5188](https://github.com/Yeraze/meshmonitor/issues/5188)) — because those are two different operator intents with different risk profiles.
:::

Both knobs live on the `mqtt_broker` source and both are **off by default**. With neither enabled, packets are forwarded byte-for-byte, exactly as before.

They apply to every path where this broker hands a packet to a radio:

- a radio (or sidecar) subscribed to the broker's MQTT listener, and
- a device connected to MeshMonitor over TCP whose source is linked to this broker, fed `ToRadio.mqttClientProxyMessage`.

They never apply to what MeshMonitor stores or re-publishes. The MeshMonitor database, the packet monitor, and the payload any attached `mqtt_bridge` sends upstream all keep the `hop_limit` the packet arrived with, so hop diagnostics stay accurate and the next broker in the chain sees the original value.

### Cap forwarded hop count (clamp)

`hop_limit = min(arrived, maximum)`. It can only ever make the mesh quieter.

Firmware without hop scaling — anything predating `HAS_VARIABLE_HOPS` — has no airtime governor of its own and can uplink broadcasts to MQTT at `hop_limit = 7`. Forwarding that into a dense local cluster costs a great deal of airtime for traffic that probably did not need to travel that far. The clamp trims it.

- **Maximum** — `0`–`7`. `0` is zero-hop injection: it mirrors [Meshtastic's public broker](https://meshtastic.org/docs/software/integrations/mqtt/), so devices see "no hops remaining" and skip the RF re-broadcast entirely. This is what the old zero-hop checkbox did, and it is still the right answer for a private broker bridged to a public upstream.
- **Exemptions** — per packet type. Exempt text messages if you want cross-mesh chat to keep its full arrived reach; exempt traceroutes if you use them for diagnostics across the bridge.

Leave the clamp **off** for a trusted infrastructure peer whose hop limits you want honored as sent.

Two details worth knowing:

- The clamp reads the **arrived** value, never `hop_start`. If an upstream neighbour running modern firmware already scaled a packet down to 2 before uplinking it, a clamp at 3 does nothing — the upstream's own governor already decided 2 was right, and honoring that is not a bypass. This is why "my clamp isn't firing on this packet" is usually correct behavior.
- An **encrypted payload has no readable packet type**, so exemptions cannot be evaluated for it. Those packets are always clamped.

### Raise hop count for backhaul

`hop_limit = max(arrived, target)`. It can only ever increase the hop budget.

::: warning This bypasses firmware hop scaling
Modern firmware (`HAS_VARIABLE_HOPS`) lowers `hop_limit` on Position, Telemetry, NodeInfo and NeighborInfo **specifically to cut airtime in dense meshes**, and that clamped value is what reaches MQTT. Raising it again re-injects reach the source radio deliberately trimmed.

Going from 1 hop to 3 turns roughly one retransmission into a flood across the receiving cluster — on a dense cluster, several times the airtime per forwarded packet, permanently, for every packet of those types from that source. Watch channel utilisation after enabling it and back it off if it climbs past your tolerance.

This is a managed-infrastructure knob: enable it when you have a specific backhaul objective and understand the cost. It is not a general "more reach is better" setting.
:::

- **Target** — `1`–`3`. Deliberately capped well below the protocol maximum; backhaul is local injection into the receiving cluster, not a wide-area flood.
- **Packet types** — Position, Telemetry, NodeInfo, NeighborInfo and Text messages, chosen individually. The first four are the ones firmware hop scaling lowers, so raising them undoes that scaling. **Text messages** (channel text and DMs, which share one packet type) are there for a different reason: to undo an upstream broker's zero-hop delivery (see the next section). Traceroutes cannot be raised, because a raised traceroute would no longer measure the real path.
- **Encrypted packets need a matching channel key.** A phone's MQTT client proxy uplinks packets encrypted, so the broker reads their packet type with the keys in the [channel database](/features/channel-database) (server-side decryption must be on). The packet goes out still encrypted; only its hop limit changes. A packet none of those keys opens has no readable type, so it is never raised (the clamp still applies).

Typical uses: a dense urban site whose NodeInfo is scaled to 1 hop needs 2 hops of spread at a rural peer site; MQTT-observed nodes from a neighbouring valley need to reach gateways a couple of hops into the local mesh.

::: warning Raising text is loud
Every text message and DM the broker hands to a radio then floods up to the target number of hops on your local mesh, and text packets are larger than position or telemetry. Raise text only if you really want that traffic on your air. Watch channel utilisation and turn it off if it climbs.
:::

#### Raising packets from mqtt.meshtastic.org

The official Meshtastic broker rewrites `hop_limit` to `0` on every packet it delivers. Together with the raise, that gives an asymmetry:

- **What you send up is not raised for anyone else.** The raise only changes what this broker hands to *your* radios. Bridges uplink the `hop_limit` a packet arrived with, and the official broker sets it to 0 again before delivering it to its other subscribers.
- **What comes down is raised for you.** Packets from the official broker arrive at 0. With the raise on for a packet type, they reach your radios at the target, so you undo the official broker's zero-hop rule on your own mesh.

That can be exactly what you want (nearby nodes get a few hops of spread) or exactly what you don't (foreign traffic re-flooding your air). It applies to every bridge attached to this broker unless you skip it per bridge.

#### Skip raise for one bridge

To raise traffic from a trusted backhaul but not from a public upstream on the same broker, open the public bridge's **Settings → MQTT Bridge Configuration** and tick **Skip raise on packets from this bridge** (stored as `skipRaise: true`). Packets that bridge brings in are never raised; the **clamp still applies** to them, because it is airtime protection. Other bridges, and devices publishing to the broker directly, are raised as before. Off by default, so upgrading changes nothing.

The broker recognises the bridge's packets by sender and packet id for 60 seconds after the bridge hands them over, on both delivery paths (MQTT subscribers and TCP-linked devices). A copy of the same packet that arrives through another route within that minute is not raised either.

### When both are on

The raise runs first, the clamp second:

```
hop_limit = min(max(arrived, raise_target), clamp_max)
```

The clamp is always the final airtime authority. A raise target above the clamp maximum is therefore suppressed, not honored — the editor warns you when you configure that combination.

### `hop_start` is never modified

Whatever either knob does, `hop_start` is left alone, so receivers can still compute "how far has this travelled" from `hop_start - hop_limit`. A raised `hop_limit` can exceed `hop_start`; firmware guards that comparison rather than computing a negative, so it degrades to "hops-away not updated", not to corrupt data.

### Stored config

The stored field is `hopLimitPolicy`:

```json
{
  "hopLimitPolicy": {
    "clamp": { "enabled": true, "max": 3, "exemptPortnums": [1] },
    "raise": { "enabled": true, "target": 2, "portnums": [4] }
  }
}
```

Sources saved before 4.17 carry the older scalar `downlinkHopLimitOverride` (or, before 4.14, the boolean `zeroHopInjection`). Both are still honored verbatim at runtime — nothing changes on the wire until you edit the source.

When you **open** such a source in the editor it loads as a **clamp** at the stored value, with the raise left off. The old scalar both raised and lowered every packet to N; the raise half is a deliberate bypass and is never switched on for you. If you were relying on it, enable the raise explicitly. The editor shows a notice explaining this. Saving writes only `hopLimitPolicy` and drops the legacy fields.

Topics outside the broker's `rootTopic`, non-decodable payloads, and packets already sitting at the target value are passed through unchanged.

## Comparison: embedded broker vs MQTT proxy sidecar vs node's built-in MQTT

| Concern | Node's built-in MQTT | MQTT Proxy Sidecar ([LN4CY](https://github.com/LN4CY/mqtt-proxy)) | **Embedded MQTT Broker** (this feature) |
|---|---|---|---|
| **Extra container** | No | Yes (one per node group) | No — runs inside MeshMonitor |
| **Where credentials live** | On every device | On the device (proxy reads them) | Once on the broker source; devices share creds |
| **WiFi required on device?** | Yes | No — works over Serial/BLE | Both paths supported (direct = WiFi, proxy = any) |
| **Filtering** | Limited (topic prefix, `ignoreMqtt`) | None — passthrough | **Per-bridge** allow/block lists + geo bbox, applied server-side |
| **Server-side ingestion** | None (mesh only sees the message after it lands locally) | None (sidecar is pure relay) | **Yes** — decoded NodeInfo/Position/Text/Telemetry persist under the broker's `sourceId` |
| **Multiple upstream brokers from one mesh?** | No (single config field) | No (single sidecar instance ≈ single upstream) | **Yes** — N bridges, each with independent filter rules |
| **Reliability** | Depends on node WiFi | Auto-restart via Docker | Auto-restart via Docker; broker survives bridge failures |
| **Recovery on broker outage** | Manual node restart | Manual sidecar restart | mqtt.js auto-reconnect with backoff |
| **Default-deny auth** | Per-device | Per-device | Broker refuses connections without configured username/password |
| **TLS** | Yes (on device) | Yes (on device + proxy) | **Plain TCP only in v1** (TLS / WSS deferred — track in [#3003](https://github.com/Yeraze/meshmonitor/issues/3003)) |
| **Hop limit on delivery** | n/a (no broker) | n/a (passthrough relay) | **Optional per broker** — clamp `hop_limit` down (0–7; 0 matches public-broker behavior) and/or raise it for backhaul (1–3) ([details](#hop-limit-on-delivery)) |
| **Operational visibility** | Limited firmware logs | Docker logs | Per-source `packetsIn / packetsIngested / packetsDropped / lastError` in `/api/sources/:id/status` |

### Plain-English summary

- **Node built-in MQTT** is fine if you have one node, one upstream broker, reliable WiFi, and no filtering needs.
- **MQTT Proxy Sidecar** is the right answer if you mostly want a Serial/BLE node to still reach MQTT, without writing any new MeshMonitor source config — the sidecar is essentially a "mobile app, but always on".
- **Embedded MQTT Broker** is the right answer when you want **selective bridging** (e.g. only forward msh/US/FL/PALM-BEACH traffic from `mqtt.meshtastic.org`, and only re-broadcast your own self-originated traffic), **multiple upstreams** from one local mesh, **server-side ingestion** (the bridged traffic shows up as MeshMonitor source data, not just relay-through), or you need **devices without WiFi** to publish to a broker that other LAN clients can also subscribe to. Both paths (direct TCP + client-proxy) work simultaneously — you can mix them on a per-device basis.
- **Standalone MQTT Bridge** (no parent broker) is the right answer when you _don't_ need a local broker at all: either because you just want to **monitor** an upstream broker like `mqtt.meshtastic.org` without hosting anything, or because you have a single BLE/serial Meshtastic device in `proxy_to_client` mode whose MQTT traffic should go **straight upstream** with no intermediate broker. It's a smaller surface area than a broker + attached bridge — one source, one outbound TCP connection, no listener port to expose.

## Why don't I see MQTT traffic? {#why-no-mqtt-traffic}

**The symptom:** a packet sent over MQTT never shows on your node's source, or it shows only when another node nearby repeats it over LoRa.

MeshMonitor does not filter MQTT packets out of a node source. If the node passes a packet to MeshMonitor, you see it. So the question is always: **did the packet reach the node, and did the node keep it?**

### How a node gets MQTT traffic

A node gets broker traffic in one of three ways. Know which one yours uses before you change anything.

| Path | "Proxy to Client" on the node | Who talks to the broker |
|---|---|---|
| **The node's own WiFi or Ethernet** | Off | The node. MeshMonitor plays no part. |
| **Client proxy through MeshMonitor** | On | MeshMonitor, through the MQTT source linked to the node's source. |
| **Client proxy through the [MQTT Proxy sidecar](/add-ons/mqtt-proxy)** | On | The sidecar container, attached to the source's Virtual Node. |

With **Proxy to Client** on, the node opens no broker connection of its own. It hands each publish to its client and waits for the client to hand broker traffic back. If no client does that job, the node gets nothing from the broker. A node paired with the official phone app works because the phone does that job.

### The node drops the packet

The firmware checks every packet that comes from the broker, on all three paths. It drops the packet when:

1. **The channel does not have Downlink Enabled.** Set it under **Device Configuration → Channels Configuration**: edit the channel and tick **Downlink Enabled**. It is off by default.
2. **The node does not have that channel.** The firmware matches the packet to a channel by name. No channel with that name means no delivery, and a channel with the right name but the wrong key cannot be decrypted.
3. **Ignore MQTT is on.** Turn it off under **Device Configuration → LoRa Radio Configuration**.

Two less common causes: the sender is on the node's ignore list, or the packet arrived unencrypted while the node's MQTT **Encryption Enabled** is on.

::: warning Downlink costs airtime
A node with Downlink Enabled sends each packet it accepts from the broker out over LoRa. On a busy public channel that is a lot of airtime for every node in range. If you only want to *see* broker traffic, use an [MQTT bridge source](#i-want-to-log-everything-on-the-broker) and leave downlink off.
:::

### Proxy to Client is on, but nothing is linked

This is the case behind most "only when another node repeats it" reports. The node waits for its client to carry MQTT, and MeshMonitor carries it only through a linked MQTT source. With no link:

- MeshMonitor does not publish the node's MQTT traffic. It passes each frame to the newest app connected to the source's Virtual Node, if there is one, and drops it otherwise.
- Nothing from a broker goes back to the node.

MeshMonitor tells you in three places:

- The source's card on the dashboard shows **MQTT not linked**.
- **Device Configuration → MQTT Module** shows **Proxy to Client is on, but nothing logs into MQTT for this node**.
- The container log has one line per connection that starts `MQTT client proxy:`.

![The MQTT not linked badge on a source card, closed and open](/images/features/5013-mqtt-not-linked-card.png)

To fix it:

1. If you have no MQTT source yet, add one: **Dashboard → Sources → Add Source**, then pick **MQTT Bridge (forward to/from an upstream broker)** for an outside broker, or **Embedded MQTT Broker (devices connect here)** to host one. See [Quick setup](#quick-setup).
2. Open the node's source and go to **Device Configuration → MQTT Module**.
3. In **Quick configure from a MeshMonitor MQTT source**, pick the bridge or broker. This fills in the form and stages the link between the two sources.
4. Save. MeshMonitor sends the node its new MQTT settings, then links the sources. **Dismiss** instead undoes both.
5. Check that the channel has **Downlink Enabled** and that **Ignore MQTT** is off.
6. Send a test packet from a node that reaches the broker only over MQTT.

A link to a source that has since been deleted or disabled counts as no link.

**If you run the MQTT Proxy sidecar**, you need no link, and you can ignore both warnings. MeshMonitor cannot tell a sidecar from any other app on the Virtual Node until the sidecar passes a broker packet to the node. Once it does, the warnings clear by themselves. Do not use a linked source and a sidecar for the same node.

**If you do not want MeshMonitor to carry MQTT**, turn **Proxy to Client** off. This works only for a node with its own WiFi or Ethernet.

### I want to log everything on the broker

Do not use a radio for this. A node's downlink is filtered by channel, key and the Ignore MQTT flag, and by what the firmware chooses to keep. It will never be a full record of the broker.

Add an **MQTT Bridge** source that points at the broker and topic. MeshMonitor then reads the broker itself and stores what it decodes, with no node involved. To decrypt packets on a private channel, add that channel's key to the **Channel Database**.

### Tell the cases apart

Add an MQTT bridge source for the same broker and topic, turn on packet capture in its [Packet Monitor](/features/packet-monitor#mqtt-sources), and send one test packet from a node that reaches the broker only over MQTT. Then look for that packet in both Packet Monitors.

| Bridge source | Node's source | What it means |
|---|---|---|
| Shown | Shown, marked as MQTT | It works. |
| Shown | Shown, not marked as MQTT | The node heard it over LoRa from another node, not from the broker. Treat it as the row below. |
| Shown | Missing | The broker has it and the node does not. If Proxy to Client is on, [link an MQTT source](#proxy-to-client-is-on-but-nothing-is-linked). Then check [the three drop rules](#the-node-drops-the-packet). |
| Missing | Missing | The packet did not reach the broker under a topic the bridge subscribes to. Check the sender's uplink and the bridge's topics. |

If a source is linked and the packet is still missing, set `LOG_LEVEL=debug` and look for `MQTT link: injected broker message to device` with the packet's id. If the line is there, MeshMonitor gave the packet to the node and the node dropped it. If it is not, [open an issue](https://github.com/Yeraze/meshmonitor/issues) with the log.

## Troubleshooting

### "Proxy to Client is on, but nothing logs into MQTT for this node" (yellow banner on Device Configuration → MQTT) {#proxy-on-nothing-linked}

`proxy_to_client_enabled` is set on the firmware, but the Meshtastic source has no `mqttLink` to an existing, enabled MQTT source. The source's dashboard card shows **MQTT not linked** for the same reason. MeshMonitor will silently drop the proxy publishes, and the node gets nothing from the broker, unless:
1. **The node has WiFi or Ethernet:** turn **Proxy to Client** off and save. The node then logs into the broker by itself with its MQTT Module settings. No bridge or broker needed. See [Your node logs into MQTT by itself](/features/mqtt-setups#node-direct). (A node with no network of its own doesn't get this option.) **Or**
2. You pick an MQTT source in the **Quick Configure** dropdown on Device Configuration → MQTT and save (the save also stamps the link). A bridge with no parent broker is a [proxy login](/features/mqtt-setups#proxy-login); an embedded broker keeps the traffic on your server. **Or**
3. You have the [MQTT Proxy Sidecar](/add-ons/mqtt-proxy) attached to this source's Virtual Node Server, which publishes to its own configured upstream.

See [Why don't I see MQTT traffic?](#why-no-mqtt-traffic) for the full list of causes and a test that tells them apart.

### Broker has `clientCount: 0` but I configured a device

- Confirm port 1883 is exposed on the container (`docker port meshmonitor | grep 1883`).
- Confirm the device's `mqtt.address` resolves to the MeshMonitor host's LAN IP (not `localhost` from the device's perspective).
- Confirm the device's MQTT credentials match the broker source's `auth.username` / `auth.password`.
- The broker enforces default-deny auth: connections without configured credentials are rejected. Check the device's MQTT log for "Connection refused: Bad username or password" — if firmware logs aren't visible, watch the broker's `lastError` field on `/api/sources/:id/status`.

### A known node is missing from the map / messages, but its packets show up as "geo-ignored"

MeshMonitor supports a per-source **geo-ignore** membership model for MQTT: nodes reporting a position outside your configured coverage area can be automatically ignored so noisy public/community brokers don't flood your map with distant traffic. If a node you expect to see is missing:

- Check the [MQTT Packet Monitor](/features/packet-monitor#mqtt-sources) — copies dropped by this filter are still captured and flagged with a `geo-ignored` outcome badge, so you can confirm this is what happened to a specific packet.
- Review and manage the resulting entries in this source's **Edit Source → Automation → Ignored Nodes** list — geo-ignored nodes show a **Geo filter** badge (as opposed to a manually-ignored node), and can be un-ignored from there like any other ignored node.
- A node that moves back inside the coverage area is automatically un-ignored on a later packet — you don't need to intervene unless you want to.

### `packetsIn` climbing, `packetsIngested` stays low

Most upstream traffic and most device-publish traffic is encrypted at the channel-payload level (e.g. `LongFast` PSK). MeshMonitor doesn't have those PSKs at the broker level, so the packets get **republished** (they reach other devices and bridges) but **not ingested into the DB**. `packetsDropped` counts these. This is normal — only decodable packets (NodeInfo, unencrypted Position/Telemetry, etc.) end up in `nodes` / `messages` tables under the broker's sourceId.

### Bridge reports `lastError: "Bad username or password"`

The credentials configured on the bridge don't match what the upstream accepts for an MQTT subscriber. For `mqtt.meshtastic.org`, the public subscriber credentials are `meshdev / large4cats` ([Meshtastic public MQTT docs](https://meshtastic.org/docs/configuration/module/mqtt/#connect-to-the-default-public-server)). Other community brokers may use uplink-only credentials that don't work for raw MQTT subscribers; check with the operator.

### Bridge shows "Login rejected", or "N gateways rejected"

A rejected login does not fix itself, so a bridge stops retrying it. Each upstream connection counts on its own, and five rejections in a row (CONNACK 4 or 5) stop that connection:

- **The subscriber connection** — the card reads **Login rejected** with a **Connect** button. Intake from the upstream broker halts. Per-gateway publishers that the broker still accepts keep publishing.
- **One gateway's publisher** (`per_gateway` forwarding) — the card shows **N gateways rejected** and a **Retry** button. The tooltip lists the gateway ids for viewers who may read the source's nodes. Only those gateways stop; the bridge and the other gateways carry on. This is what you see when a broker refuses one Client ID.

A stopped connection drops the uplink packets it would have carried. They are counted (`uplinkAuthStoppedDrops` on the status), never queued, and never sent later.

To start again, fix the credentials or the broker's rules and save the source, or click **Connect** / **Retry**. Either gives each stopped connection five fresh attempts; connections that are working are left alone. A save that changes nothing (a rename, say) does not restart the bridge. A restart of MeshMonitor also gives five fresh attempts: the count is kept in memory, not in the database.

A broker that keeps evicting a connection also stops it (see the next section). Any other failure — broker down, network drop, TLS error — keeps retrying on the normal backoff (1 second, doubling to 60 seconds) and never stops.

### Bridge shows "Stopped: evicted", or the logs say "duplicate Client ID signature"

An eviction is a session the upstream broker closes within seconds of accepting it, with no error on MeshMonitor's side. It almost always means another client holds the same Client ID or login, and the broker drops one session each time the other connects. The two then take turns evicting each other for ever. Likely causes:

- **Another bridge source** on the same parent broker and upstream URL, in `per_gateway` mode. Both connect under the same `!<hex>` Client IDs. The bridge settings page warns when it sees this.
- **A per-username connection cap** on the broker. `per_gateway` mode opens one connection for the bridge plus one for each local gateway that sends a packet, all with the same login. If the broker allows one connection per user, switch to **Single** and set a **Client ID** (below).
- **The gateway node itself**, if its own MQTT module publishes to the same broker.
- **Another MeshMonitor instance** using the same Client ID.

After **5 evictions in 10 minutes** a connection stops reconnecting. The subscriber connection reads **Stopped: evicted** on the card, with a **Connect** button; a gateway publisher stops on its own and the bridge keeps running. Remove the other client, then save the source or click **Connect** / **Retry**. A restart of MeshMonitor also starts a fresh count.

### Upstream Client ID in Single mode

Some community brokers accept only Client IDs of the form `!xxxxxxxx` (8 hex digits) and refuse MeshMonitor's default `mm-bridge-…` ID with CONNACK 4. In **Single** mode the bridge settings page has an optional **Upstream Client ID** field for this. MeshMonitor uses it as typed, with no random suffix, so the broker sees one connection from MeshMonitor. **Use the parent broker's gateway ID** fills in the gateway ID shown on the parent broker source.

The ID must not match one that another client uses on that broker (your radio's own MQTT module, another MeshMonitor, or another bridge source), or the broker evicts one of them. Leave it blank to keep the default.

### Uplink packets dropped while disconnected

A packet that should go upstream while the bridge's upstream connection is down is dropped, not queued. The count shows on the bridge settings page as **Dropped while the upstream connection was down** (`uplinkDisconnectedDrops` on the status), and the log notes it once each time the connection goes down. If this number climbs, check the card and the logs for an eviction loop or a broker that is down.

### Deleting the broker source

Deleting an `mqtt_broker` that has dependent `mqtt_bridge` sources pointing at it **auto-detaches** the bridges instead of refusing the delete ([issue #3134](https://github.com/Yeraze/meshmonitor/issues/3134)). Each dependent bridge has its `brokerSourceId` cleared (it becomes a **standalone** bridge), and any enabled bridge is restarted with the new config; then the broker is removed. Standalone bridges are valid — they keep ingesting upstream and can still act as `mqttLink` client-proxy targets.

If you also want the dependent bridges gone, delete them after the broker, or before — bridges don't require a parent.

::: warning Pre-4.7 behavior
Releases that shipped before the standalone-bridge feature refused this delete with a `409 Conflict` listing the dependent bridges. Repoint or delete those bridges first when running an older version.
:::

## Limitations (v1)

- **TLS / WSS not supported** — listener is plain TCP MQTT 3.1.1 only. Deploy behind a TLS-terminating reverse proxy if you need encrypted device → broker.
- **Single shared credential per broker** — no per-device usernames in v1.
- **No persistence layer for retained messages** — the broker is ephemeral in-memory (Aedes default).
- **No MQTT 5.0** — the firmware speaks 3.1.1 anyway, so this only matters if you have non-Meshtastic MQTT clients that require v5.

## Related

- [Multi-Source Architecture](/features/multi-source) — the source-row model the broker plugs into
- [Device Configuration → MQTT](/features/device#mqtt-configuration) — the firmware-side fields and the **Quick Configure** dropdown
- [MQTT Client Proxy (sidecar)](/add-ons/mqtt-proxy) — the LN4CY-maintained alternative for Serial/BLE-only deployments
- [Docker Configurator](/configurator) — generate a `docker-compose.yml` with the right port already exposed
- [Meshtastic MQTT Module documentation](https://meshtastic.org/docs/configuration/module/mqtt/) — upstream documentation for `proxy_to_client_enabled` and the firmware-side knobs
- [`MqttClientProxyMessage` protobuf definition](https://github.com/meshtastic/protobufs/blob/master/meshtastic/mesh.proto) — wire format for the proxy path
- [`ServiceEnvelope` protobuf definition](https://github.com/meshtastic/protobufs/blob/master/meshtastic/mqtt.proto) — wire format for MQTT-published Meshtastic packets
