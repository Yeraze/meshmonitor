# Multi-Source

::: tip New in 4.0 (expanded in 4.5+)
Multi-Source lets a single MeshMonitor deployment talk to **multiple meshes at once** — Meshtastic, MeshCore, and MQTT — side by side. Serial- and BLE-attached Meshtastic nodes reach MeshMonitor through the **Serial Bridge** or **BLE Bridge** sidecar (they present as a TCP endpoint). Everything that used to be a global setting (Virtual Node, auto-responder, auto-traceroute, scheduler, permissions) is now configured **per source**.
:::

![Dashboard with multiple sources in the sidebar](/images/features/dashboard-multi-source.png)

## What is a Source?

A **source** is one upstream connection MeshMonitor speaks to. Each source has:

- A **type**: `meshtastic_tcp`, `meshcore`, `meshcore_mqtt` (reads a MeshCore region feed, no radio; see [MeshCore MQTT Ingest](/features/meshcore-mqtt-ingest)), `meshcore_mqtt_broker` (embedded broker MeshCore observers publish to, no radio; see [MeshCore MQTT Broker](/features/meshcore-mqtt-broker)), `mqtt_broker` (embedded MQTT broker hosting locally-connected clients), `mqtt_bridge` (MQTT client to one upstream broker, optionally attached to a sibling `mqtt_broker` for fan-out; see [Embedded MQTT Broker & Bridge](/features/mqtt-broker)), or `reticulum`. Serial and BLE Meshtastic nodes connect through the Serial Bridge / BLE Bridge sidecars and appear as `meshtastic_tcp` sources pointing at the bridge container. MeshCore connects directly — USB or TCP through the UI. No sidecar either way.
- Its own **connection settings** (host, port, device path, credentials)
- Its own **scheduler** (auto-responder, auto-announce, auto-traceroute, auto-ack)
- Its own **Virtual Node** endpoint (`meshtastic_tcp` and `meshcore` sources)
- Its own **permissions** — which users can see/write to it

Sources are stored in the database and managed through the UI, not environment variables.

## Where do sources come from?

### Bootstrap (first run)

On first startup, MeshMonitor creates a `meshtastic_tcp` source named "Default" from these environment variables:

| Variable | Default | Notes |
| --- | --- | --- |
| `MESHTASTIC_NODE_IP` | _unset_ | Hostname or IP of your node. Unset → the Default source is created **disabled**, pointing at the placeholder `meshtastic.local` |
| `MESHTASTIC_TCP_PORT` | `4403` | TCP port |

For a MeshCore node, `MESHCORE_TCP_HOST` or `MESHCORE_SERIAL_PORT` creates a "Default MeshCore" source as well (see [MeshCore Default Source](/configuration/#meshcore-default-source)). With only the MeshCore vars set, the disabled Meshtastic placeholder is skipped.

After that first boot, **the env vars are informational only**. Changing them won't rename or reconfigure the existing source — use the UI instead. This keeps your single-node `docker-compose.yml` familiar while unlocking multi-node.

### Adding more sources

Open the **Sources sidebar** on the dashboard (admin only) to:

- **Add source** — click the **+** button next to the Sources header, choose a type, fill in connection details, save
- **Edit** — rename, re-host, re-port, toggle Virtual Node, or change other per-source settings
- **Enable / Disable** — pause an upstream connection without deleting it
- **Delete** — remove the connection and its source-scoped data. For a MeshCore source this includes the stored device identity key and the channel slots with their secrets.

![Source options menu with Edit, Enable/Disable, and Delete actions](/images/features/sources-options-menu.png)

Changes that alter the upstream target (host, port, heartbeat) automatically restart the connection — no separate restart action is needed. The Sources sidebar is where *all* post-bootstrap connection changes happen.

### Arranging the sidebar

::: tip New in 4.9.3
:::

- **Reorder (Edit mode)** — click **Edit** next to **+ Add** (requires `sources:write`) to reveal drag handles, then drag source cards into the order you want. Click **Done** to hide the handles again. The order is saved server-side and shared across users.
- **Resize** — drag the sidebar's right edge to widen or narrow it; the chosen width is remembered per browser (200–480px). Useful for long MQTT source names.
- The per-source **node count** badge reflects each source's own nodes consistently, regardless of which source is currently selected.

### Unread direct-message badge

::: tip New in 4.16.0
:::

**Each source card shows how many unread direct messages it holds, so you can see which
source needs you without opening them one by one.** Counts over 99 show as `99+`.

To switch it off, click **Unread DM indicator** in the Sources list header. That stops the
polling as well as the badges, and MeshMonitor saves the choice to your account, not your
browser. Run five sources that all hear the same traffic and you may want this — the badge
will stay lit.

The badge obeys the permissions you already hold:

- MeshMonitor counts a source only if you hold `messages:read` **on that source**. A grant on
  one source never leaks another source's count.
- It counts a DM only if you can see the node that sent it — the same rule the
  per-conversation badges use.
- Muted conversations never light the badge.
- Anonymous visitors see no badges, because unread state belongs to a user.

To also count channel replies and tapbacks to messages a source sent, click
**Include replies** beside the indicator toggle. It is off by default and
saved to your account. A reply counts only if you can read its channel on that source
and you have not muted that channel. **Mark all read** then clears those replies too.

MeshCore and Reticulum sources show no badge. Their messages live in other tables, and
MeshMonitor leaves them out rather than showing a zero it cannot stand behind.

## Source picker

Nearly every top-level view has a **source picker** in the header. It controls which source's data you're looking at:

- **Single-source mode** — pick one source; the view shows only that source's nodes, messages, telemetry, and traceroutes
- **Unified mode** (where available) — combines messages/telemetry/traceroutes across all sources while still tagging each row with its originating source
  - On **Unified Messages**, pick **All Channels** in the channel list to read every channel you can open in one feed. Each message carries a tag with its channel and a pill for each source that heard it. Direct messages are left out; read those on the source's own Messages tab.
  - A MeshCore message heard by several of your sources shows as **one row**, with a pill for each source that heard it. Only sources you can read are counted.
  - **Server-decrypted (channel database) channels** are shared by every source. A user who may read such a channel sees it, and its messages, under every source that heard it, together with those sources' names, even without a grant on the source itself. This is intended: it is what lets you give a viewer one channel (for example an anonymous viewer on an MQTT bridge) and nothing else. Grant a channel-database entry only to people who may know which sources hear it.
  - The **left border** of each message shows its mesh protocol: green for Meshtastic (MQTT sources included), orange for MeshCore, the accent colour for Reticulum. Hover the card to read the protocol name. The **source pills** keep one colour per source, so you can still tell which source heard a message. Channel and DM views on a single source draw the same protocol stripe on each message.

Your picker choice persists per view and per user.

### Sending from Unified Messages

Pick one channel and a send box appears under the message feed. It is not shown on **All Channels**, and only signed-in users see it.

![Unified Messages send composer with the Send from picker](/images/features/unified-send-composer.png)

- **Send from** lists the nodes that can send on this channel right now. A node that you may use but that cannot send at the moment (not connected, transmit off, MQTT send turned off) shows greyed out, with the reason. A node you have no permission for does not appear. If every node is greyed out, the box is disabled until one comes back.
- **One click sends one message from one node**, on that node's own channel. Nothing goes to the other nodes that share the channel name.
- **MeshMonitor remembers your pick per channel, per browser.** If the remembered node can no longer send, it switches to the first node that can and tells you which one it now uses.
- **Limits follow the node you chose.** Meshtastic and MQTT nodes allow 200 bytes. A MeshCore node allows less, because its name counts against the packet. Newlines work on Meshtastic and MQTT, not on MeshCore.
- **Errors keep your text.** If the server says you send too fast, the box shows how long to wait. If a node is not connected or has transmit off, it says so and refreshes the list. MeshMonitor never retries a send for you; press Send again if you want to.

#### Replies and tapbacks

![Replying from Unified Messages, with the reply and react buttons under each message](/images/features/unified-send-reply.png)

![Picking a tapback; the picker names the node that will send it](/images/features/unified-send-react.png)

With one channel selected, hover a message (or tab to it) to see **Reply** and **React** buttons under it. On a touch screen they always show. They do not appear on All Channels, in the public view, or on a message MeshMonitor cannot answer (a Meshtastic message with no packet id, a MeshCore reaction, a Reticulum message).

- **Reply** puts a "Replying to ..." banner above the send box. The reply goes out from the node picked in **Send from**, which lists only nodes of the same protocol as the message. On MeshCore the box starts with `@[Name]: `, because MeshCore replies are plain text. A MeshCore reply goes out on the region of the message you reply to, as in the per-source view. Cancel the banner and your text stays.
- **React** opens the emoji picker at once. Pick an emoji to send it: one click, one packet. To use another node, close the picker, change **Send from** in the banner, and press **Choose reaction**.
- **A custom reaction must be one emoji.** The pencil input in the picker takes up to 32 characters so long joined emoji fit, but a Meshtastic or MQTT tapback that is not a single emoji is blocked. The server rejects it with an error, because other clients would not show text such as "vroom" as a reaction.
- **Recent row.** Custom emojis you send appear in a **Recent** row above your saved set (newest first, up to 8, kept per browser). Emojis already in the set, or not allowed on that protocol, are hidden.
- **MeshCore tapbacks need a node that heard the message, with reactions turned on.** A MeshCore node that did not hear it shows greyed out ("did not hear this message"), and so does one with reactions off.
- Errors keep your target and text, and MeshMonitor never retries for you.

Messages you sent from a Meshtastic or MQTT node show a status icon next to the time: pending, transmitted to the mesh, received by the target, failed, or timed out. MeshCore messages show no status icon here.


## Virtual Node

Virtual Node is a MeshMonitor feature that lets mobile Meshtastic and MeshCore apps connect *through* MeshMonitor instead of directly to the node. In 4.0 it is **per-source**.

- `meshtastic_tcp` sources serve the Meshtastic apps. `meshcore` sources (since 4.11) serve the MeshCore app; see [MeshCore Virtual Node](/configuration/virtual-node#meshcore-virtual-node). MQTT sources have no Virtual Node.
- Each source can expose its own VN endpoint on its own port
- Ports must be unique across sources — the API rejects collisions with HTTP 409

### Enabling on a source

1. Open **Dashboard → Edit Source** on the source you want to expose
2. Expand the **Virtual Node** section
3. Toggle it on
4. Choose a port (Meshtastic default `4404`, MeshCore `5000`)
5. Decide whether to allow admin commands through the VN (reduces security — leave off unless you know you need it)
6. Save

![Edit Source dialog with Virtual Node section expanded](/images/features/edit-source-dialog.png)

Virtual Node config changes are hot-swapped without reconnecting the upstream TCP socket. Changing host/port still triggers a full reconnect.

### Docker port mapping

When you add a VN, publish the **in-container port** from your `docker-compose.yml`:

```yaml
services:
  meshmonitor:
    ports:
      - "8080:3001"        # Web UI
      - "4404:4404"        # Virtual Node for source A
      - "4405:4405"        # Virtual Node for source B (if you expose a second)
```

The [Docker Compose Configurator](/configurator) publishes one VN host port by default (`4404`). Match the VN port you choose in the UI to one of the published host ports.

::: warning Breaking change from 3.x
The old global env vars no longer drive the Virtual Node at runtime. `VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS` **was removed**. `ENABLE_VIRTUAL_NODE` and `VIRTUAL_NODE_PORT` only seed the **Default** source when MeshMonitor first creates it (with `MESHTASTIC_NODE_IP` set); after that they do nothing. See [Headless installs](/configuration/virtual-node#headless-installs-first-boot-env-vars). Re-enable VN in the UI on any other source you want to expose.
:::

## Passive Mode

Passive Mode is a per-source option for Meshtastic TCP sources, in **Dashboard → Edit Source**. Use it for a large or fragile node, such as a router with a big NodeDB, that closes the TCP link while MeshMonitor syncs.

With Passive Mode on, MeshMonitor:

- **Keeps its cached node list and config across a disconnect.**
- **Skips the full NodeDB download on reconnect.** It asks the node for its config only, so packets keep flowing without the full NodeDB stream. It does this only after one full sync has finished; until then, every connect does a full sync.
- **Sends no follow-up requests to the node** after a sync: no LoRa or module config requests, no time sync, no remote admin scanner, and no remote LocalStats polling. The config-only request already returns the LoRa and module config.

The **Resync staleness window** (default 4 hours) sets how long the cache stays valid after a disconnect. A reconnect after a longer gap does a full sync again. **Resync** in the source's menu forces one full sync at any time.

## One TCP client per node

A Meshtastic node serves **one** TCP client at a time. When a second client connects, the node closes the first. Two clients pointed at one node take turns knocking each other off, so neither gets a stable link.

MeshMonitor logs a warning when:

- two enabled Meshtastic TCP sources point at the same host and port (at startup, and when you save a source), or
- the node closes the link within seconds of connecting, several times in a row.

See the [FAQ](/faq#my-meshtastic-tcp-source-keeps-connecting-and-disconnecting) for how to find the other client.

## Default Meshtastic source

Some requests name no source: an API call to `POST /api/messages/send` without a `sourceId`, the v1 `default` source alias, and device pages opened without a source. They go to one Meshtastic TCP source, the **default**.

By default this is **Automatic**: the first Meshtastic TCP source started at boot (sidebar order). To pick one yourself, an admin opens **Global Settings → Default Meshtastic source** and chooses a source. The change applies at once, without a restart, and survives restarts.

- If the chosen source is disabled, not connected at boot, or set to not auto-connect, Automatic applies until it is running again. Then it takes over again on its own.
- Deleting the chosen source resets the setting to Automatic.
- Anything that names a source (a source page, an automation, an API call with `sourceId`) keeps using that source.
- The section shows which source a source-less request uses right now.

![Default Meshtastic source setting](/images/features/5245-default-meshtastic-source.png)

## Per-Source Permissions

MeshMonitor's role-based access control treats sources as first-class resources. Admins can:

- Grant a user access to one or more sources
- Restrict read/write/admin actions per source
- Hide entire sources from users who shouldn't see them

Unauthorized endpoints return HTTP 403 — URL-hash route bypasses are blocked.

See [Per-Source Permissions](/features/per-source-permissions) for the full model.

## What else is per-source?

Everything that used to be a single global setting is now per-source:

| Feature | Per-source in 4.0 |
| --- | --- |
| Virtual Node | ✅ |
| Auto-Responder | ✅ |
| Auto-Announce | ✅ |
| Auto-Traceroute filter | ✅ |
| Auto-Ack | ✅ |
| Auto-Delete by Distance | ✅ |
| Auto-Favorite | ✅ |
| Scheduled Messages | ✅ |
| Permissions | ✅ |
| Notifications / Apprise | ✅ (admins and subscribers receive per-source events) |

Two display choices are remembered too:

- **Show MQTT/Bridge Messages** in the Channels view is saved per user and per source. Turning it on for one source leaves the others as they were. MeshMonitor saves it to your account, so it follows you to another browser. Anonymous users keep it in the browser only.
- **Unified Messages** remembers the channel you last picked in its selector, per browser. It restores that channel on your next visit when the channel still exists, or when you chose **All channels**. If you never pick one, the page chooses as before. It also remembers which node you send from, per channel and per browser.

For global behavior that isn't source-specific (theme, language, map center, push VAPID keys, session policy), use the new **Global Settings** page — the gear icon in the dashboard sidebar footer.

## Migration from 3.x

If you're upgrading from 3.x:

1. **Keep your env vars** — `MESHTASTIC_NODE_IP` / `MESHTASTIC_TCP_PORT` still seed the first source on a fresh install
2. **Check your VN env vars** — `VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS` does nothing in 4.0. `ENABLE_VIRTUAL_NODE` / `VIRTUAL_NODE_PORT` apply only when MeshMonitor creates the Default source, and never turn on admin commands
3. **Re-enable VN per source** — Dashboard → Edit Source → Virtual Node on each TCP source you want to expose
4. **Review permissions** — the per-source permission matrix may need admin review for non-admin users
5. **Back up first** — use System Backup from the Settings page before upgrading. The sources table is included.

## REST API

The v1 API reflects the per-source model directly. All mesh-data resources are scoped under `/api/v1/sources/{sourceId}/...`:

```
GET /api/v1/sources                              # list sources
GET /api/v1/sources/{sourceId}/nodes
GET /api/v1/sources/{sourceId}/messages
GET /api/v1/sources/{sourceId}/channels
GET /api/v1/sources/{sourceId}/telemetry
GET /api/v1/sources/{sourceId}/traceroutes
GET /api/v1/sources/{sourceId}/network
GET /api/v1/sources/{sourceId}/packets
GET /api/v1/sources/{sourceId}/status
```

Use `"default"` as `{sourceId}` to target the [default Meshtastic source](#default-meshtastic-source) when one is set and your token can read it, else the oldest enabled source your token can read. All v1 requests require `Authorization: Bearer mm_v1_...`. See the [API Reference](/development/api-reference) for complete documentation.

## Related

- [Per-Source Permissions](/features/per-source-permissions)
- [Store & Forward](/features/store-forward)
- [Auto-Responder](/developers/auto-responder-scripting)
- [Packet Monitor](/features/packet-monitor) — now source-aware
