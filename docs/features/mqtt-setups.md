# MQTT Setup Guide

This guide walks through the MQTT setups people ask about most, start to finish. For every option on its own, see the [Embedded MQTT Broker & Bridge](/features/mqtt-broker) reference, and for each setting on the node, [MQTT Configuration](/features/device#mqtt-configuration).

0. [Your node logs into MQTT by itself](#node-direct), with no MeshMonitor broker or bridge, or [MeshMonitor logs in for it](#proxy-login) (a proxy login, for a node with no network of its own)
1. [One node to an upstream server](#setup-1-one-node-to-an-upstream-server), with filters such as keeping automation traffic off it
2. [Several nodes to an upstream server](#setup-2-several-nodes-to-an-upstream-server)
3. [One node to several upstream servers](#setup-3-one-node-to-several-upstream-servers)

Read [The parts and which way traffic flows](#the-parts-and-which-way-traffic-flows) first. Nearly every MQTT problem comes from a part doing something its owner did not expect, most often putting broker traffic on the air.

The bridge's configuration page links to this guide and to the broker reference:

![MQTT Bridge Configuration with links to the setup guide](/images/features/5013-mqtt-docs-links.png)

## Which setup do I need? {#which-setup}

| You want | Use | MeshMonitor MQTT sources needed |
|---|---|---|
| Your node to log into a broker, the way any WiFi gateway node does | [Your node logs into MQTT by itself](#node-direct) | **None** |
| A node with no WiFi or Ethernet (USB, serial, BLE) on MQTT | A [proxy login](#proxy-login): **Proxy to Client** on the node, and MeshMonitor logs in for it, the way the phone app does. Or the [MQTT Proxy add-on](/add-ons/mqtt-proxy) | One MQTT Bridge source with no parent broker, or none with the add-on. **No broker needed.** |
| To watch a broker's traffic in MeshMonitor, with no radio | A standalone **MQTT Bridge** in **Subscribe only** ([Monitor or bridge?](#the-parts-and-which-way-traffic-flows)) | One bridge |
| MeshMonitor to filter or combine several nodes' MQTT traffic | [Setup 1](#setup-1-one-node-to-an-upstream-server), [2](#setup-2-several-nodes-to-an-upstream-server) or [3](#setup-3-one-node-to-several-upstream-servers) | A broker and one or more bridges |

::: warning Ask the broker's operator first
From the second row on, MeshMonitor itself connects to the broker. Many community meshes count any such connection as a **bridge**, even one that only listens, and allow it only with their approval. A node logging in by itself is a normal gateway, but most community brokers still give out their own login and root topic. Ask before you connect. See [Bot, Script and Add-on Etiquette](/features/bot-etiquette).
:::

## Your node logs into MQTT by itself {#node-direct}

**Goal:** your node connects to a broker over its own WiFi or Ethernet. MeshMonitor only writes the settings to the node. Nothing in MeshMonitor connects to the broker, so there is no bridge.

```
node ──(its own WiFi / Ethernet)──▶ broker
```

**You need:** a node with WiFi or Ethernet (MeshMonitor reaches it over TCP), and the broker's address, login and root topic from its operator.

### Steps

1. **Remove any MeshMonitor MQTT path for this node.**
   - On the node's source, **Device Configuration → MQTT Module → Quick configure from a MeshMonitor MQTT source**: leave it unpicked, and make sure the source isn't linked to a broker or bridge (**Sources → Edit → Bridge MQTT proxy to** is empty).
   - If you made an **MQTT Bridge** or **Embedded MQTT Broker** source only for this, disable or delete it from its card's menu on the Dashboard.
2. **Set the MQTT Module** (**Device Configuration → MQTT Module**):

   | Setting | Set it to |
   |---|---|
   | **Enable MQTT** | On |
   | **MQTT Server Address** | The broker's address, as `host` or `host:port` |
   | **TLS Enabled** | On if the broker uses TLS (usually port 8883) |
   | **MQTT Username / Password** | The login the operator gave you |
   | **MQTT Root Topic** | The root topic the operator gave you, for example `msh/US/FL` |
   | **Encryption Enabled** | On, unless the operator asks otherwise |
   | **JSON Enabled** | Off, unless the operator asks for JSON |
   | **Proxy to Client** | **Off**. On would make the node hand MQTT to MeshMonitor instead of connecting itself. |
   | **Map Reporting** | Only if you want the node on the broker's map |

3. **Pick the channels** (**Device Configuration → Channels Configuration**), on each channel:
   - **Uplink Enabled:** on for the channels the operator wants on the broker, off for the rest.
   - **Downlink Enabled:** **off**, unless the operator asks for it. With it on, your radio transmits broker traffic over the air.
4. **Check the LoRa settings** (**Device Configuration → LoRa Radio Configuration**):
   - **OK to MQTT:** on, so other nodes' gateways may forward this node's packets to MQTT. Which channels your own node publishes is set by **Uplink Enabled** above.
   - **Ignore MQTT:** your choice. On, the node ignores packets other nodes heard over MQTT.
5. **Save.** The node reboots and connects.
6. **Check.** Ask the operator whether your gateway shows up, or look for your node on their map. MeshMonitor can't see the node's own broker connection; its source card shows only the node.

**What you see in MeshMonitor:** the same as before, from what the node hears and sends. There is no MQTT card on the Dashboard, because MeshMonitor isn't connected to the broker. Its traffic doesn't appear in MeshMonitor, except packets your node receives over the air.

**No WiFi or Ethernet?** The node can only reach MQTT through **Proxy to Client**, which needs something in the middle: the Meshtastic phone app, the [MQTT Proxy add-on](/add-ons/mqtt-proxy), or a MeshMonitor broker or bridge ([Setup 1](#setup-1-one-node-to-an-upstream-server)). Check with the broker's operator which of those they allow.

## MeshMonitor logs in for your node (proxy login) {#proxy-login}

**Goal:** a node with no WiFi or Ethernet of its own (USB, serial, BLE) gets on MQTT. With **Proxy to Client** on, the node hands its MQTT traffic to MeshMonitor, and MeshMonitor logs into the broker for it, the way the Meshtastic phone app does. You don't need an embedded broker or a broker-and-bridge pair for this.

```
node ──(USB / serial / BLE / TCP)──▶ MeshMonitor ──(proxy login)──▶ broker
```

MeshMonitor holds the login in an **MQTT Bridge** source with **no parent broker**. The source type is called a bridge, but used this way it carries only this node's traffic: it's a login on the node's behalf, not a link between two brokers.

### Steps

1. **Add the login.** **Dashboard → Sources → Add Source → MQTT Bridge**. Leave **Parent broker** empty. Enter the broker's address, login and root topic from its operator.
2. **Keep its topics narrow.** Subscribe only to the topics this node uses, such as your root topic and channel (`msh/US/FL/2/e/LongFast/#`), not a whole region. Whatever it subscribes to is stored in MeshMonitor and offered to the node.
3. **Link the node.** On the node's source, **Device Configuration → MQTT Module → Quick configure from a MeshMonitor MQTT source**, pick the login (listed as **proxy login → upstream**), turn on **Proxy to Client**, and save.
4. **Set the channels and LoRa settings** as in [steps 3 and 4 above](#node-direct): Uplink on the channels the operator wants, Downlink off unless asked, OK to MQTT on.

**On the Dashboard** you see the login as its own source card, and the node's card shows the **Client proxy** badge.

**Filters:** a node linked straight to a bridge skips the bridge's uplink filters and `ok_to_mqtt` check. The node's own settings still decide what it publishes. To filter in MeshMonitor, use [Setup 1](#setup-1-one-node-to-an-upstream-server) instead.

::: warning Still ask the broker's operator
To the broker, a proxy login is MeshMonitor connecting, not the radio. Some meshes count any connection from MeshMonitor as a bridge, even this one. Ask before you connect, and use the login they give you.
:::

## The parts and which way traffic flows

Four parts can carry MQTT traffic. Each one moves it in a fixed direction:

| Part | Where it lives | Takes traffic from | Sends traffic to | Can it put packets on the air? |
|---|---|---|---|---|
| **Node MQTT module** | On the radio, **Device Configuration → MQTT Module** | The mesh, and the broker it connects to | The broker, and the mesh | **Yes.** It transmits a broker packet when the channel has **Downlink Enabled**. |
| **Embedded MQTT Broker** source | Inside MeshMonitor | Nodes and other MQTT clients that connect to it, and its bridges | Every client subscribed to the topic, its bridges, and linked nodes | Not by itself. It hands packets to radios, and they decide. |
| **MQTT Bridge** source | Inside MeshMonitor | One upstream server (**downlink**) and its parent broker (**uplink**) | Its parent broker (downlink), and the upstream server (uplink) | Not by itself. Only through the broker or a linked node. |
| **MQTT source link** ("Proxy to Client") | Between a node source and a broker or bridge | The node, over its connection to MeshMonitor | The linked broker or bridge, and back to the node | **Yes**, through the node, as above. |

Two rules follow from this table:

- **Watching traffic never needs a radio.** A bridge source reads an upstream server and stores what it decodes. Nothing it receives reaches the air unless it has a parent broker with radios behind it, or a node is linked to it.
- **Only a radio transmits.** Every path to the air ends at a node that accepts a broker packet on a channel with **Downlink Enabled**. Turn that off and the node still uplinks, but nothing from the broker goes out over LoRa.

::: tip Monitor or bridge? Decide first
- **Monitor only** (log the upstream server, keep it off your air): use a bridge with no parent broker, or leave **Downlink Enabled** off on your nodes' channels.
- **Bridge into the mesh** (upstream packets should be transmitted locally): needs a broker, a node with Downlink Enabled, and a hop limit you have chosen. See [How much airtime downlink costs](#how-much-airtime-downlink-costs).
:::

### What the source card badge means

Each MQTT source's card on the dashboard shows an icon for which way its traffic moves. Hover it for the full description. MeshMonitor works this out from the source's settings and the sources you can see:

![Dashboard source cards with MQTT direction badges](/images/features/5794-mqtt-direction-badges.png)

| Icon | Badge | Shown on | Meaning |
|---|---|---|---|
| Eye | **Monitor only** | Bridge, MeshCore MQTT source | Receives and stores traffic. Nothing it receives reaches your nodes or the air. A bridge reads this way when it has no parent broker and no node is linked to it, in any mode but publish-only (which then has nothing to publish and shows no badge). |
| Up arrow | **Uplink** | Bridge, broker | Publishes local traffic to the upstream server. Nothing comes back. |
| Down arrow | **Downlink** | Bridge, broker | Hands upstream traffic to your local nodes. |
| Up-and-down arrow | **Uplink + Downlink** | Bridge, broker | Both of the above. |
| House | **Local only** | Broker | Relays between the nodes and clients connected to it. No bridge links it to an upstream server. |
| Chain link | **Client proxy** | Node source | MeshMonitor logs into MQTT for the node through its **MQTT source link**: a [proxy login](#proxy-login) when that's a bridge with no parent broker, or your own embedded broker. |

**Downlink** and **Uplink + Downlink** are drawn in the warning colour, because only those paths can lead to a transmission. Even then, a node transmits a broker packet only on a channel with **Downlink Enabled**, and the badge cannot see that setting. A broker's badge comes from its bridges; a node that connects to the broker directly does not change it. A bridge in **Monitor only** still publishes the messages you send through it with MQTT-native send.

The badge counts only sources you can see. If you cannot see every source, **Monitor only** and **Local only** describe what your sources link to, not the whole system.

### How a node reaches the broker

A node connects to MeshMonitor's broker in one of two ways. Use one or the other per node, never both:

| How | Node settings | MeshMonitor settings | Use it when |
|---|---|---|---|
| **Direct** | MQTT Module on, **Proxy to Client** off, address = MeshMonitor's host and broker port, broker username and password | Port `1883` published from the container | The node has its own WiFi or Ethernet and can reach the MeshMonitor host |
| **Client proxy** | MQTT Module on, **Proxy to Client** on | Link the node's source to the broker: **Device Configuration → MQTT Module → Quick configure from a MeshMonitor MQTT source** | The node talks to MeshMonitor over TCP, serial or BLE, or cannot reach port 1883 |

With **Proxy to Client** on, the node opens no broker connection of its own. If nothing is linked, its MQTT traffic goes nowhere; see [Why don't I see MQTT traffic?](/features/mqtt-broker#why-no-mqtt-traffic).

::: warning One MQTT path per node
Do not point a node's MQTT module at the upstream server while MeshMonitor also bridges that node's traffic upstream, and do not run the [MQTT Proxy sidecar](/add-ons/mqtt-proxy) on a node that is also linked to a broker. Each path publishes its own copy and skips the other's filters.
:::

## Setup 1: One node to an upstream server

**Goal:** one node's traffic reaches an upstream server such as `mqtt.meshtastic.org`, filtered by MeshMonitor, and (if you want) upstream traffic reaches the node.

```
node ──(direct or client proxy)──▶ Embedded Broker ──▶ Bridge ──▶ upstream server
     ◀── (Downlink Enabled only) ───               ◀──        ◀──
```

This setup is for **filtering** the node's traffic. If you only want the node on MQTT, a [proxy login](#proxy-login) is enough. To filter, use a **broker and an attached bridge**, not a bridge alone. A node linked straight to a bridge (no broker) gets only **Don't uplink MeshMonitor automation traffic**. It skips the uplink channel and topic filters and the `ok_to_mqtt` check.

### Steps

1. **Create the broker.** **Dashboard → Sources → Add Source → Embedded MQTT Broker (devices connect here)**. Set a username and password. Leave the root topic at `msh` unless your nodes use another.
2. **Create the bridge.** **Add Source → MQTT Bridge (forward to/from an upstream broker)**. Set **Parent broker** to the broker from step 1, then the upstream URL, credentials and topics. Subscribe as narrowly as you can, for example `msh/US/FL/#` rather than `msh/US/#` ([why](/features/mqtt-broker#scope-your-subscriptions)).
3. **Connect the node** to the broker, [directly or through the client proxy](#how-a-node-reaches-the-broker).
4. **Choose the channels.** On the node, under **Device Configuration → Channels Configuration**, tick **Uplink Enabled** on each channel you want published. Tick **Downlink Enabled** only if upstream traffic should be transmitted on your mesh.
5. **Set the filters** on the bridge's **Settings → MQTT Bridge Configuration** page. See the next section.
6. **Test.** Turn on packet capture in the bridge's [Packet Monitor](/features/packet-monitor#mqtt-sources), send a message on an uplinked channel, and check that it appears.

### Filters worth turning on

| Setting | Where | What it does |
|---|---|---|
| **Don't uplink MeshMonitor automation traffic** | Bridge → Forwarding | Keeps auto-acknowledge tapbacks, auto-responder replies, announcements, Automation Engine sends and scheduled requests off the upstream server. They still go out over LoRa. Messages you send by hand are not affected. [Details](/features/mqtt-broker#keep-automation-traffic-off-the-upstream-broker) |
| **Uplink only these channels** | Bridge → Publish (outgoing) | Publishes only the channels you tick, whatever the node uplinks. |
| **Publish topic filter** | Bridge → Advanced: topic filter | Allow or block upstream publishes by topic pattern. |
| **Block specific topics** | Bridge → Subscribe (incoming) | Drops upstream topics you subscribed to but do not want, such as a neighbouring region. |
| **Restrict to geographic bounding box** | Bridge → Subscribe (incoming) | Stops upstream position packets from outside an area being handed to your broker and radios. |
| **Mode** | Bridge → Forwarding | **Publish only** sends up and never brings anything down. **Subscribe only** brings down and never sends up. |

::: tip Why automation filtering matters
A node with **OK to MQTT** on marks every packet it sends as fine to publish, including MeshMonitor's automated replies. On a busy channel, Auto Acknowledge alone can publish a tapback for every message it answers. **Don't uplink MeshMonitor automation traffic** is the only setting that stops these, and it works only on traffic that passes through the bridge. A node whose own MQTT module connects straight to the upstream server bypasses it.
:::

The bridge also honours each packet's **OK to MQTT** setting. It publishes a packet only when the sender allowed it, and **drops encrypted packets it cannot read**. If a channel's packets never reach the upstream server, add that channel's key to the [Channel Database](/features/channel-database) so the bridge can read the setting. A node's own **map report** (what public maps such as the Meshtastic map use for its position) has no OK to MQTT setting; its opt-in is the node's **Map Reporting** option, so the bridge always passes it through. **Uplink all packets (ignore ok_to_mqtt bit)** turns the check off; use it only on a private server whose gateways have all agreed.

## Setup 2: Several nodes to an upstream server

**Goal:** several of your nodes share one upstream connection.

```
node A ──┐
node B ──┼──▶ Embedded Broker ──▶ Bridge ──▶ upstream server
node C ──┘
```

Set it up as in [Setup 1](#setup-1-one-node-to-an-upstream-server) with one broker and one bridge, then connect each node to the broker. Keep **Upstream identity** at **Per-gateway** so each node publishes under its own ID, as it would on its own.

### What the broker does with your nodes' traffic

The broker sends every packet to **every subscribed client**, your own nodes included. So:

- **Node A's uplink is delivered to node B.** If B has **Downlink Enabled** on that channel, B transmits it on B's part of the mesh. That is useful when A and B serve separate areas with no RF path between them: MQTT joins them. When A and B can hear each other, it is wasted airtime.
- **The same packet reaches the upstream server several times** when more than one of your nodes hears it over LoRa and uplinks it. Each copy carries its gateway ID. That is normal MQTT behaviour, and MeshMonitor stores one copy per source.
- **A node gets its own packets back.** The firmware recognises them and drops them.

### Keeping the air quiet

Meshtastic firmware drops a packet it has already seen, so a node that heard a packet over LoRa does not transmit it again when the broker delivers it. Nodes that **cannot** hear each other will each transmit it. Decide which nodes should inject broker traffic:

- **Nodes in RF range of each other:** enable **Downlink Enabled** on at most one of them, or none.
- **Nodes in separate areas:** enable it where you want the other area's traffic heard.
- **On the broker,** set **Hop limit on delivery to radios → Cap forwarded hop count** to `0`. Every injected packet is then transmitted once by the node that receives it and not repeated by its neighbours. This matches `mqtt.meshtastic.org`. See [How much airtime downlink costs](#how-much-airtime-downlink-costs).

## Setup 3: One node to several upstream servers

**Goal:** one node publishes to several upstream servers, for example a regional community server and `mqtt.meshtastic.org`, with different filters for each.

```
                       ┌──▶ Bridge 1 ──▶ regional server
node ──▶ Embedded Broker
                       └──▶ Bridge 2 ──▶ mqtt.meshtastic.org
```

Create one broker, connect the node to it, and add **one bridge per upstream server**, each with that broker as **Parent broker**. Each bridge has its own topics, filters and mode. The node publishes once, and each bridge decides what to send to its server.

### What happens to traffic

- **Uplink:** each bridge publishes your node's packets to its server. That costs internet bandwidth, not airtime.
- **Downlink:** each server's traffic comes down through its bridge into the broker and on to your node. If both servers carry the same packet, the node receives it twice and the firmware drops the second copy. It is transmitted at most once.
- **Bridges do not relay each other.** Traffic bridge 1 brings down from the regional server is **not** sent up to `mqtt.meshtastic.org` by bridge 2, and the reverse. Each bridge sends upstream only traffic that started on your side. The bridge's settings page counts the packets it held back as **Not relayed so far**. To relay one server into another on purpose, tick **Relay traffic from other bridges** on that bridge. [Details](/features/mqtt-broker#bridges-do-not-relay-each-other)

### Recommended settings

| Server | Mode | Notes |
|---|---|---|
| A public server you only publish to | **Publish only** | Nothing comes down, so nothing from it reaches your air. |
| A public server you also want to watch | **Bidirectional** and **Skip raise on packets from this bridge** | Its traffic is never given more hops than it arrived with. Leave **Downlink Enabled** off on the node if you only want to watch. |
| A trusted regional or private server | **Bidirectional** | Use a narrow subscription and the bounding box. |

- Turn on **Don't uplink MeshMonitor automation traffic** on **every** bridge. It is a per-bridge setting.
- **Do not point two bridges at the same server** with **Upstream identity** set to Per-gateway. Both bridges would connect with the same client IDs (the broker's gateway ID and your nodes' IDs), and the server would keep disconnecting one to let the other in. Use one bridge per server.

## How much airtime downlink costs

Every broker packet a node accepts is a LoRa transmission, and every hop repeats it. A packet with 3 hops left can be sent by the node and then repeated by up to three more layers of neighbours. On a busy public server that is thousands of packets an hour.

The broker's **Hop limit on delivery to radios** settings decide how far injected packets travel:

| Setting | Effect | Use it when |
|---|---|---|
| Neither on | Packets keep the hop limit they arrived with. `mqtt.meshtastic.org` delivers everything at 0. | Every upstream server already sets a hop limit you accept. |
| **Cap forwarded hop count** at `0` | Each injected packet is transmitted once and not repeated. | Almost always. It matches the public server. |
| **Cap forwarded hop count** at `1`–`3` | Neighbours repeat it up to that many times. | You want broker traffic to spread a little past the receiving node. |
| **Raise hop count for backhaul** | Increases the hop limit on the packet types you pick. | A trusted backhaul link between your own sites. Never for a public server; use **Skip raise on packets from this bridge** on those bridges. [Details](/features/mqtt-broker#raise-hop-count-for-backhaul) |

The settings change only what radios receive. What MeshMonitor stores, and what a bridge sends upstream, keep the original hop limit.

## Finding a root topic {#finding-a-root-topic}

Public servers group traffic under a root topic, such as `msh/US/WA`. A good root keeps your area's traffic and drops the rest. **Find topics** lists the roots that are in use on a server, so you do not have to guess.

It sits next to every root field: the Device Config MQTT root, the remote-admin MQTT root, a bridge's upstream topics, and the root of a saved broker preset (admins).

1. Fill in the broker address first. Add the login if the server needs one.
2. Select **Find topics**. The **Search under** box starts at your radio's region, for example `msh/US`. Edit it to search somewhere else.
3. Select **Listen for 60 seconds**. Rows appear as MeshMonitor hears them. **Stop** ends the search early and keeps what it heard.
4. Select a row. This fills the root field and closes the sheet. It does not save. Use the form's normal **Save** when you are ready.

The sheet shows three lists:

- **Suggested**: the region, and the country or subdivision rows that fit what was heard.
- **Community**: entries from a built-in list of known community roots that serve your area. They show even when nothing was heard, marked **not heard**.
- **Heard on the broker**: every root that was active, with node and message counts. A **retained** badge means only stored messages were seen, so the root may be old. **at least** means the count stopped early: very busy roots are cut after 300 packets.

Roots are ranked by how close they are to you when MeshMonitor knows where you are. For a device it uses the radio's position. For a bridge it uses the centre of the bridge's bounding box, if it has one. Otherwise it ranks by activity. Your location is read on the server. It never goes to the broker, never reaches the browser, and is never logged.

**What it does to the mesh and the broker**

- It sends nothing to your radio and nothing over LoRa. It only subscribes. It publishes no message, sets no last-will, and stores nothing.
- It opens one connection to the broker for about 60 seconds, with a new random client ID, so it cannot knock a running bridge off the server. It never subscribes to `#`.
- A server that allows only one connection per login can still disconnect a running bridge that shares the login. The search then stops with an error.
- Limits: one search per user, one per broker, two on the whole instance, and a two-minute wait after a search ends. Starting more than five searches in ten minutes is refused.

**Notes**

- MeshMonitor listens from its own network, not from your radio's. A broker that only the radio's network can reach shows as unreachable.
- Quiet roots can be missed in 60 seconds.
- You need the permission that lets you save the root: **Edit sources** for a bridge, **Edit configuration** on that source for a device, and admin for a saved preset.
- The community list is a copy of `data/mqttRoots.json` from [meshtastic/api](https://github.com/meshtastic/api), commit `7406a79f7ecd819d7df6c1761f4e0ac6fde657d3`. It works offline. An admin can turn on [MQTT root directory refresh](/features/settings#mqtt-root-directory-refresh) to fetch the current list from `api.meshtastic.org` instead; the results show which copy was used.
- MeshMonitor names your country, state or province, and nearest city from your position, offline, from data built into the server. So **Suggested** shows rows like `msh/US/WA` and `msh/US/WA/seattle`, and in the US, roots in a neighbouring state rank just after your own. No position, no lookup. Outside the US, community roots often use their own names (`msh/EU_868/DE/S-H` rather than `DE/SH`), so they match only by distance.
- The place data comes from [Natural Earth](https://www.naturalearthdata.com/) (public domain) and [GeoNames](https://www.geonames.org/) (CC BY 4.0). See [`THIRD_PARTY_DATA.md`](https://github.com/Yeraze/meshmonitor/blob/main/THIRD_PARTY_DATA.md).
- The form checks the root as you type (no spaces, no `+` or `#`, at most 31 bytes, no trailing `/`, not ending in `/2`). When you change the root to one that fails a check, Save stays off and the server refuses it (#6338). An existing root that you leave unchanged does not block other edits.

## Overlap warnings {#overlap-warnings}

MeshMonitor checks your MQTT sources for setups that can send the same packet twice or forward it in a circle. It only warns. It never blocks a save.

You see the warnings in two places:

- **After you save** an MQTT source, bridge, broker or node source, in the add/edit window or on the bridge's settings page. The save has already gone through; the window stays open so you can read them.
- **On the dashboard**, as a triangle icon next to the traffic badge on each source a warning names. Hover it to read the warning, or click it to open the list. An "i" icon means a check could not run.

**Dismissing a warning.** Some overlaps are on purpose, such as an embedded broker that takes downlink from two public servers on the same topic. If you may edit sources, click **Dismiss** next to the warning. It is hidden for everyone. Once every warning on a source is dismissed, its dashboard icon turns into a small **N dismissed** link (shown only to people who may edit sources). A dismissed warning comes back if the overlap changes (other sources or another topic). Dismissed warnings no longer keep the add/edit window open after a save. To bring one back, click the icon or the **N dismissed** link, then **Show** if needed, and **Restore**. "Could not check" warnings cannot be dismissed: they clear once the node's settings load.

| Warning | When it shows |
|---|---|
| **Same broker, overlapping topics** | Two bridges, or two MeshCore MQTT sources, connect to the same broker (same host and port; case and a default port written out do not matter) and their topics overlap. MQTT wildcards count: `msh/US/#` overlaps `msh/US/FL/#` and `msh/+/FL/#`. A bridge's topics are what it subscribes to plus its parent broker's root, unless it is subscribe-only. |
| **Node connects straight to a bridged broker** | A node's own MQTT module (Proxy to Client off) connects to the server a bridge uses, on overlapping topics, with Uplink or Downlink Enabled on a channel. The node's traffic reaches the server twice. |
| **Several downlink paths** | One embedded broker gets downlink from two bridges to different servers on overlapping topics, so a packet both servers carry arrives twice. That doubles the traffic on the bridges, the broker and your nodes' WiFi. It does not double LoRa airtime: the firmware drops the second copy as already seen. The exception is a copy that arrives with more hops left, which a node may relay again. As a note: two linked nodes with Downlink Enabled share one broker or bridge. MeshMonitor cannot see radio range, so check whether they hear each other. |
| **Possible forwarding loop** | Traffic one bridge sends can come back to where it started. Most often a bridge's upstream is a MeshMonitor broker (by `localhost`, the listener's own address or this server's host name) whose bridge points back. A loop through other bridges counts only when those bridges have **Relay traffic from other bridges** on. |
| **Could not check** | MeshMonitor has not loaded a node's MQTT settings from the device, or you may not read its device configuration. This is not a clean result. |

Notes:

- The checks use only the sources you may see. A warning never names a source you cannot read, and an overlap or loop through such a source is not shown. You need **Read sources** to get warnings at all.
- Warnings name sources and, where it helps, one topic. They never show a host, a login or a password.
- Two bridges that each reach the other's broker through another host name or a port mapping look like two outside servers, so that loop is not detected.

## Checklist

Before you turn on downlink anywhere:

- [ ] Each node uses **one** MQTT path: its own module, the client proxy, or the sidecar.
- [ ] **Uplink Enabled** is on for each channel you want published, and off for the rest.
- [ ] **Downlink Enabled** is on only for channels whose broker traffic you want transmitted, and on only one node per RF area.
- [ ] The broker's **Cap forwarded hop count** is set, usually to `0`.
- [ ] Each bridge subscribes to the narrowest topic that covers your area.
- [ ] **Don't uplink MeshMonitor automation traffic** is on for every bridge.
- [ ] Bridges to public servers have **Skip raise on packets from this bridge** on.
- [ ] **Relay traffic from other bridges** is off unless you mean to join two servers.
- [ ] The keys of every channel you uplink are in the [Channel Database](/features/channel-database).

## Related

- [Finding a root topic](#finding-a-root-topic)
- [Embedded MQTT Broker & Bridge](/features/mqtt-broker): every option in detail
- [Why don't I see MQTT traffic?](/features/mqtt-broker#why-no-mqtt-traffic)
- [MQTT Client Proxy sidecar](/add-ons/mqtt-proxy)
- [Packet Monitor for MQTT sources](/features/packet-monitor#mqtt-sources)
- [Meshtastic MQTT module documentation](https://meshtastic.org/docs/configuration/module/mqtt/)
